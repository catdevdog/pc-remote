import { useMemo, useState } from 'react';
import { isNative, sameOriginTarget, type Target } from './platform';
import { Home } from './screens/Home';
import { Remote } from './screens/Remote';

export function App() {
  // 브라우저로 PC 주소를 열었으면 그 PC에 바로 연결한다. 앱은 PC 목록부터 보여 준다
  const initial = useMemo(() => (isNative ? null : sameOriginTarget()), []);
  const [target, setTarget] = useState<Target | null>(initial);

  if (target) {
    return <Remote key={`${target.host}:${target.port}`} target={target} standalone={!isNative} onExit={() => setTarget(null)} />;
  }
  return <Home onConnect={setTarget} />;
}
