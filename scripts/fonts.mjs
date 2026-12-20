// IBM Plex Sans KR(400·600)을 오프라인으로 쓰도록 준비한다. woff2만 쓴다(구형 woff 제외).
//   apps/client/src/fonts.generated.css  : Vite가 글꼴 파일을 묶는다
//   apps/agent/static/fonts/              : PC 앱 창(file://)이 읽는다
// 글꼴은 한글 범위별로 나뉘어 있어 화면에 쓰인 글자의 조각만 읽힌다.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'apps/client/package.json'));
const pkgDir = path.dirname(require.resolve('@fontsource/ibm-plex-sans-kr/package.json'));
const WEIGHTS = [400, 600];

const faces = [];
for (const w of WEIGHTS) {
  const css = fs.readFileSync(path.join(pkgDir, `${w}.css`), 'utf8');
  for (const block of css.match(/@font-face\s*{[^}]+}/g) ?? []) {
    const file = /url\(\.\/files\/([^)]+\.woff2)\)/.exec(block)?.[1];
    const range = /unicode-range:\s*([^;]+);/.exec(block)?.[1];
    if (file && range) faces.push({ w, file, range });
  }
}
if (!faces.length) throw new Error('IBM Plex Sans KR 글꼴 정의를 찾지 못했습니다');

const face = (url, f) =>
  `@font-face{font-family:'IBM Plex Sans KR';font-style:normal;font-display:swap;font-weight:${f.w};src:url(${url}) format('woff2');unicode-range:${f.range}}`;
const header = '/* scripts/fonts.mjs가 만든 파일입니다. 직접 고치지 마세요. */\n';

// 폰 클라이언트
const clientSrc = path.join(root, 'apps/client/src');
const rel = path.relative(clientSrc, path.join(pkgDir, 'files')).split(path.sep).join('/');
fs.writeFileSync(path.join(clientSrc, 'fonts.generated.css'), header + faces.map((f) => face(`${rel}/${f.file}`, f)).join('\n') + '\n');

// PC 앱
const out = path.join(root, 'apps/agent/static/fonts');
fs.mkdirSync(out, { recursive: true });
for (const f of faces) fs.copyFileSync(path.join(pkgDir, 'files', f.file), path.join(out, f.file));
fs.writeFileSync(path.join(out, 'fonts.css'), header + faces.map((f) => face(`./${f.file}`, f)).join('\n') + '\n');
fs.copyFileSync(path.join(pkgDir, 'LICENSE'), path.join(out, 'LICENSE-IBM-Plex.txt'));

console.log(`fonts: IBM Plex Sans KR ${WEIGHTS.join('/')}, ${faces.length}개 조각`);
