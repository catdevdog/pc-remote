// 초.밀리초를 매 프레임 갱신한다. 화면 주사율(예: 60Hz면 약 16.7ms) 단위로만 바뀌므로 측정 오차가 그만큼 있다.
const el = document.getElementById('t');
function tick() {
  const ms = Date.now() % 100000;
  const sec = Math.floor(ms / 1000);
  el.textContent = `${String(sec).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);
