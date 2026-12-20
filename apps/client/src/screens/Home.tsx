import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { APK_PATH, DEFAULT_PORT } from '@pcremote/protocol';
import { discover, exitApp, fetchInfo, isNative, onBackButton, resolveTarget, sameOriginTarget, type AddrKind, type Target } from '../platform';
import { listPairings, removePairing } from '../storage';

interface Item {
  agentId: string;
  name: string;
  host: string;
  port: number;
  paired: boolean;
  online?: boolean;
  kind?: AddrKind;
}

function parseTarget(text: string): Target | null {
  const m = /^\s*(?:https?:\/\/)?([^\s/:]+)(?::(\d+))?\s*\/?\s*$/.exec(text);
  if (!m?.[1]) return null;
  return { host: m[1], port: m[2] ? Number(m[2]) : DEFAULT_PORT };
}

export function Home({ onConnect }: { onConnect(t: Target): void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [scanning, setScanning] = useState(false);
  const [manual, setManual] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [apk, setApk] = useState(false);

  const refresh = useCallback(async () => {
    setScanning(true);
    setError(null);
    const map = new Map<string, Item>();
    for (const p of listPairings()) map.set(p.agentId, { agentId: p.agentId, name: p.name, host: p.host, port: p.port, paired: true });
    setItems([...map.values()]);
    const found = await discover();
    for (const a of found) {
      const prev = map.get(a.agentId);
      map.set(a.agentId, { agentId: a.agentId, name: a.name, host: a.host, port: a.port, paired: !!prev?.paired, online: true });
    }
    // 목록에 안 잡힌 등록 PC는 저장된 주소(LAN·Tailscale)를 모두 확인한다
    await Promise.all(
      [...map.values()]
        .filter((i) => i.online === undefined)
        .map(async (i) => {
          const r = i.paired ? await resolveTarget({ host: i.host, port: i.port }) : null;
          if (r && r.info.agentId === i.agentId) {
            i.online = true;
            i.host = r.target.host;
            i.kind = r.kind;
          } else {
            const info = r ? null : await fetchInfo({ host: i.host, port: i.port });
            i.online = info?.agentId === i.agentId;
          }
        }),
    );
    setItems([...map.values()].sort((a, b) => Number(!!b.online) - Number(!!a.online) || Number(b.paired) - Number(a.paired)));
    setScanning(false);
  }, []);

  useEffect(() => {
    void refresh();
    const same = sameOriginTarget();
    if (same) void fetchInfo(same).then((i) => setApk(!!i?.apk));
  }, [refresh]);

  useEffect(() => onBackButton(exitApp), []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = parseTarget(manual);
    if (!t) {
      setError('PC 주소를 확인하세요. 예: 192.168.137.1');
      return;
    }
    onConnect(t);
  };

  const forget = (i: Item) => {
    if (!confirm(`'${i.name}' 등록을 지울까요? 다음에 연결할 때 PC에서 다시 허용해야 합니다.`)) return;
    removePairing(i.agentId);
    void refresh();
  };

  const statusOf = (i: Item) =>
    i.online ? (i.kind === 'tailscale' ? '밖에서 연결(Tailscale)' : '켜짐') : i.online === false ? '꺼짐' : '확인 중';

  return (
    <div className="home">
      <div className="home-inner">
        <header className="home-head">
          <h1>PC Remote</h1>
          <button className="btn" onClick={() => void refresh()} disabled={scanning}>
            {scanning ? '찾는 중' : '새로 찾기'}
          </button>
        </header>
        <p className="lede">PC에서 PC Remote를 켜고, 폰을 같은 Wi-Fi나 PC 핫스팟에 연결하세요. 밖에서는 Tailscale로 연결됩니다.</p>

        <ul className="pcs">
          {items.map((i) => (
            <li key={i.agentId} className="pc-row">
              <button className="pc" onClick={() => onConnect({ host: i.host, port: i.port })}>
                <span className={`lamp${i.online ? ' ready' : i.online === undefined ? ' wait blink' : ''}`} />
                <span className="pc-text">
                  <span className="pc-name">{i.name}</span>
                  <span className="pc-sub">
                    <span>
                      {i.host}
                      {i.port !== DEFAULT_PORT ? `:${i.port}` : ''}
                    </span>
                    <span>{statusOf(i)}</span>
                    {!i.paired && <span>처음 연결</span>}
                  </span>
                </span>
              </button>
              {i.paired && (
                <button className="icon-btn" onClick={() => forget(i)} aria-label={`${i.name} 등록 지우기`}>
                  ✕
                </button>
              )}
            </li>
          ))}
          {!scanning && items.length === 0 && (
            <li className="empty">
              <p>찾은 PC가 없습니다.</p>
              <p className="muted small">PC 프로그램이 켜져 있는지, 폰이 PC와 같은 네트워크에 있는지 확인하세요. 아래에 PC 주소를 직접 넣어도 됩니다.</p>
            </li>
          )}
        </ul>

        <section className="manual">
          <h2>주소로 연결</h2>
          <form onSubmit={submit}>
            <input
              className="field"
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              placeholder="예: 192.168.137.1"
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              aria-label="PC 주소"
            />
            <button className="btn primary" type="submit">
              연결
            </button>
          </form>
          {error && <p className="error">{error}</p>}
        </section>

        {!isNative && apk && (
          <div className="apk">
            <a className="btn" href={APK_PATH}>
              안드로이드 앱 받기
            </a>
          </div>
        )}
      </div>
    </div>
  );
}
