import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  APK_PATH,
  QUALITY_PRESET_ORDER,
  type AgentInfo,
  type AgentMsg,
  type DisplayInfo,
  type InputMsg,
  type KeyName,
  type QualityPreset,
  type Route,
} from '@pcremote/protocol';
import { RemoteConnection, type ConnState, type ReceiverStats } from '../connection';
import { FileTransfers, type Transfer } from '../files';
import { GestureController } from '../gestures';
import { KeyboardBridge } from '../keyboard';
import {
  deviceName,
  isNative,
  keepAwake,
  onBackButton,
  readClipboard,
  resolveTarget,
  viewFile,
  writeClipboard,
  type Target,
} from '../platform';
import { getPairing, loadPrefs, removePairing, savePairing, savePrefs, touchPairing, type Prefs } from '../storage';
import { IDENTITY, clampView, follow, panBy, zoomAt, zoomToPoint, type View } from '../view';
import { Sheet, Toggle } from '../components/Sheet';

interface KeyButton {
  label: string;
  msg: InputMsg;
}

const key = (k: KeyName, mods?: KeyName[]): InputMsg => ({ t: 'key', k, mods });

const KEYS: KeyButton[] = [
  { label: 'Esc', msg: key('esc') },
  { label: 'Tab', msg: key('tab') },
  { label: 'Enter', msg: key('enter') },
  { label: '⌫', msg: key('backspace') },
  { label: 'Del', msg: key('delete') },
  { label: '←', msg: key('left') },
  { label: '↑', msg: key('up') },
  { label: '↓', msg: key('down') },
  { label: '→', msg: key('right') },
  { label: '한/영', msg: key('hangul') },
  { label: '복사', msg: key('c', ['ctrl']) },
  { label: '붙여넣기', msg: key('v', ['ctrl']) },
  { label: '잘라내기', msg: key('x', ['ctrl']) },
  { label: '전체선택', msg: key('a', ['ctrl']) },
  { label: '실행취소', msg: key('z', ['ctrl']) },
  { label: '저장', msg: key('s', ['ctrl']) },
  { label: 'Alt+Tab', msg: key('tab', ['alt']) },
  { label: '창 닫기', msg: key('f4', ['alt']) },
  { label: 'Win', msg: key('win') },
  { label: '바탕화면', msg: key('d', ['win']) },
  { label: '탐색기', msg: key('e', ['win']) },
  { label: '작업관리자', msg: key('esc', ['ctrl', 'shift']) },
  { label: '새 탭', msg: key('t', ['ctrl']) },
  { label: '탭 닫기', msg: key('w', ['ctrl']) },
  { label: 'Home', msg: key('home') },
  { label: 'End', msg: key('end') },
  { label: 'PgUp', msg: key('pageup') },
  { label: 'PgDn', msg: key('pagedown') },
  { label: 'F5', msg: key('f5') },
  { label: 'F11', msg: key('f11') },
];

const PRESET_LABEL: Record<QualityPreset, string> = { saver: '절약', speed: '속도', balanced: '균형', quality: '화질' };
const nextPreset = (p: QualityPreset) =>
  QUALITY_PRESET_ORDER[(QUALITY_PRESET_ORDER.indexOf(p) + 1) % QUALITY_PRESET_ORDER.length]!;

function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

const XFER_STATE: Record<Transfer['state'], string> = {
  queued: '대기',
  active: '전송 중',
  saving: '저장 중',
  done: '완료',
  error: '실패',
  canceled: '취소됨',
};

const STATE_LABEL: Record<ConnState, string> = {
  connecting: 'PC에 접속 중…',
  authenticating: '기기 확인 중…',
  pairing: 'PC에서 허용을 눌러 주세요',
  pin: '외부 접속 PIN을 입력하세요',
  signaling: '화면 연결 중…',
  connected: '연결됨',
  disconnected: '연결이 끊겼습니다. 다시 연결하는 중…',
  error: '연결할 수 없습니다',
};

function contentRect(video: HTMLVideoElement) {
  const r = video.getBoundingClientRect(); // transform(확대)이 반영된 크기
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || !r.width || !r.height) return null;
  const scale = Math.min(r.width / vw, r.height / vh);
  const w = vw * scale;
  const h = vh * scale;
  return { x: r.left + (r.width - w) / 2, y: r.top + (r.height - h) / 2, w, h, scale };
}

interface Props {
  target: Target;
  standalone: boolean;
  onExit(): void;
}

export function Remote({ target, standalone, onExit }: Props) {
  const [state, setState] = useState<ConnState>('connecting');
  const [detail, setDetail] = useState<string>();
  const [fatal, setFatal] = useState(false);
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [info, setInfo] = useState<AgentInfo | null>(null);
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  const [barOpen, setBarOpen] = useState(true);
  const [keysOpen, setKeysOpen] = useState(false);
  const [sheet, setSheet] = useState<null | 'settings' | 'clip' | 'help' | 'files' | 'displays'>(null);
  const [stats, setStats] = useState<ReceiverStats | null>(null);
  const [composing, setComposing] = useState('');
  const [kbFocused, setKbFocused] = useState(false);
  const [kbShown, setKbShown] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [preset, setPreset] = useState<QualityPreset>('balanced');
  const [pcClip, setPcClip] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [route, setRoute] = useState<Route | null>(null);
  const [activeHost, setActiveHost] = useState(target.host);
  const [displays, setDisplays] = useState<DisplayInfo[]>([]);
  const [currentDisplay, setCurrentDisplay] = useState('');
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [saveDir, setSaveDir] = useState('');
  const [pin, setPin] = useState('');

  const appRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const connRef = useRef<RemoteConnection | null>(null);
  const kbRef = useRef<KeyboardBridge | null>(null);
  const viewRef = useRef<View>(IDENTITY);
  const prefsRef = useRef(prefs);
  const cursorRef = useRef({ x: 0.5, y: 0.5 });
  const autoZoomedRef = useRef(false);
  const toastTimer = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const displayRef = useRef('');
  const filesRef = useRef<FileTransfers | null>(null);
  prefsRef.current = prefs;

  const typing = kbFocused || kbShown;

  const setPrefs = useCallback((patch: Partial<Prefs>) => {
    setPrefsState((p) => {
      const next = { ...p, ...patch };
      savePrefs(next);
      return next;
    });
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  if (!filesRef.current) filesRef.current = new FileTransfers(setTransfers, (m) => showToast(m));
  const files = filesRef.current;

  // ── 화면 확대 ────────────────────────────────────────────────────
  const size = () => {
    const el = appRef.current;
    return { w: el?.clientWidth ?? window.innerWidth, h: el?.clientHeight ?? window.innerHeight };
  };
  const videoSize = () => ({ vw: videoRef.current?.videoWidth ?? 0, vh: videoRef.current?.videoHeight ?? 0 });

  const applyView = useCallback((v: View) => {
    viewRef.current = v;
    const el = videoRef.current;
    if (el) el.style.transform = v.s > 1.001 ? `translate(${v.tx}px, ${v.ty}px) scale(${v.s})` : '';
    setZoom(Math.round(v.s * 10) / 10);
  }, []);

  const zoomToCursor = useCallback(
    (s: number) => {
      const { w, h } = size();
      const { vw, vh } = videoSize();
      applyView(zoomToPoint(s, cursorRef.current.x, cursorRef.current.y, w, h, vw, vh));
    },
    [applyView],
  );

  // ── PC → 폰 메시지 ───────────────────────────────────────────────
  const onAgentMsg = useRef<(m: AgentMsg) => void>(() => {});
  onAgentMsg.current = (m: AgentMsg) => {
    if (m.t === 'cursor') {
      cursorRef.current = { x: m.x, y: m.y };
      if (viewRef.current.s > 1.001 && prefsRef.current.mode === 'trackpad' && m.visible) {
        const { w, h } = size();
        const { vw, vh } = videoSize();
        applyView(follow(viewRef.current, m.x, m.y, w, h, vw, vh));
      }
    } else if (m.t === 'clip') {
      setPcClip(m.text);
      if (prefsRef.current.autoCopyClip) {
        void writeClipboard(m.text).then((ok) =>
          showToast(ok ? 'PC에서 복사한 내용을 폰에도 복사했어요' : 'PC 복사 내용을 받았어요 · 클립보드 메뉴에서 복사'),
        );
      } else {
        showToast('PC 복사 내용을 받았어요');
      }
    } else if (m.t === 'quality') {
      setPreset(m.preset);
    } else if (m.t === 'displays') {
      setDisplays(m.list);
      setCurrentDisplay(m.current);
      if (displayRef.current && displayRef.current !== m.current) {
        // 모니터가 바뀌면 확대를 풀고 화면 비율을 다시 맞춘다
        autoZoomedRef.current = false;
        applyView(IDENTITY);
      }
      displayRef.current = m.current;
    }
  };

  // ── 연결 + 자동 재연결 ────────────────────────────────────────────
  useEffect(() => {
    let disposed = false;
    let timer = 0;
    let retry = 0;
    const schedule = () => {
      if (disposed) return;
      const wait = Math.min(10_000, 1000 * 2 ** retry++);
      timer = window.setTimeout(() => void open(), wait);
    };
    const open = async () => {
      if (disposed) return;
      setFatal(false);
      setPairCode(null);
      setPin('');
      const [res, name] = await Promise.all([resolveTarget(target), deviceName()]);
      if (disposed) return;
      if (!res) {
        setState('disconnected');
        setDetail(
          `${target.host}에서 PC Remote를 찾지 못했습니다. PC 프로그램이 켜져 있고 같은 네트워크인지, 밖이라면 폰의 Tailscale이 켜져 있는지 확인하세요.`,
        );
        schedule();
        return;
      }
      const { target: t, info: inf } = res;
      setInfo(inf);
      setActiveHost(t.host);
      const p = getPairing(inf.agentId);
      const c: RemoteConnection = new RemoteConnection(t, p ? { deviceId: p.deviceId, key: p.key } : null, name, inf.agentId, {
        onState: (s, d) => {
          if (disposed || connRef.current !== c) return;
          setState(s);
          setDetail(d);
          if (s === 'connected') {
            retry = 0;
            setPairCode(null);
          }
          if (s === 'error') setFatal(c.fatal);
          if (s === 'disconnected' || (s === 'error' && !c.fatal)) schedule();
        },
        onStream: (stream) => {
          const v = videoRef.current;
          if (!v) return;
          v.srcObject = stream;
          void v.play().catch(() => {});
        },
        onPairCode: setPairCode,
        onPaired: (cr) =>
          savePairing({
            agentId: inf.agentId,
            name: inf.name,
            host: t.host,
            port: t.port,
            deviceId: cr.deviceId,
            key: cr.key,
            lastConnected: Date.now(),
          }),
        onUnpaired: () => removePairing(inf.agentId),
        onReady: (m) => {
          touchPairing(m.agentId, t.host, t.port, m.agentName, m.addresses);
          setRoute(m.route);
          setSaveDir(m.saveDir);
        },
        onAgentMsg: (m) => onAgentMsg.current(m),
        onFileChannel: (ch) => files.attach(ch),
      });
      connRef.current?.close();
      connRef.current = c;
      c.connect();
    };
    void open();
    const onVisible = () => {
      if (document.visibilityState === 'visible' && retry > 0) {
        clearTimeout(timer);
        void open();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      connRef.current?.close();
      connRef.current = null;
    };
  }, [target, attempt, files]);

  // 연결 중에는 화면 유지(앱: 몰입 모드 포함)
  useEffect(() => {
    if (state !== 'connected') return;
    void keepAwake(true);
    if (route === 'tailscale') showToast('외부(Tailscale)로 연결됨 · 데이터 절약 화질로 시작합니다');
    if (!prefsRef.current.seenHelp) {
      setSheet('help');
      setPrefs({ seenHelp: true });
    }
    return () => void keepAwake(false);
  }, [state, setPrefs, route, showToast]);

  // ── 제스처 ──────────────────────────────────────────────────────
  useEffect(() => {
    const el = layerRef.current;
    if (!el) return;
    const local = (cx: number, cy: number) => {
      const r = appRef.current?.getBoundingClientRect();
      return { x: cx - (r?.left ?? 0), y: cy - (r?.top ?? 0) };
    };
    const g = new GestureController(el, {
      sink: () => (connRef.current?.canSend ? connRef.current : null),
      mode: () => prefsRef.current.mode,
      sensitivity: () => prefsRef.current.sensitivity,
      toNormalized: (cx, cy) => {
        const v = videoRef.current;
        const r = v && contentRect(v);
        if (!r) return null;
        const x = (cx - r.x) / r.w;
        const y = (cy - r.y) / r.h;
        if (x < -0.02 || x > 1.02 || y < -0.02 || y > 1.02) return null;
        return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
      },
      pcPerCss: () => {
        const v = videoRef.current;
        const r = v && contentRect(v);
        return r ? 1 / r.scale : 1;
      },
      panInsteadOfScroll: () => prefsRef.current.mode === 'touch' && viewRef.current.s > 1.01,
      onPinch: (factor, cx, cy) => {
        const { w, h } = size();
        const p = local(cx, cy);
        autoZoomedRef.current = false;
        applyView(zoomAt(viewRef.current, factor, p.x, p.y, w, h));
      },
      onPan: (dx, dy) => {
        const { w, h } = size();
        applyView(panBy(viewRef.current, dx, dy, w, h));
      },
      onThreeFingerTap: () => setBarOpen((o) => !o),
    });
    return () => g.destroy();
  }, [applyView]);

  // ── 키보드 ──────────────────────────────────────────────────────
  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    const kb = new KeyboardBridge(ta, (m) => connRef.current?.send(m), setComposing, setKbFocused);
    kbRef.current = kb;
    return () => kb.destroy();
  }, []);

  // 실제로 보이는 영역(키보드 제외)에 앱 크기를 맞춘다. 키보드가 뒤로가기로 내려가면 입력창 포커스도 푼다
  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    let baseline = vv?.height ?? window.innerHeight;
    let wasShown = false;
    const update = () => {
      const h = vv?.height ?? window.innerHeight;
      root.style.setProperty('--vv-h', `${Math.round(h)}px`);
      root.style.setProperty('--vv-top', `${Math.round(vv?.offsetTop ?? 0)}px`);
      const focused = kbRef.current?.focused ?? false;
      if (!focused) baseline = h;
      const shown = focused && baseline - h > 100;
      if (wasShown && !shown && focused) kbRef.current?.hide();
      wasShown = shown;
      setKbShown(shown);
      // 크기가 바뀌면 확대 상태를 커서 기준으로 다시 맞춘다
      requestAnimationFrame(() => {
        const v = viewRef.current;
        if (v.s > 1.001) zoomToCursor(v.s);
        else applyView(clampView(v, size().w, size().h));
      });
    };
    const onRotate = () => {
      kbRef.current?.hide();
      window.setTimeout(update, 300);
    };
    update();
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', onRotate);
    return () => {
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', onRotate);
    };
  }, [applyView, zoomToCursor]);

  // 가로 화면에서 키보드가 뜨면 커서 주변을 2배로 자동 확대
  useEffect(() => {
    if (typing) {
      const { w, h } = size();
      if (prefsRef.current.autoZoomTyping && viewRef.current.s <= 1.001 && w > h * 1.2) {
        autoZoomedRef.current = true;
        zoomToCursor(2);
      }
    } else if (autoZoomedRef.current) {
      autoZoomedRef.current = false;
      applyView(IDENTITY);
    }
  }, [typing, zoomToCursor, applyView]);

  // ── 통계 ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!prefs.showStats) return;
    const id = window.setInterval(async () => {
      setStats((await connRef.current?.stats().catch(() => null)) ?? null);
    }, 1000);
    return () => clearInterval(id);
  }, [prefs.showStats]);

  // ── 동작 ────────────────────────────────────────────────────────
  const send = useCallback((m: InputMsg) => connRef.current?.send(m), []);

  const exit = useCallback(() => {
    connRef.current?.close();
    connRef.current = null;
    void keepAwake(false);
    onExit();
  }, [onExit]);

  const toggleKeyboard = () => {
    const kb = kbRef.current;
    if (!kb) return;
    if (typing) kb.hide();
    else kb.show();
  };

  const toggleZoom = () => {
    autoZoomedRef.current = false;
    if (viewRef.current.s > 1.001) applyView(IDENTITY);
    else zoomToCursor(2);
  };

  const cyclePreset = () => {
    const next = nextPreset(preset);
    setPreset(next);
    send({ t: 'quality', preset: next });
    showToast(`화질: ${PRESET_LABEL[next]}`);
  };

  const sendClipboard = async (paste: boolean) => {
    const text = await readClipboard();
    if (!text) {
      showToast(isNative ? '폰 클립보드가 비어 있어요' : '이 브라우저에서는 폰 클립보드를 읽을 수 없어요. 앱을 쓰세요');
      return;
    }
    send({ t: 'clip-set', text, paste });
    showToast(paste ? 'PC에 붙여넣었어요' : 'PC 클립보드로 보냈어요');
    setSheet(null);
  };

  const submitPin = () => {
    if (!connRef.current?.submitPin(pin.trim())) showToast('PIN은 숫자 4~8자리입니다');
    setPin('');
  };

  const pickFiles = () => fileInputRef.current?.click();
  const onFilesPicked = (list: FileList | null) => {
    const arr = Array.from(list ?? []);
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!arr.length) return;
    files.send(arr);
    showToast(`파일 ${arr.length}개를 PC로 보냅니다`);
  };
  const pullFiles = () => {
    if (!files.pull()) showToast('연결된 뒤에 다시 시도하세요');
  };
  const openTransfer = async (t: Transfer) => {
    if (!t.uri) return;
    const err = await viewFile(t.uri, t.mime);
    if (err) showToast(err);
  };
  const activeXfers = transfers.filter((t) => t.state === 'active' || t.state === 'queued' || t.state === 'saving').length;
  const displayIndex = displays.findIndex((d) => d.id === currentDisplay);

  // 앱 뒤로가기: 패널 닫기 → 키보드 닫기 → 연결 끊고 목록으로
  useEffect(
    () =>
      onBackButton(() => {
        if (sheet) setSheet(null);
        else if (typing) kbRef.current?.hide();
        else exit();
      }),
    [sheet, typing, exit],
  );

  // 버튼을 눌러도 키보드 포커스가 빠지지 않게
  const keep = (e: ReactPointerEvent) => e.preventDefault();
  const busy = state === 'connecting' || state === 'authenticating' || state === 'signaling';

  return (
    <div ref={appRef} className="app">
      <video ref={videoRef} className="screen" autoPlay playsInline muted />
      <div ref={layerRef} className="touch-layer" />

      {state !== 'connected' && (
        <div className="overlay">
          <div className="overlay-card">
            {info && <div className="overlay-pc">{info.name}</div>}
            {busy && <div className="spinner" />}
            <p className="state">{STATE_LABEL[state]}</p>
            {state === 'pairing' && pairCode && (
              <>
                <div className="pair-code">{pairCode}</div>
                <p className="detail">PC 화면에 같은 숫자가 보이면 허용을 누르세요. 처음 한 번만 필요합니다.</p>
              </>
            )}
            {state === 'pin' && (
              <form
                className="pin-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  submitPin();
                }}
              >
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={8}
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                  placeholder="숫자 4~8자리"
                  autoFocus
                />
                <button className="btn primary" type="submit">
                  확인
                </button>
              </form>
            )}
            {detail && state !== 'pairing' && <p className="detail">{detail}</p>}
            <div className="overlay-actions">
              {(state === 'error' || state === 'disconnected') && (
                <button
                  className="btn primary"
                  onClick={() => {
                    setState('connecting');
                    setDetail(undefined);
                    setAttempt((a) => a + 1);
                  }}
                >
                  다시 연결
                </button>
              )}
              <button className="btn" onClick={exit}>
                {standalone && !isNative ? 'PC 목록' : '나가기'}
              </button>
            </div>
            {fatal && state === 'error' && <p className="detail small">자동으로 다시 연결하지 않습니다.</p>}
          </div>
        </div>
      )}

      {prefs.showStats && stats && !typing && state === 'connected' && (
        <div className="stats">
          <div>
            {stats.width}x{stats.height} · {stats.fps ?? '-'}fps · {stats.bitrateKbps ? (stats.bitrateKbps / 1000).toFixed(1) : '-'}Mbps
          </div>
          <div>
            RTT {stats.rttMs ?? '-'}ms · 지터 {stats.jitterMs ?? '-'}ms · 드롭 {stats.framesDropped ?? '-'}
          </div>
          <div>
            {stats.codec ?? '-'} · {stats.decoder ?? '디코더 미확인'}
            {stats.powerEfficientDecoder !== undefined && (stats.powerEfficientDecoder ? ' (HW)' : ' (SW)')}
          </div>
        </div>
      )}

      {composing && <div className="composing">{composing}</div>}
      {toast && <div className="toast">{toast}</div>}

      <textarea
        ref={taRef}
        className="kb-input"
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        aria-label="PC로 보낼 텍스트"
      />

      {state === 'connected' && !typing && (
        <button className="bar-toggle" onPointerDown={keep} onClick={() => setBarOpen((o) => !o)} aria-label="툴바">
          {barOpen ? '▾' : '▴'}
        </button>
      )}

      {state === 'connected' && (barOpen || typing) && (
        <div className={`bar${typing ? ' typing' : ''}`} onPointerDown={keep}>
          {!typing && (
            <div className="row">
              <button className="accent" onClick={() => setPrefs({ mode: prefs.mode === 'trackpad' ? 'touch' : 'trackpad' })}>
                {prefs.mode === 'trackpad' ? '트랙패드' : '터치'}
              </button>
              <button onClick={toggleKeyboard}>키보드</button>
              <button className={keysOpen ? 'on' : ''} onClick={() => setKeysOpen((o) => !o)}>
                단축키
              </button>
              <button onClick={() => setSheet('clip')}>클립보드</button>
              <button className={activeXfers ? 'on' : ''} onClick={() => setSheet('files')}>
                {activeXfers ? `파일 ${activeXfers}` : '파일'}
              </button>
              {displays.length > 1 && (
                <button onClick={() => setSheet('displays')}>모니터 {displayIndex >= 0 ? displayIndex + 1 : ''}</button>
              )}
              <button className={zoom > 1 ? 'on' : ''} onClick={toggleZoom}>
                {zoom > 1 ? `${zoom.toFixed(1)}x` : '확대'}
              </button>
              <button onClick={cyclePreset}>화질 {PRESET_LABEL[preset]}</button>
              <button onClick={() => setSheet('settings')}>설정</button>
              <button className="danger" onClick={exit}>
                끊기
              </button>
            </div>
          )}
          {(keysOpen || typing) && (
            <div className="row keys">
              {typing && (
                <button className="accent" onClick={toggleKeyboard}>
                  키보드 닫기
                </button>
              )}
              {KEYS.map((k) => (
                <button key={k.label} onClick={() => send(k.msg)}>
                  {k.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {sheet === 'clip' && (
        <Sheet title="클립보드" onClose={() => setSheet(null)}>
          <div className="sheet-section">
            <div className="sheet-label">폰 → PC</div>
            <div className="sheet-actions">
              <button className="btn" onClick={() => void sendClipboard(false)}>
                PC로 보내기
              </button>
              <button className="btn primary" onClick={() => void sendClipboard(true)}>
                보내고 붙여넣기
              </button>
            </div>
          </div>
          <div className="sheet-section">
            <div className="sheet-label">PC에서 마지막으로 복사한 내용</div>
            {pcClip ? (
              <>
                <div className="clip-preview">{pcClip.length > 300 ? `${pcClip.slice(0, 300)}…` : pcClip}</div>
                <button
                  className="btn"
                  onClick={() => void writeClipboard(pcClip).then((ok) => showToast(ok ? '폰에 복사했어요' : '복사하지 못했어요'))}
                >
                  폰에 복사
                </button>
              </>
            ) : (
              <div className="muted">아직 없습니다. PC에서 텍스트를 복사하면 여기에 나타납니다.</div>
            )}
          </div>
        </Sheet>
      )}

      <input ref={fileInputRef} type="file" multiple hidden onChange={(e) => onFilesPicked(e.target.files)} />

      {sheet === 'files' && (
        <Sheet title="파일 전송" onClose={() => setSheet(null)}>
          <div className="sheet-section">
            <div className="sheet-label">폰 → PC</div>
            <div className="sheet-actions">
              <button className="btn primary" onClick={pickFiles}>
                파일 보내기
              </button>
            </div>
            <div className="muted small">PC의 {saveDir || '받은 파일 폴더'}에 저장됩니다.</div>
          </div>
          <div className="sheet-section">
            <div className="sheet-label">PC → 폰</div>
            <div className="sheet-actions">
              <button className="btn" onClick={pullFiles}>
                PC에서 복사한 파일 받기
              </button>
              <button className="btn" onClick={() => send({ t: 'key', k: 'c', mods: ['ctrl'] })}>
                PC에서 복사(Ctrl+C)
              </button>
            </div>
            <div className="muted small">
              PC 탐색기에서 파일을 고르고 복사한 뒤 받기를 누르세요. PC 앱 창에 파일을 끌어다 놓아도 폰으로 옵니다.
              {isNative ? ' 받은 파일은 다운로드/PC Remote 폴더에 저장됩니다.' : ''}
            </div>
          </div>
          {transfers.length > 0 && (
            <div className="sheet-section">
              <div className="sheet-label">
                전송 목록
                <button className="link" onClick={() => files.clearFinished()}>
                  끝난 항목 지우기
                </button>
              </div>
              <ul className="xfers">
                {transfers.map((t) => {
                  const live = t.state === 'active' || t.state === 'queued' || t.state === 'saving';
                  const pct = t.size ? Math.round((t.done / t.size) * 100) : t.state === 'done' ? 100 : 0;
                  return (
                    <li key={t.id} className={`xfer ${t.state}`}>
                      <div className="xfer-top">
                        <span className="xfer-dir">{t.dir === 'up' ? '↑' : '↓'}</span>
                        <span className="xfer-name">{t.name}</span>
                        {live && (
                          <button className="link" onClick={() => files.cancel(t.id)}>
                            취소
                          </button>
                        )}
                        {t.state === 'done' && t.dir === 'down' && t.uri && isNative && (
                          <button className="link" onClick={() => void openTransfer(t)}>
                            열기
                          </button>
                        )}
                      </div>
                      <div className="xfer-bar">
                        <i style={{ width: `${pct}%` }} />
                      </div>
                      <div className="xfer-meta">
                        {live ? `${bytes(t.done)} / ` : ''}
                        {bytes(t.size)} · {XFER_STATE[t.state]}
                        {t.message ? ` · ${t.message}` : ''}
                        {t.state === 'done' && t.folder ? ` · ${t.folder}` : ''}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </Sheet>
      )}

      {sheet === 'displays' && (
        <Sheet title="모니터" onClose={() => setSheet(null)}>
          <ul className="display-list">
            {displays.map((d, i) => (
              <li key={d.id}>
                <button
                  className={`display-item${d.id === currentDisplay ? ' on' : ''}`}
                  onClick={() => {
                    if (d.id !== currentDisplay) send({ t: 'display', id: d.id });
                    setSheet(null);
                  }}
                >
                  <span className="display-no">{i + 1}</span>
                  <span className="display-text">
                    <span>{d.label}</span>
                    <span className="muted small">
                      {d.width}x{d.height}
                      {d.primary ? ' · 주 모니터' : ''}
                    </span>
                  </span>
                  {d.id === currentDisplay && <span className="tag">보는 중</span>}
                </button>
              </li>
            ))}
          </ul>
        </Sheet>
      )}

      {sheet === 'settings' && (
        <Sheet title="설정" onClose={() => setSheet(null)}>
          <div className="setting">
            <span>
              <span className="setting-label">커서 감도 {prefs.sensitivity.toFixed(2)}</span>
              <span className="setting-help">트랙패드 모드에서 커서가 움직이는 속도</span>
            </span>
          </div>
          <input
            type="range"
            min={0.5}
            max={2.5}
            step={0.25}
            value={prefs.sensitivity}
            onChange={(e) => setPrefs({ sensitivity: Number(e.target.value) })}
            className="slider"
          />
          <Toggle label="PC 복사 → 폰 자동 복사" help="PC에서 복사한 텍스트를 폰 클립보드에도 넣습니다" checked={prefs.autoCopyClip} onChange={(v) => setPrefs({ autoCopyClip: v })} />
          <Toggle label="키보드를 열면 자동 확대" help="가로 화면에서 커서 주변을 2배로 확대합니다" checked={prefs.autoZoomTyping} onChange={(v) => setPrefs({ autoZoomTyping: v })} />
          <Toggle label="연결 통계 표시" help="해상도, fps, 지연(RTT)" checked={prefs.showStats} onChange={(v) => setPrefs({ showStats: v })} />
          <div className="sheet-actions">
            <button className="btn" onClick={() => setSheet('help')}>
              조작 방법
            </button>
            {!isNative && info?.apk && (
              <a className="btn" href={APK_PATH}>
                안드로이드 앱 받기
              </a>
            )}
          </div>
          <p className="muted small">
            {info ? `${info.name} · PC Remote ${info.version}` : ''}
            {route ? ` · ${route === 'tailscale' ? '외부(Tailscale)' : '같은 네트워크'} ${activeHost}` : ''}
          </p>
        </Sheet>
      )}

      {sheet === 'help' && (
        <Sheet title="조작 방법" onClose={() => setSheet(null)}>
          <table className="help">
            <thead>
              <tr>
                <th />
                <th>트랙패드 모드</th>
                <th>터치 모드</th>
              </tr>
            </thead>
            <tbody>
              <tr><th>한 손가락 이동</th><td>커서 이동</td><td>그 위치에서 끌기</td></tr>
              <tr><th>탭</th><td>클릭</td><td>그 위치 클릭</td></tr>
              <tr><th>길게 누름</th><td>누른 채 이동하면 끌기</td><td>그 위치 우클릭</td></tr>
              <tr><th>두 손가락 탭</th><td>우클릭</td><td>우클릭</td></tr>
              <tr><th>두 손가락 이동</th><td>스크롤</td><td>스크롤(확대 중엔 화면 이동)</td></tr>
              <tr><th>핀치</th><td>확대(커서를 따라감)</td><td>확대</td></tr>
              <tr><th>세 손가락 탭</th><td colSpan={2}>툴바 숨기기/보이기</td></tr>
            </tbody>
          </table>
          <p className="muted small">글자를 입력할 때는 키보드 버튼을 누르세요. 한글은 글자가 완성될 때 PC에 들어갑니다.</p>
        </Sheet>
      )}
    </div>
  );
}
