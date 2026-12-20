// 페어링 승인 창
import type { PairBridge, PairPayload } from './bridge';

declare global {
  interface Window {
    pair: PairBridge;
  }
}

const $ = (id: string) => document.getElementById(id)!;
let timer = 0;

window.pair.onRequest((p: PairPayload) => {
  $('device').textContent = p.deviceName;
  $('remote').textContent = `${p.remote}에서 접속`;
  $('code').textContent = p.code;
  clearInterval(timer);
  const tick = () => {
    const left = Math.max(0, Math.ceil((p.expiresAt - Date.now()) / 1000));
    $('left').textContent = `${left}초 뒤 자동으로 거부됩니다`;
    if (left <= 0) window.pair.answer(false);
  };
  tick();
  timer = window.setInterval(tick, 500);
});

$('allow').addEventListener('click', () => window.pair.answer(true));
$('deny').addEventListener('click', () => window.pair.answer(false));
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') window.pair.answer(false);
});
