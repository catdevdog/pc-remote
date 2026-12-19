// electron-builder afterPack: 실행 파일 아이콘과 버전 정보를 바꾼다.
// Linux에서 빌드할 때 Wine(rcedit) 없이 처리하려고 resedit(순수 JS)를 쓴다.
const fs = require('node:fs');
const path = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const ResEdit = await import('resedit');
  const info = context.packager.appInfo;
  const exePath = path.join(context.appOutDir, `${info.productFilename}.exe`);
  const icoPath = path.join(context.packager.projectDir, 'resources', 'icon.ico');

  const exe = ResEdit.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = ResEdit.NtExecutableResource.from(exe);

  const iconFile = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const target = groups[0];
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    target ? target.id : 1,
    target ? target.lang : 1033,
    iconFile.icons.map((i) => i.data),
  );

  const [major, minor, patch] = info.version.split('.').map((n) => Number(n) || 0);
  const versions = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  const vi = versions[0] ?? ResEdit.Resource.VersionInfo.createEmpty();
  const lang = vi.getAllLanguagesForStringValues()[0] ?? { lang: 1033, codepage: 1200 };
  vi.setFileVersion(major, minor, patch, 0, lang.lang);
  vi.setProductVersion(major, minor, patch, 0, lang.lang);
  vi.setStringValues(lang, {
    ProductName: info.productName,
    FileDescription: info.productName,
    CompanyName: info.companyName || 'catdevdog',
    InternalName: info.productFilename,
    OriginalFilename: `${info.productFilename}.exe`,
    LegalCopyright: info.copyright || `Copyright (C) ${new Date().getFullYear()} catdevdog`,
    FileVersion: info.version,
    ProductVersion: info.version,
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log(`  • afterPack: 아이콘·버전 정보 적용 ${path.basename(exePath)}`);
};
