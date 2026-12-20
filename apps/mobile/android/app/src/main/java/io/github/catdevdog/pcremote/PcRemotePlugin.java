package io.github.catdevdog.pcremote;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.database.Cursor;
import android.hardware.input.InputManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import android.view.InputDevice;
import android.view.Window;
import android.view.WindowManager;
import androidx.core.content.FileProvider;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.json.JSONObject;

/** 웹 코드(platform.ts)에서 쓰는 네이티브 기능: PC 찾기(UDP), 화면 유지, 몰입 모드, 기기 이름, 받은 파일 저장·열기 */
@CapacitorPlugin(name = "PcRemote")
public class PcRemotePlugin extends Plugin {

    private static final String MAGIC = "PCREMOTE_DISCOVER_V1";
    private static final int DISCOVERY_PORT = 8788;

    @PluginMethod
    public void discover(PluginCall call) {
        final int timeout = Math.max(300, Math.min(5000, call.getInt("timeoutMs", 1500)));
        new Thread(() -> {
            JSArray agents = new JSArray();
            Set<String> seen = new HashSet<>();
            try (DatagramSocket sock = new DatagramSocket()) {
                sock.setBroadcast(true);
                sock.setSoTimeout(200);
                byte[] msg = MAGIC.getBytes(StandardCharsets.UTF_8);
                for (InetAddress addr : broadcastAddresses()) {
                    try {
                        sock.send(new DatagramPacket(msg, msg.length, addr, DISCOVERY_PORT));
                    } catch (Exception ignored) {
                        // 일부 주소로 못 보내도 계속한다
                    }
                }
                long end = System.currentTimeMillis() + timeout;
                byte[] buf = new byte[4096];
                while (System.currentTimeMillis() < end) {
                    DatagramPacket p = new DatagramPacket(buf, buf.length);
                    try {
                        sock.receive(p);
                    } catch (SocketTimeoutException e) {
                        continue;
                    }
                    try {
                        JSONObject o = new JSONObject(new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8));
                        if (!MAGIC.equals(o.optString("magic"))) continue;
                        String id = o.optString("agentId");
                        if (id.isEmpty() || !seen.add(id)) continue;
                        JSObject a = new JSObject();
                        a.put("host", p.getAddress().getHostAddress());
                        a.put("agentId", id);
                        a.put("name", o.optString("name"));
                        a.put("port", o.optInt("port", 8787));
                        a.put("protocol", o.optInt("protocol", 0));
                        agents.put(a);
                    } catch (Exception ignored) {
                        // 형식이 틀린 응답은 버린다
                    }
                }
            } catch (Exception ignored) {
                // 소켓을 못 열면 빈 목록
            }
            JSObject ret = new JSObject();
            ret.put("agents", agents);
            call.resolve(ret);
        }).start();
    }

    private static Set<InetAddress> broadcastAddresses() {
        Set<InetAddress> out = new LinkedHashSet<>();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
                    if (ia.getBroadcast() != null) out.add(ia.getBroadcast());
                }
            }
        } catch (Exception ignored) {
            // 아래 기본 주소만 쓴다
        }
        try {
            out.add(InetAddress.getByName("255.255.255.255"));
            out.add(InetAddress.getByName("192.168.137.255")); // Windows 모바일 핫스팟
        } catch (Exception ignored) {
            // 무시
        }
        return out;
    }

    @PluginMethod
    public void keepAwake(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        final Activity act = getActivity();
        act.runOnUiThread(() -> {
            if (on) act.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else act.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            call.resolve();
        });
    }

    @PluginMethod
    public void immersive(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        final Activity act = getActivity();
        act.runOnUiThread(() -> {
            Window w = act.getWindow();
            WindowInsetsControllerCompat c = WindowCompat.getInsetsController(w, w.getDecorView());
            if (on) {
                c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                c.hide(WindowInsetsCompat.Type.systemBars());
            } else {
                c.show(WindowInsetsCompat.Type.systemBars());
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void deviceName(PluginCall call) {
        String name = null;
        try {
            // 설정 > 휴대전화 정보에 보이는 이름(예: Galaxy S24)
            name = Settings.Global.getString(getContext().getContentResolver(), "device_name");
        } catch (Exception ignored) {
            // 아래 기본값
        }
        if (name == null || name.trim().isEmpty()) {
            String model = Build.MODEL == null ? "" : Build.MODEL;
            String maker = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER;
            name = model.toLowerCase().startsWith(maker.toLowerCase()) ? model : (maker + " " + model).trim();
        }
        JSObject ret = new JSObject();
        ret.put("name", name.trim());
        call.resolve(ret);
    }

    // ── 받은 파일 저장 ────────────────────────────────────────────────
    // Android 10 이상: MediaStore로 다운로드/PC Remote 폴더에 저장(권한 불필요).
    // Android 8~9: 앱 전용 외부 저장소(Android/data/<앱>/files/Download/PC Remote)에 저장.

    private static class Sink {
        OutputStream out;
        Uri uri;
        File file;
        String name;
        String mime;
    }

    private final Map<String, Sink> sinks = new ConcurrentHashMap<>();
    private static final String SUBDIR = "PC Remote";

    private static String safeName(String raw) {
        String n = raw == null ? "" : raw.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        if (n.isEmpty() || n.matches("^\\.+$")) n = "file";
        return n.length() > 150 ? n.substring(n.length() - 150) : n;
    }

    private static File uniqueFile(File dir, String name) {
        File f = new File(dir, name);
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; f.exists() && i < 10000; i++) f = new File(dir, base + " (" + i + ")" + ext);
        return f;
    }

    @PluginMethod
    public void fileOpen(PluginCall call) {
        Context ctx = getContext();
        Sink s = new Sink();
        s.name = safeName(call.getString("name", "file"));
        s.mime = call.getString("mime", "application/octet-stream");
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, s.name);
                v.put(MediaStore.MediaColumns.MIME_TYPE, s.mime);
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + SUBDIR);
                v.put(MediaStore.MediaColumns.IS_PENDING, 1);
                Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) throw new IOException("다운로드 폴더에 파일을 만들 수 없습니다");
                s.uri = uri;
                s.out = ctx.getContentResolver().openOutputStream(uri, "w");
                if (s.out == null) throw new IOException("파일을 열 수 없습니다");
            } else {
                File dir = new File(ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), SUBDIR);
                if (!dir.exists() && !dir.mkdirs()) throw new IOException("저장 폴더를 만들 수 없습니다");
                s.file = uniqueFile(dir, s.name);
                s.name = s.file.getName();
                s.out = new FileOutputStream(s.file);
            }
            String handle = UUID.randomUUID().toString();
            sinks.put(handle, s);
            JSObject ret = new JSObject();
            ret.put("handle", handle);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("파일을 저장할 수 없습니다: " + e.getMessage());
        }
    }

    @PluginMethod
    public void fileWrite(PluginCall call) {
        Sink s = sinks.get(call.getString("handle", ""));
        if (s == null) {
            call.reject("닫힌 파일입니다");
            return;
        }
        try {
            s.out.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            call.resolve();
        } catch (Exception e) {
            call.reject("쓰기 실패: " + e.getMessage());
        }
    }

    @PluginMethod
    public void fileClose(PluginCall call) {
        Sink s = sinks.remove(call.getString("handle", ""));
        if (s == null) {
            call.reject("닫힌 파일입니다");
            return;
        }
        Context ctx = getContext();
        try {
            s.out.close();
            String uri;
            String name = s.name;
            if (s.uri != null) {
                ContentResolver cr = ctx.getContentResolver();
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.IS_PENDING, 0);
                cr.update(s.uri, v, null, null);
                // 같은 이름이 있으면 시스템이 이름을 바꾸므로 실제 이름을 다시 읽는다
                try (Cursor c = cr.query(s.uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
                    if (c != null && c.moveToFirst()) name = c.getString(0);
                } catch (Exception ignored) {
                    // 원래 이름을 쓴다
                }
                uri = s.uri.toString();
            } else {
                uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", s.file).toString();
            }
            JSObject ret = new JSObject();
            ret.put("uri", uri);
            ret.put("name", name);
            ret.put("folder", Build.VERSION.SDK_INT >= 29 ? "다운로드/" + SUBDIR : "앱 저장소/Download/" + SUBDIR);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("저장 마무리 실패: " + e.getMessage());
        }
    }

    @PluginMethod
    public void fileAbort(PluginCall call) {
        Sink s = sinks.remove(call.getString("handle", ""));
        if (s != null) {
            try {
                s.out.close();
            } catch (Exception ignored) {
                // 지우는 중이라 무시
            }
            try {
                if (s.uri != null) getContext().getContentResolver().delete(s.uri, null, null);
                if (s.file != null && !s.file.delete()) s.file.deleteOnExit();
            } catch (Exception ignored) {
                // 지우지 못해도 계속
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void fileView(PluginCall call) {
        String uri = call.getString("uri", "");
        String mime = call.getString("mime", "*/*");
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(Uri.parse(uri), mime);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getActivity().startActivity(i);
            call.resolve();
        } catch (ActivityNotFoundException e) {
            call.reject("이 파일을 열 수 있는 앱이 없습니다");
        } catch (Exception e) {
            call.reject("파일을 열 수 없습니다: " + e.getMessage());
        }
    }

    // ── 실제 키보드·마우스 감지 ──────────────────────────────────────
    // 태블릿에 블루투스/USB 키보드·마우스를 연결하면 웹 쪽이 키패드를 띄우지 않고 키를 직접 보낸다.

    private InputManager.InputDeviceListener deviceListener;

    @Override
    public void load() {
        InputManager im = (InputManager) getContext().getSystemService(Context.INPUT_SERVICE);
        if (im == null) return;
        deviceListener = new InputManager.InputDeviceListener() {
            @Override
            public void onInputDeviceAdded(int deviceId) {
                notifyListeners("inputDevices", scanInputDevices());
            }

            @Override
            public void onInputDeviceRemoved(int deviceId) {
                notifyListeners("inputDevices", scanInputDevices());
            }

            @Override
            public void onInputDeviceChanged(int deviceId) {
                notifyListeners("inputDevices", scanInputDevices());
            }
        };
        im.registerInputDeviceListener(deviceListener, new Handler(Looper.getMainLooper()));
    }

    @Override
    protected void handleOnDestroy() {
        InputManager im = (InputManager) getContext().getSystemService(Context.INPUT_SERVICE);
        if (im != null && deviceListener != null) im.unregisterInputDeviceListener(deviceListener);
    }

    private JSObject scanInputDevices() {
        boolean keyboard = false;
        boolean mouse = false;
        for (int id : InputDevice.getDeviceIds()) {
            InputDevice d = InputDevice.getDevice(id);
            if (d == null || d.isVirtual()) continue;
            int src = d.getSources();
            // 전원·볼륨 버튼도 키보드로 잡히므로 글자 키가 있는 키보드만 센다
            if ((src & InputDevice.SOURCE_KEYBOARD) == InputDevice.SOURCE_KEYBOARD
                && d.getKeyboardType() == InputDevice.KEYBOARD_TYPE_ALPHABETIC) keyboard = true;
            if ((src & InputDevice.SOURCE_MOUSE) == InputDevice.SOURCE_MOUSE) mouse = true;
        }
        Configuration c = getContext().getResources().getConfiguration();
        if (c.keyboard == Configuration.KEYBOARD_QWERTY && c.hardKeyboardHidden == Configuration.HARDKEYBOARDHIDDEN_NO) keyboard = true;
        JSObject ret = new JSObject();
        ret.put("keyboard", keyboard);
        ret.put("mouse", mouse);
        return ret;
    }

    @PluginMethod
    public void inputDevices(PluginCall call) {
        call.resolve(scanInputDevices());
    }
}
