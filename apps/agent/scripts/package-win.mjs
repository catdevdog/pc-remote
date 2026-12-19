// Windows 설치 파일(PC-Remote-Setup-x.y.z.exe) 만들기. Linux·Windows 어디서나 실행된다.
//   node scripts/package-win.mjs
// 결과: apps/agent/release/
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const agentDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(agentDir, '../..');
const stage = path.join(agentDir, '.stage');
const pkg = JSON.parse(fs.readFileSync(path.join(agentDir, 'package.json'), 'utf8'));
const electronVersion = JSON.parse(fs.readFileSync(path.join(root, 'node_modules/electron/package.json'), 'utf8')).version;
const bin = (name) => path.join(root, 'node_modules/.bin', process.platform === 'win32' ? `${name}.cmd` : name);
const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'inherit', env: process.env });
const copy = (from, to) => fs.cpSync(from, to, { recursive: true, filter: (src) => !src.endsWith('.map') });

console.log('[1/4] 빌드');
run('npm run build -w @pcremote/client', root);
run('node build.mjs', agentDir);

console.log('[2/4] 패키지 준비');
fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
copy(path.join(agentDir, 'dist'), path.join(stage, 'dist'));
copy(path.join(agentDir, 'static'), path.join(stage, 'static'));
copy(path.join(agentDir, 'resources'), path.join(stage, 'resources'));
copy(path.join(root, 'apps/client/dist'), path.join(stage, 'client'));
const apk = path.join(root, 'apps/mobile/release/pc-remote.apk');
const extraResources = [
  { from: 'resources', to: '.', filter: ['*.png', '*.ico'] },
  { from: 'client', to: 'client' },
];
if (fs.existsSync(apk)) {
  fs.mkdirSync(path.join(stage, 'apk'));
  fs.copyFileSync(apk, path.join(stage, 'apk/pc-remote.apk'));
  extraResources.push({ from: 'apk/pc-remote.apk', to: 'pc-remote.apk' });
  console.log('  안드로이드 APK 포함');
} else {
  console.log('  안드로이드 APK 없음(apps/mobile/release/pc-remote.apk) — 설치 파일에서 제외');
}
fs.writeFileSync(
  path.join(stage, 'package.json'),
  JSON.stringify(
    {
      name: 'pc-remote',
      productName: 'PC Remote',
      version: pkg.version,
      description: '폰에서 PC를 원격 제어',
      author: 'catdevdog',
      homepage: 'https://github.com/catdevdog/pc-remote',
      license: 'MIT',
      main: 'dist/main.js',
      dependencies: { koffi: pkg.dependencies.koffi },
    },
    null,
    2,
  ),
);
fs.copyFileSync(path.join(agentDir, 'scripts/after-pack.cjs'), path.join(stage, 'after-pack.cjs'));

console.log('[3/4] Windows용 네이티브 모듈 설치(koffi win32-x64)');
run('npm install --omit=dev --no-package-lock --no-audit --no-fund --os=win32 --cpu=x64', stage);

console.log('[4/4] 설치 파일 생성');
const config = {
  appId: 'io.github.catdevdog.pcremote',
  productName: 'PC Remote',
  copyright: `Copyright (C) ${new Date().getFullYear()} catdevdog`,
  electronVersion,
  directories: { output: path.join(agentDir, 'release'), buildResources: 'resources' },
  files: ['dist/**', 'static/**', 'package.json', 'node_modules/**', '!**/*.map'],
  asar: true,
  asarUnpack: ['node_modules/koffi/**', 'node_modules/@koromix/**'],
  extraResources,
  afterPack: path.join(stage, 'after-pack.cjs'),
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'resources/icon.ico',
    executableName: 'PC Remote',
    signAndEditExecutable: false,
  },
  publish: null,
  nsis: {
    // 설치 식별자 고정: appId를 바꿔도 이전 버전 위에 그대로 업그레이드된다
    guid: '415510a1-5b6c-5a1a-ad10-98af2b40ec2a',
    oneClick: true,
    perMachine: false,
    runAfterFinish: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'PC Remote',
    installerIcon: 'resources/icon.ico',
    uninstallerIcon: 'resources/icon.ico',
    uninstallDisplayName: 'PC Remote',
    artifactName: 'PC-Remote-Setup-${version}.${ext}',
    deleteAppDataOnUninstall: false,
  },
};
fs.writeFileSync(path.join(stage, 'electron-builder.json'), JSON.stringify(config, null, 2));
run(`node "${path.join(agentDir, 'scripts/run-builder.cjs')}" "${stage}"`, stage);
console.log(`완료: ${path.join(agentDir, 'release')}`);
