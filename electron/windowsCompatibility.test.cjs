const picomatch = require('picomatch');
const { build, dependencies } = require('../package.json');
const lock = require('../package-lock.json').packages;
const { modelDialogOptions } = require('./live2dService.cjs');
const { localBashPath } = require('./ai/piLocalTools.cjs');

function included(platform, file) {
  return ![...build.files, ...build[platform].files].some(pattern =>
    pattern.startsWith('!') && picomatch(pattern.slice(1))('node_modules/' + file));
}

it('uses a bounded Windows installer path copy without editing installed builder templates', () => {
  const { readFileSync } = require('node:fs');
  const { join } = require('node:path');
  const { nsisTemplatesDir } = require('app-builder-lib/out/targets/nsis/nsisUtil');
  const { prepareTemplate } = require('../build/windows-nsis.cjs');
  const read = directory => readFileSync(join(directory, 'multiUser.nsh'), 'utf8');
  const original = read(nsisTemplatesDir);
  const patched = prepareTemplate(nsisTemplatesDir);
  try {
    expect(read(patched)).toContain('lstrcpynW');
    expect(read(patched)).not.toContain('*$2(&w${NSIS_MAX_STRLEN}');
    expect(read(patched)).toContain('CoTaskMemFree');
    expect(prepareTemplate(patched)).toBe(patched);
    expect(read(nsisTemplatesDir)).toBe(original);
  } finally {
    if (patched !== nsisTemplatesDir) require('node:fs').rmSync(patched, { recursive: true, force: true });
  }
});

it('keeps macOS OCR installed on Mac CI without requiring it on Windows', () => {
  const ocr = '@cherrystudio/mac-system-ocr';
  expect(lock[''].dependencies).toEqual(dependencies);
  if (process.platform === 'darwin') {
    expect(dependencies[ocr]).toBeTruthy();
    expect(lock['node_modules/' + ocr].os).toEqual(['darwin']);
    expect(require.resolve(ocr)).toBeTruthy();
  }
  if (process.platform === 'win32') {
    expect(dependencies[ocr]).toBeUndefined();
    expect(lock['node_modules/' + ocr]).toBeUndefined();
  }
  expect(included('mac', ocr + '/build/Release/mac_system_ocr.node')).toBe(true);
  expect(included('win', ocr + '/build/Release/mac_system_ocr.node')).toBe(false);
});

it('prevents electron-builder from adding an implicit **/* to either platform', () => {
  // An exclude-only platform matcher adds the entire source tree, even
  // when build.files already contains a positive list of renderer files.
  for (const platform of ['mac', 'win']) {
    expect(build[platform].files.filter(pattern => !pattern.startsWith('!'))).toEqual(['package.json']);
  }
  expect(included('win', 'node-pty/lib/index.js')).toBe(false);
  expect(included('mac', 'node-pty/lib/index.js')).toBe(true);
  if (process.platform === 'win32') {
    expect(dependencies['node-pty']).toBeUndefined();
    expect(lock['node_modules/node-pty']).toBeUndefined();
  }
});

it('separates the Mac arm64 native modules and Windows x64 prebuilds', () => {
  const macOnly = [
    'better-sqlite3/prebuilds/darwin-arm64.node',
    'node-pty/build/Release/pty.node',
    'node-pty/prebuilds/darwin-arm64/spawn-helper',
    'selection-hook/build/Release/selection-hook.node',
  ];
  const winOnly = [
    'better-sqlite3/prebuilds/win32-x64.node',
    'selection-hook/prebuilds/win32-x64/selection-hook.node',
  ];
  for (const file of [...macOnly, ...winOnly, 'node-pty/prebuilds/win32-x64/conpty.node']) {
    expect(included('mac', file), file).toBe(macOnly.includes(file));
    expect(included('win', file), file).toBe(winOnly.includes(file));
  }
  expect(build.mac.target).toBe('dmg');
  expect(build.win.target).toEqual([{ target: 'nsis', arch: ['x64'] }]);
});

it('offers separate Windows file and directory dialogs, keeping the combined Mac picker', () => {
  expect(modelDialogOptions('win32').properties).toEqual(['openFile']);
  expect(modelDialogOptions('win32', 'directory').properties).toEqual(['openDirectory']);
  expect(modelDialogOptions('darwin').properties).toEqual(['openFile', 'openDirectory']);
});

it('lets Pi find Git Bash and keeps chat available when it is missing', () => {
  const shell = 'C:/Program Files/Git/bin/bash.exe';
  expect(localBashPath({ getShellConfig: () => ({ shell }) }, 'win32')).toBe(shell);
  expect(localBashPath({ getShellConfig() { throw new Error('No bash'); } }, 'win32')).toBeNull();
  expect(localBashPath({}, 'darwin')).toBe(process.env.SHELL || '/bin/zsh');
});
