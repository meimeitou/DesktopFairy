// Windows builds only. Backport the upstream per-user path copy in
// electron-builder's templates/nsis/multiUser.nsh until the pinned version
// includes it. System.dll can crash on a clean install with 26.8.1.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function prepareTemplate(source) {
  const file = path.join(source, 'multiUser.nsh');
  const original = fs.readFileSync(file, 'utf8');
  if (original.includes('lstrcpynW') && !original.includes('*$2(&w${NSIS_MAX_STRLEN}')) return source;
  const start = original.indexOf('      System::Store S');
  const end = original.indexOf('      System::Store L', start);
  const block = original.slice(start, end);
  const lookup = block.split(/\r?\n/).find(line => line.includes('SHELL32::SHGetKnownFolderPath'));
  if (start < 0 || end < 0 || !lookup || !block.includes('*$2(&w${NSIS_MAX_STRLEN}')) {
    throw new Error('Unexpected NSIS per-user template. Review the Windows installer backport.');
  }
  const replacement = [
    '      Push $1',
    '      Push $2',
    '      StrCpy $2 0',
    lookup,
    '      ${If} $1 == 0',
    "        System::Call 'kernel32::lstrcpynW(w .r0, p r2, i ${NSIS_MAX_STRLEN})p'",
    '      ${EndIf}',
    '      ${If} $2 != 0',
    "        System::Call 'ole32::CoTaskMemFree(p r2)'",
    '      ${EndIf}',
    '      Pop $2',
    '      Pop $1',
  ].join('\n');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-fairy-nsis-'));
  process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(source, dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'multiUser.nsh'),
    original.slice(0, start) + replacement + original.slice(end + '      System::Store L'.length));
  return dir;
}

if (require.main === module) {
  // Use a private copy in this CLI process. Keep node_modules, the macOS
  // builder, and electron-builder's default uninstaller signing path intact.
  const nsis = require('app-builder-lib/out/targets/nsis/nsisUtil');
  nsis.nsisTemplatesDir = prepareTemplate(nsis.nsisTemplatesDir);
  require('electron-builder/cli.js');
}

module.exports = { prepareTemplate };
