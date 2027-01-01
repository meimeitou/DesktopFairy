const { windowsEnvironment } = require('./windowsEnvironment.cjs');
const { absoluteWindowsPath, checkDownloadNames, expandWindowsHome, windowsAgentSocket } = require('./windowsPaths.cjs');

const env = {
  ProgramFiles: 'D:\\Program Files', SystemRoot: 'C:\\Windows',
  Path: 'C:\\Windows\\System32;.;"D:\\工具 路径"', USERPROFILE: 'D:\\用户\\小明',
  PSModulePath: 'D:\\Modules', TEMP: 'C:\\Temp', Node_Options: '--inspect', API_KEY: 'secret',
};

it('filters the environment passed to Windows OCR and signature verification', () => {
  const clean = windowsEnvironment(env);
  expect(clean).toMatchObject({ PATH: env.Path, USERPROFILE: env.USERPROFILE, SYSTEMROOT: env.SystemRoot, PSMODULEPATH: env.PSModulePath });
  expect(clean).not.toHaveProperty('NODE_OPTIONS');
  expect(JSON.stringify(clean)).not.toContain('secret');
});

it('handles native SSH private key paths and respects the selected agent socket', () => {
  for (const key of ['~/.ssh/id_ed25519', '~\\.ssh\\id_ed25519', '%userprofile%\\.ssh\\id_ed25519']) {
    expect(expandWindowsHome(key, env.USERPROFILE)).toBe('D:\\用户\\小明\\.ssh\\id_ed25519');
  }
  expect(expandWindowsHome('C:\\key dir\\id', env.USERPROFILE)).toBe('C:\\key dir\\id');
  expect(windowsAgentSocket({})).toBe('\\\\.\\pipe\\openssh-ssh-agent');
  expect(windowsAgentSocket({ SSH_AUTH_SOCK: 'pageant' })).toBe('pageant');
});

it('accepts drive and share paths but not device paths, streams or drive-relative inputs', () => {
  for (const file of ['C:/', 'E:\\用户\\文档 1', '\\\\server\\share\\file']) expect(absoluteWindowsPath(file), file).toBe(true);
  for (const file of ['D:relative', '/etc/hosts', '\\root', '\\\\?\\C:\\secret', '\\\\.\\pipe\\test', 'C:/a/../b', 'C:/a:b'])
    expect(absoluteWindowsPath(file), file).toBe(false);
});

it('resolves home and Explorer paths, keeping Windows drive roots and UNC shares intact', () => {
  const { windowsResourcePath } = require('./windowsPaths.cjs');
  const project = value => windowsResourcePath(value, env.USERPROFILE);
  expect(project('"D:\\项目 1\\资料 #100%\\"')).toBe('D:/项目 1/资料 #100%');
  expect(project('%userprofile%\\开发\\..\\笔记')).toBe('D:/用户/小明/笔记');
  expect(project('~')).toBe('D:/用户/小明');
  expect(project('C:/..')).toBe('C:/');
  expect(project('\\\\nas\\项目\\..\\..')).toBe('//nas/项目/');
  expect(project('//nas/项目')).toBe('//nas/项目/');
  for (const value of ['C:', '\\local', '/etc', 'C:foo', '//server', '//./pipe/hello', '//?/C:/work', 'C:/NUL.txt', 'C:/x:y', 'C:/a\x00b', '../project']) {
    expect(() => project(value), value).toThrow();
  }
});

it('preflights Windows download names including nested entries and duplicate case variants', () => {
  expect(() => checkDownloadNames(['报告 .txt', '100%.md', 'conifer', '.gitignore'])).not.toThrow();
  for (const item of ['..', '..\\escape', '/foo', 'C:foo', 'data:secret', 'a.', 'b ', 'nul.txt', 'CON .txt', 'lpt²', 'COM9.log', 'a|b'])
    expect(() => checkDownloadNames([item]), item).toThrow();
  expect(() => checkDownloadNames(['File.md', 'file.MD'])).toThrow('冲突');
});
