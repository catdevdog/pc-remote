// 에이전트 번들: 메인(Node), 프리로드(Node, 샌드박스), 렌더러(브라우저)
import * as esbuild from 'esbuild';

// 글꼴(static/fonts)
await import('../../scripts/fonts.mjs');

const common = { bundle: true, sourcemap: true, logLevel: 'info', target: 'chrome140' };

await Promise.all([
  esbuild.build({
    ...common,
    entryPoints: ['src/main.ts'],
    outfile: 'dist/main.js',
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    // koffi는 네이티브 모듈, bufferutil/utf-8-validate는 ws의 선택 의존성
    external: ['electron', 'koffi', 'bufferutil', 'utf-8-validate'],
  }),
  esbuild.build({
    ...common,
    entryPoints: ['src/preload-capture.ts', 'src/preload-control.ts', 'src/preload-pair.ts'],
    outdir: 'dist',
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
  }),
  esbuild.build({
    ...common,
    entryPoints: ['src/capture.ts', 'src/control.ts', 'src/pair.ts'],
    outdir: 'dist',
    platform: 'browser',
    format: 'iife',
  }),
]);
