// 메인 창: 연결 상태·QR, 기기 관리, 설정, 진단
import type { ControlBridge, ControlState, Settings } from './bridge';

declare global {
  interface Window {
    control: ControlBridge;
  }
}

const ctl = window.control;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

let state: ControlState | null = null;
let editing: string | null = null;

// ── 탭 ──────────────────────────────────────────────────────────────
for (const b of document.querySelectorAll<HTMLButtonElement>('nav button[data-tab]')) {
  b.addEventListener('click', () => {
    document.querySelectorAll('nav button[data-tab]').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('main section').forEach((s) => s.classList.toggle('active', s.id === `tab-${b.dataset.tab}`));
  });
}

// ── 표시 ────────────────────────────────────────────────────────────
function ago(ts: number) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}

function duration(ms: number) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

const date = (ts: number) => new Date(ts).toLocaleDateString('ko-KR', { year: '2-digit', month: 'numeric', day: 'numeric' });

function renderConnect(st: ControlState) {
  $('client-warning').hidden = st.clientBuilt;
  const s = st.session;
  $('status').classList.toggle('on', !!s);
  $('status-title').textContent = s ? `${s.deviceName} 연결됨` : '대기 중';
  $('status-desc').textContent = s
    ? `${s.remote} · ${duration(Date.now() - s.startedAt)}`
    : st.addresses.length
      ? '폰에서 앱을 열거나 아래 주소로 접속하세요.'
      : '폰이 접속할 수 있는 네트워크가 없습니다. Wi-Fi 또는 모바일 핫스팟을 켜세요.';
  $<HTMLButtonElement>('btn-disconnect').disabled = !s;

  $('apk-card').hidden = !st.apk;
  if (st.apk) $<HTMLImageElement>('apk-qr').src = st.apk.qr;

  const addr = $('addresses');
  const key = st.addresses.map((a) => a.url).join('|');
  if (addr.dataset.key !== key) {
    addr.dataset.key = key;
    addr.innerHTML = st.addresses.length
      ? st.addresses
          .map(
            (a) => `<div class="qr" style="margin-bottom:12px"><img src="${a.qr}" alt="QR">
              <div><div>${esc(a.iface)} ${a.hint ? `<span class="tag">${esc(a.hint)}</span>` : ''}</div>
              <div class="ip">${esc(a.address)}:${st.port}</div>
              <div class="small muted">폰 브라우저로 열기</div></div></div>`,
          )
          .join('')
      : '<div class="empty">사설 네트워크 주소가 없습니다.</div>';
  }
}

function renderDevices(st: ControlState) {
  const body = $('devices');
  if (editing) return; // 이름 편집 중에는 다시 그리지 않는다
  if (!st.devices.length) {
    body.innerHTML = '<tr><td colspan="5" class="empty">아직 등록된 기기가 없습니다. 폰 앱에서 이 PC를 누르면 승인 창이 뜹니다.</td></tr>';
    return;
  }
  body.innerHTML = st.devices
    .map((d) => {
      const live = st.session?.deviceId === d.id;
      return `<tr data-id="${esc(d.id)}">
        <td>${esc(d.name)} ${live ? '<span class="tag">연결됨</span>' : ''}</td>
        <td class="muted">${date(d.createdAt)}</td>
        <td class="muted">${ago(d.lastSeen)}</td>
        <td class="mono muted">${esc(d.lastIp ?? '-')}</td>
        <td class="actions"><button class="btn" data-act="rename">이름 변경</button> <button class="btn danger" data-act="remove">해제</button></td>
      </tr>`;
    })
    .join('');
}

$('devices').addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]');
  const row = btn?.closest<HTMLTableRowElement>('tr[data-id]');
  if (!btn || !row || !state) return;
  const id = row.dataset.id!;
  const dev = state.devices.find((d) => d.id === id);
  if (!dev) return;
  if (btn.dataset.act === 'remove') {
    if (confirm(`'${dev.name}' 기기의 등록을 해제할까요? 다시 연결하려면 PC에서 다시 허용해야 합니다.`)) ctl.removeDevice(id);
    return;
  }
  editing = id;
  const cell = row.cells[0]!;
  cell.innerHTML = `<input value="${esc(dev.name)}" maxlength="60">`;
  const inp = cell.querySelector('input')!;
  inp.focus();
  inp.select();
  const done = (save: boolean) => {
    if (editing !== id) return;
    editing = null;
    if (save && inp.value.trim()) ctl.renameDevice(id, inp.value.trim());
    if (state) renderDevices(state);
  };
  inp.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') done(true);
    if (ev.key === 'Escape') done(false);
  });
  inp.addEventListener('blur', () => done(true));
});

let settingsFilled = false;
const SETTING_BOOLS = ['autoStart', 'startHidden', 'clipboardSync', 'notifyOnConnect'] as const;

function renderSettings(st: ControlState) {
  if (settingsFilled) return;
  settingsFilled = true;
  for (const k of SETTING_BOOLS) $<HTMLInputElement>(`s-${k}`).checked = st.settings[k];
  $<HTMLSelectElement>('s-defaultPreset').value = st.settings.defaultPreset;
  $<HTMLSelectElement>('s-codec').value = st.settings.codec;
}

for (const k of SETTING_BOOLS) {
  $<HTMLInputElement>(`s-${k}`).addEventListener('change', (e) =>
    void ctl.setSettings({ [k]: (e.target as HTMLInputElement).checked } as Partial<Settings>),
  );
}
$('s-defaultPreset').addEventListener('change', (e) =>
  void ctl.setSettings({ defaultPreset: (e.target as HTMLSelectElement).value as Settings['defaultPreset'] }),
);
$('s-codec').addEventListener('change', (e) =>
  void ctl.setSettings({ codec: (e.target as HTMLSelectElement).value as Settings['codec'] }),
);

function row(label: string, value: unknown, cls = '') {
  const v = value === undefined || value === null || value === '' ? '-' : esc(value);
  return `<tr><th>${esc(label)}</th><td class="mono ${cls}">${v}</td></tr>`;
}

function renderDiag(st: ControlState) {
  const s = st.stats;
  const hw = s?.powerEfficientEncoder;
  $('stats').innerHTML = [
    row('연결 상태', s?.connectionState ?? (st.session ? '시작 중' : '대기')),
    row('코덱', s?.codec),
    row('인코더', s?.encoderImplementation),
    row('인코더 종류', hw === true ? '하드웨어' : hw === false ? '소프트웨어' : '미확인', hw === true ? 'good' : hw === false ? 'bad' : ''),
    row('전송 해상도', s?.width ? `${s.width}x${s.height}` : undefined),
    row('fps', s?.fps),
    row('비트레이트', s?.bitrateKbps !== undefined ? `${(s.bitrateKbps / 1000).toFixed(1)} Mbps` : undefined),
    row('품질 제한 원인', s?.qualityLimitationReason),
    row('RTT', s?.rttMs !== undefined ? `${s.rttMs} ms` : undefined),
    row('PC 후보', s?.localCandidate),
    row('폰 후보', s?.remoteCandidate),
    row('시스템 CPU', `${st.cpu.systemPercent}%`, st.cpu.systemPercent > 10 ? 'bad' : 'good'),
    row('앱 CPU(Electron 보고값)', `${st.cpu.appReported}%`),
    row('입력 방식', st.inputBackend),
  ].join('');
  $('logs').innerHTML = st.logs
    .slice()
    .reverse()
    .map((l) => `<div class="log ${l.level}">${new Date(l.at).toLocaleTimeString()} ${esc(l.msg)}</div>`)
    .join('');
}

ctl.onState((st) => {
  state = st;
  $('pcname').textContent = st.pcName;
  $('version').textContent = `v${st.version}`;
  const pill = $('pill');
  pill.classList.toggle('on', !!st.session);
  pill.textContent = st.session ? '연결됨' : '대기 중';
  renderConnect(st);
  renderDevices(st);
  renderSettings(st);
  renderDiag(st);
});

$('btn-disconnect').addEventListener('click', () => ctl.disconnect());
$('btn-clock').addEventListener('click', () => ctl.openClock());
$('btn-internals').addEventListener('click', () => ctl.openWebrtcInternals());
$('btn-logs').addEventListener('click', () => ctl.openLogs());
