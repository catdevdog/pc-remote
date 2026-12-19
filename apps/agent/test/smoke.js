// 폰 없이 PC 단독 점검 (개발용).
// 에이전트를 별도 설정 폴더로 띄우고, 같은 PC에서 웹 클라이언트를 열어
// 페어링(자동 허용) → WebRTC 영상 수신까지 확인한다. 입력은 보내지 않는다.
//   npm run smoke -w @pcremote/agent
const { app, BrowserWindow } = require('electron');
const os = require('node:os');
const path = require('node:path');

const PORT = process.env.PCR_PORT || '8790';
process.env.PCR_PORT = PORT;
// 실제 앱의 기기 목록·설정을 건드리지 않도록 임시 폴더를 쓴다
app.setPath('userData', path.join(os.tmpdir(), 'pc-remote-smoke'));
if (process.platform === 'linux') app.commandLine.appendSwitch('no-sandbox');
require(path.join(__dirname, '../dist/main.js'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pairWindow = () =>
  BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().endsWith('pair.html'));

process.on('unhandledRejection', (e) => {
  console.log('[smoke] 오류', e);
  app.exit(1);
});

app.whenReady().then(async () => {
  await sleep(1500);
  const w = new BrowserWindow({ width: 800, height: 480, title: 'smoke client', show: true });
  const js = (code) => w.webContents.executeJavaScript(code);
  await w.loadURL(`http://127.0.0.1:${PORT}/`);

  let ok = false;
  let allowed = false;
  for (let i = 0; i < 30 && !ok; i++) {
    await sleep(1000);
    const pw = pairWindow();
    if (pw && !allowed) {
      await sleep(300);
      await pw.webContents.executeJavaScript(`document.getElementById('allow').click()`).catch(() => {});
      allowed = true;
      console.log('[smoke] 페어링 요청 자동 허용');
    }
    const s = await js(`(() => {
      const v = document.querySelector('video');
      const q = v && v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality().totalVideoFrames : 0;
      const state = document.querySelector('.overlay .state')?.textContent ?? '연결됨';
      return { state, w: v?.videoWidth ?? 0, h: v?.videoHeight ?? 0, frames: q };
    })()`);
    console.log(`[smoke] ${i + 1}s ${s.state} | ${s.w}x${s.h} | frames ${s.frames}`);
    ok = s.state === '연결됨' && s.w > 0 && s.frames > 30;
  }
  console.log(ok ? '[smoke] 통과: 페어링·연결·영상 수신 확인' : '[smoke] 실패: 30초 안에 영상이 오지 않음');
  w.close();
  await sleep(500);
  app.exit(ok ? 0 : 1);
});
