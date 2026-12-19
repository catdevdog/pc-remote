// electron-builder 실행기. Linux/macOS에서 빌드할 때는 언인스톨러를 Wine으로 실행하는 대신
// 설치 파일 안에서 바로 꺼내는 방식(UninstallerReader)을 쓰게 한다. Windows에서는 그대로 실행한다.
//   node run-builder.cjs <projectDir>
const path = require('node:path');
const projectDir = path.resolve(process.argv[2] || '.');
const root = path.resolve(__dirname, '../../..');
const req = (m) => require(require.resolve(m, { paths: [root] }));

if (process.platform !== 'win32') {
  const macosVersion = req('app-builder-lib/out/util/macosVersion');
  macosVersion.isMacOsCatalina = () => true;
}

req('electron-builder')
  .build({
    projectDir,
    config: path.join(projectDir, 'electron-builder.json'),
    win: ['nsis:x64'],
    publish: 'never',
  })
  .then((files) => {
    console.log('결과물:\n' + files.map((f) => '  ' + f).join('\n'));
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
