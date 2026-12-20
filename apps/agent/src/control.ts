// 메인 창: 연결 상태·QR, 기기 관리, 설정, 진단
import type { ControlBridge, ControlState, Settings, TransferView } from './bridge';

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
const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.tabs button[data-tab]'));
const selectTab = (b: HTMLButtonElement) => {
  for (const x of tabs) x.setAttribute('aria-selected', String(x === b));
  document.querySelectorAll('main section').forEach((s) => s.classList.toggle('active', s.id === `tab-${b.dataset.tab}`));
  document.querySelector('main')!.scrollTop = 0;
};
for (const b of tabs) b.addEventListener('click', () => selectTab(b));
// 좌우 화살표로 탭 이동
document.querySelector('.tabs')!.addEventListener('keydown', (e) => {
  const ev = e as KeyboardEvent;
  if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
  const i = tabs.findIndex((x) => x.getAttribute('aria-selected') === 'true');
  const next = tabs[(i + (ev.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]!;
  selectTab(next);
  next.focus();
});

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

function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

const XFER_STATE: Record<TransferView['state'], string> = {
  queued: '대기',
  active: '진행 중',
  done: '완료',
  error: '실패',
  canceled: '취소됨',
};

function renderConnect(st: ControlState) {
  $('client-warning').hidden = st.clientBuilt;
  const s = st.session;
  $('lamp').className = `lamp${s ? ' live' : ''}`;
  $('status-title').textContent = s ? `${s.deviceName}에서 제어 중` : '대기 중';
  const disp = s && st.displays.length > 1 ? st.displays.find((d) => d.id === s.display) : undefined;
  $('status-desc').textContent = s
    ? [
        `${s.route === 'tailscale' ? '밖에서(Tailscale) ' : ''}${s.remote}에서 ${duration(Date.now() - s.startedAt)}째 연결돼 있습니다.`,
        disp ? `보는 화면은 ${disp.label}입니다.` : '',
      ]
        .filter(Boolean)
        .join(' ')
    : st.addresses.length
      ? '폰에서 앱을 열거나 아래 QR로 접속하세요.'
      : '폰이 접속할 네트워크가 없습니다. Wi-Fi에 연결하거나 Windows 모바일 핫스팟을 켜세요.';
  $('btn-disconnect').hidden = !s;
  $<HTMLButtonElement>('btn-send-files').disabled = !s;
  renderTransfers(st);
  renderTailscale(st);

  const addr = $('addresses');
  const key = st.addresses.map((a) => a.url).join('|') + (st.apk ? '|apk' : '');
  if (addr.dataset.key !== key) {
    addr.dataset.key = key;
    const apk = st.apk
      ? `<div class="qr"><img src="${st.apk.qr}" alt="앱 설치 QR">
          <div><div class="what">안드로이드 앱 받기</div><div class="addr">PC Remote 앱</div>
          <div class="small muted">찍어서 받은 뒤 설치하세요</div></div></div>`
      : '';
    addr.innerHTML =
      apk +
      (st.addresses.length
        ? st.addresses
            .map(
              (a) => `<div class="qr"><img src="${a.qr}" alt="${esc(a.address)} QR">
              <div><div class="what" title="${esc(a.iface)}">${esc(a.hint || a.iface)}</div>
              <div class="addr">${esc(a.address)}:${st.port}</div>
              <div class="small muted">폰 브라우저로 열기</div></div></div>`,
            )
            .join('')
        : '<div class="empty">사설 네트워크 주소가 없습니다.</div>');
  }
}

function renderTransfers(st: ControlState) {
  const list = st.transfers;
  $('btn-clear-xfers').hidden = !list.some((t) => t.state !== 'active' && t.state !== 'queued');
  $('transfers').innerHTML = list
    .map((t) => {
      const pct = t.size ? Math.round((t.done / t.size) * 100) : t.state === 'done' ? 100 : 0;
      const live = t.state === 'active' || t.state === 'queued';
      return `<li class="xfer ${t.state}">
        <span class="name" title="${esc(t.name)}">${esc(t.name)}</span>
        ${live ? `<button class="btn" data-cancel="${esc(t.id)}">취소</button>` : ''}
        <div class="bar"><i style="width:${pct}%"></i></div>
        <div class="meta"><span>${t.dir === 'in' ? '폰에서 받음' : '폰으로 보냄'}</span><span>${live ? `${bytes(t.done)} / ` : ''}${bytes(t.size)}</span><span>${XFER_STATE[t.state]}${t.message ? `, ${esc(t.message)}` : ''}</span></div></li>`;
    })
    .join('');
}

$('transfers').addEventListener('click', (e) => {
  const id = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-cancel]')?.dataset.cancel;
  if (id) ctl.cancelTransfer(id);
});

function renderTailscale(st: ControlState) {
  const ts = st.tailscale;
  const tag = $('ts-tag');
  const lamp = $('ts-lamp');
  const body = $('ts-body');
  const key = JSON.stringify([ts, st.settings.allowExternal, st.settings.externalPin, st.pinSet]);
  if (body.dataset.key === key) return;
  body.dataset.key = key;
  if (!ts.installed) {
    lamp.className = 'lamp';
    tag.textContent = 'Tailscale이 설치돼 있지 않습니다';
    body.innerHTML = `<p class="help">PC와 폰에 Tailscale을 설치하고 같은 계정으로 로그인하면 LTE나 다른 Wi-Fi에서도 이 PC에 연결할 수 있습니다. 공유기 설정이나 서버는 필요 없습니다.</p>
      <div class="row" style="margin-top:12px"><button class="btn" data-url="https://tailscale.com/download">Tailscale 내려받기</button></div>`;
    return;
  }
  if (!ts.connected) {
    lamp.className = 'lamp';
    tag.textContent = 'Tailscale이 꺼져 있습니다';
    body.innerHTML = '<p class="help">트레이의 Tailscale 아이콘에서 로그인(Connect)하면 밖에서 접속할 수 있습니다.</p>';
    return;
  }
  lamp.className = `lamp${st.settings.allowExternal ? ' ready' : ''}`;
  tag.textContent = st.settings.allowExternal ? '밖에서 접속할 수 있습니다' : '밖에서 접속을 껐습니다(설정)';
  body.innerHTML = `<div class="row"><span class="ts-ip">${esc(ts.ip)}</span>${ts.dnsName ? `<span class="muted">${esc(ts.dnsName)}</span>` : ''}</div>
    <ol class="steps">
      <li>폰에 Tailscale 앱을 설치하고 이 PC와 같은 계정으로 로그인합니다.</li>
      <li>집(같은 Wi-Fi)에서 폰 앱으로 이 PC에 한 번 연결합니다. 앱이 밖에서 쓸 주소를 기억합니다.</li>
      <li>밖에서는 폰의 Tailscale을 켠 채 PC Remote 앱에서 이 PC를 누릅니다.</li>
    </ol>
    <p class="help small" style="margin-top:8px">밖에서 연결되면 항상 알림을 띄웁니다. ${st.settings.externalPin && st.pinSet ? 'PIN 확인을 쓰고 있습니다.' : '설정에서 PIN 확인을 켤 수 있습니다.'}</p>`;
}

$('ts-body').addEventListener('click', (e) => {
  const url = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-url]')?.dataset.url;
  if (url) ctl.openExternal(url);
});

function renderDevices(st: ControlState) {
  const body = $('devices');
  if (editing) return; // 이름 편집 중에는 다시 그리지 않는다
  if (!st.devices.length) {
    body.innerHTML = '<tr><td colspan="5" class="empty">등록된 기기가 없습니다. 폰 앱에서 이 PC를 누르면 승인 창이 뜹니다.</td></tr>';
    return;
  }
  body.innerHTML = st.devices
    .map((d) => {
      const live = st.session?.deviceId === d.id;
      return `<tr data-id="${esc(d.id)}">
        <td><span class="dev-name"><span class="lamp${live ? ' live' : ''}" style="--size:10px"></span><span>${esc(d.name)}</span></span></td>
        <td class="num">${date(d.createdAt)}</td>
        <td class="num">${live ? '지금 연결됨' : ago(d.lastSeen)}</td>
        <td class="num">${esc(d.lastIp ?? '-')}</td>
        <td class="actions"><button class="btn" data-act="rename">이름 바꾸기</button> <button class="btn stop" data-act="remove">등록 해제</button></td>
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
  cell.innerHTML = `<input value="${esc(dev.name)}" maxlength="60" aria-label="기기 이름">`;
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
const SETTING_BOOLS = ['autoStart', 'startHidden', 'clipboardSync', 'notifyOnConnect', 'allowExternal', 'fileReceive'] as const;

function renderSettings(st: ControlState) {
  // 서버 쪽에서 바뀔 수 있는 값은 매번 맞춘다
  $<HTMLInputElement>('s-externalPin').checked = st.settings.externalPin && st.pinSet;
  $('btn-pin').textContent = st.pinSet ? 'PIN 바꾸기' : 'PIN 정하기';
  $('pin-help').textContent = st.pinSet
    ? '기기 인증에 더해 PIN을 한 번 더 묻습니다. PIN을 정해 두었습니다.'
    : '기기 인증에 더해 PIN을 한 번 더 묻습니다. 먼저 PIN을 정하세요.';
  $('btn-pin-clear').hidden = !st.pinSet;
  $('download-dir').textContent = st.downloadDir;
  if (settingsFilled) return;
  settingsFilled = true;
  for (const k of SETTING_BOOLS) $<HTMLInputElement>(`s-${k}`).checked = st.settings[k];
  $<HTMLSelectElement>('s-defaultPreset').value = st.settings.defaultPreset;
  $<HTMLSelectElement>('s-externalPreset').value = st.settings.externalPreset;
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
$('s-externalPreset').addEventListener('change', (e) =>
  void ctl.setSettings({ externalPreset: (e.target as HTMLSelectElement).value as Settings['externalPreset'] }),
);

// ── 외부 접속 PIN ───────────────────────────────────────────────────
const pinForm = $<HTMLFormElement>('pin-form');
const pinInput = $<HTMLInputElement>('pin-input');
const openPin = () => {
  pinForm.classList.add('open');
  $('pin-error').textContent = '';
  pinInput.value = '';
  pinInput.focus();
};
$('btn-pin').addEventListener('click', openPin);
$('btn-pin-cancel').addEventListener('click', () => pinForm.classList.remove('open'));
$('btn-pin-clear').addEventListener('click', () => {
  if (!confirm('PIN을 지울까요? PIN 확인도 꺼집니다.')) return;
  void ctl.setPin('').then(() => pinForm.classList.remove('open'));
});
pinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  void ctl.setPin(pinInput.value.trim()).then((err) => {
    if (err) $('pin-error').textContent = err;
    else pinForm.classList.remove('open');
  });
});
$<HTMLInputElement>('s-externalPin').addEventListener('change', (e) => {
  const on = (e.target as HTMLInputElement).checked;
  if (on && !state?.pinSet) {
    (e.target as HTMLInputElement).checked = false;
    openPin();
    return;
  }
  void ctl.setSettings({ externalPin: on });
});

// ── 파일 ────────────────────────────────────────────────────────────
$('btn-send-files').addEventListener('click', () => ctl.pickAndSendFiles());
$('btn-open-dir').addEventListener('click', () => ctl.openDownloadDir());
$('btn-open-dir2').addEventListener('click', () => ctl.openDownloadDir());
$('btn-pick-dir').addEventListener('click', () => void ctl.pickDownloadDir());
$('btn-clear-xfers').addEventListener('click', () => ctl.clearTransfers());

// 창 전체를 끌어다 놓기 영역으로 쓴다
let dragDepth = 0;
const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  document.body.classList.toggle('dragging', !!state?.session);
});
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = state?.session ? 'copy' : 'none';
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) document.body.classList.remove('dragging');
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  const list = Array.from(e.dataTransfer?.files ?? []);
  if (list.length && state?.session) ctl.sendDroppedFiles(list);
});

function row(label: string, value: unknown, cls = '') {
  const v = value === undefined || value === null || value === '' ? '-' : esc(value);
  return `<dt>${esc(label)}</dt><dd class="${cls}">${v}</dd>`;
}

function renderDiag(st: ControlState) {
  const s = st.stats;
  const hw = s?.powerEfficientEncoder;
  $('stats').innerHTML = [
    row('연결 상태', s?.connectionState ?? (st.session ? '시작 중' : '대기')),
    row('코덱', s?.codec),
    row('인코더', s?.encoderImplementation),
    row('인코더 종류', hw === true ? '하드웨어' : hw === false ? '소프트웨어' : '모름', hw === true ? 'good' : hw === false ? 'bad' : ''),
    row('보내는 해상도', s?.width ? `${s.width}x${s.height}` : undefined),
    row('fps', s?.fps),
    row('비트레이트', s?.bitrateKbps !== undefined ? `${(s.bitrateKbps / 1000).toFixed(1)} Mbps` : undefined),
    row('화질 제한 원인', s?.qualityLimitationReason),
    row('왕복 지연(RTT)', s?.rttMs !== undefined ? `${s.rttMs} ms` : undefined),
    row('PC 쪽 경로', s?.localCandidate),
    row('폰 쪽 경로', s?.remoteCandidate),
    row('시스템 CPU', `${st.cpu.systemPercent}%`, st.cpu.systemPercent > 10 ? 'bad' : 'good'),
    row('앱 CPU', `${st.cpu.appReported}%`),
    row('입력 방식', st.inputBackend),
  ].join('');
  $('logs').innerHTML = st.logs
    .slice()
    .reverse()
    .map((l) => `<div class="${l.level}">${new Date(l.at).toLocaleTimeString()} ${esc(l.msg)}</div>`)
    .join('');
}

ctl.onState((st) => {
  state = st;
  $('pcname').textContent = st.pcName;
  $('version').textContent = `v${st.version}`;
  document.title = st.session ? `PC Remote: ${st.session.deviceName}에서 제어 중` : 'PC Remote';
  renderConnect(st);
  renderDevices(st);
  renderSettings(st);
  renderDiag(st);
});

$('btn-disconnect').addEventListener('click', () => ctl.disconnect());
$('btn-clock').addEventListener('click', () => ctl.openClock());
$('btn-internals').addEventListener('click', () => ctl.openWebrtcInternals());
$('btn-logs').addEventListener('click', () => ctl.openLogs());
