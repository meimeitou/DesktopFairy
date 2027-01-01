const fs = require('node:fs/promises');
const { publishNewDownload } = require('./windowsDownload.cjs');
const { suggestedDownloadName, checkDownloadNames } = require('./windowsPaths.cjs');

afterEach(() => vi.restoreAllMocks());

it.each([
  ['文档 #1 100%.txt', '文档 #1 100%.txt'],
  ['日志 07:30.txt', '日志 07_30.txt'],
  ['CON.txt', '_CON.txt'],
  ['lpt² .log', '_lpt² .log'],
  ['notes. ', 'notes_'],
  ['..\\report?.json', '.._report_.json'],
  ['file:stream', 'file_stream'],
  ['x'.repeat(256), 'download'],
])('suggests a valid Windows basename for %s', (remote, expected) => {
  const name = suggestedDownloadName(remote);
  expect(name).toBe(expected);
  expect(() => checkDownloadNames([name])).not.toThrow();
  if (name !== remote) expect(() => checkDownloadNames([remote])).toThrow();
});

const part = 'C:\\目录 1\\.desktopfairy-tmp.part';
const target = 'C:\\目录 1\\报告 [1] $test & 100%.md';

it('uses a hard link on supported disks and removes only the temporary name', async () => {
  const link = vi.spyOn(fs, 'link').mockResolvedValue();
  const unlink = vi.spyOn(fs, 'unlink').mockResolvedValue();
  const run = vi.fn();
  await publishNewDownload(part, target, run);
  expect(link).toHaveBeenCalledWith(part, target);
  expect(unlink).toHaveBeenCalledWith(part);
  expect(run).not.toHaveBeenCalled();
});

it('moves a staged download without embedding either path in a command', async () => {
  vi.spyOn(fs, 'link').mockRejectedValue({code:'ENOTSUP'});
  const run = vi.fn().mockResolvedValue({});
  await publishNewDownload(part, target, run);
  const [exe, args, options] = run.mock.calls[0];
  expect(exe).toMatch(/\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i);
  expect(args.join(' ')).not.toContain(target);
  expect(args.join(' ')).not.toContain(part);
  expect(options.env).toMatchObject({ DF_PART:part, DF_TARGET:target });
  expect(options.windowsHide).toBe(true);
});

it('does not retry a name conflict or permissions error as a move', async () => {
  vi.spyOn(fs, 'link').mockRejectedValueOnce({code:'EEXIST'}).mockRejectedValueOnce({code:'EACCES'});
  const run = vi.fn();
  await expect(publishNewDownload(part, target, run)).rejects.toThrow('目标文件已变化');
  await expect(publishNewDownload(part, target, run)).rejects.toMatchObject({code:'EACCES'});
  expect(run).not.toHaveBeenCalled();
});

it('rejects a cross-directory move and reports a concurrent target without deleting it', async () => {
  const link = vi.spyOn(fs, 'link').mockRejectedValue({code:'EPERM'});
  const unlink = vi.spyOn(fs, 'unlink').mockResolvedValue();
  const run = vi.fn().mockRejectedValue({code:2});
  await expect(publishNewDownload(part, 'C:\\other\\file', run)).rejects.toThrow('目录不一致');
  expect(link).not.toHaveBeenCalled();
  await expect(publishNewDownload(part, target, run)).rejects.toThrow('目标文件已变化');
  expect(unlink).not.toHaveBeenCalled();
});
