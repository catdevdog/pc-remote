package io.github.catdevdog.pcremote;

import android.app.Activity;
import android.os.Build;
import android.provider.Settings;
import android.view.Window;
import android.view.WindowManager;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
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
import java.util.Set;
import org.json.JSONObject;

/** 웹 코드(platform.ts)에서 쓰는 네이티브 기능: PC 찾기(UDP), 화면 유지, 몰입 모드, 기기 이름 */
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
}
