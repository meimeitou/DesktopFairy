const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

function preload(platform = process.platform) {
  const ipcRenderer = new EventEmitter();
  let api;
  const contextBridge = { exposeInMainWorld: (_, value) => { api = value; } };
  runInNewContext(readFileSync(require.resolve('./preload.cjs'), 'utf8'), {
    process: { platform },
    require: () => ({ ipcRenderer, contextBridge }),
  });
  return { api, ipcRenderer };
}

it('exposes the Windows flag without leaking process to the renderer', () => {
  expect(preload('win32').api.isWindows).toBe(true);
  expect(preload('darwin').api.isWindows).toBe(false);
});

it('only allows Windows to reveal a completed SFTP job', () => {
  const { api, ipcRenderer } = preload('win32');
  ipcRenderer.invoke = vi.fn();
  api.invoke('sftp:reveal', {id:'download'});
  expect(ipcRenderer.invoke).toHaveBeenCalledWith('sftp:reveal', {id:'download'});
  expect(() => preload('darwin').api.invoke('sftp:reveal')).toThrow('not allowed');
});

it('allows the manual Windows update check only on Windows', async () => {
  const { api, ipcRenderer } = preload('win32');
  ipcRenderer.invoke = vi.fn();
  await api.invoke('update:check');
  expect(ipcRenderer.invoke).toHaveBeenCalledWith('update:check');
  expect(() => preload('darwin').api.invoke('update:check')).toThrow('not allowed');
});

it('blocks local PTY calls only on Windows and keeps SSH and local files available', () => {
  const win = preload('win32');
  const mac = preload('darwin');
  win.ipcRenderer.invoke = vi.fn();
  mac.ipcRenderer.invoke = vi.fn();
  for (const channel of ['pty:create', 'pty:input', 'pty:resize', 'pty:kill', 'pty:busy']) {
    expect(() => win.api.invoke(channel)).toThrow('not allowed');
    mac.api.invoke(channel);
    expect(mac.ipcRenderer.invoke).toHaveBeenCalledWith(channel);
  }
  expect(win.ipcRenderer.invoke).not.toHaveBeenCalled();
  win.api.invoke('ssh:create');
  win.api.invoke('terminal:local-files:list');
  expect(win.ipcRenderer.invoke).toHaveBeenCalledTimes(2);
});

it.each([
  ['onPtyOutput', 'pty:output', 'tabId'],
  ['onPtyExit', 'pty:exit', 'tabId'],
  ['onSshOutput', 'ssh:output', 'tabId'],
  ['onSshExit', 'ssh:exit', 'tabId'],
  ['onTerminalCommandChanged', 'terminal:command:changed', 'sessionId'],
  ['onSftpProgress', 'sftp:progress', 'sessionId'],
  ['onSftpRevoked', 'sftp:revoked', 'sessionId'],
  ['onSshForwardChanged', 'ssh:forward:changed', 'sessionId'],
])('%s routes to the target and releases the shared listener', (method, channel, field) => {
  const { api, ipcRenderer } = preload();
  const receive = vi.fn();
  const others = vi.fn();
  const cleanup = Array.from({length: 32}, (_, i) => api[method](others, String(i)));
  const off = api[method](receive, 'target');
  const second = api[method](receive, 'target');
  const payload = { [field]: 'target', data: 'test' };
  expect(ipcRenderer.listenerCount(channel)).toBe(1);
  ipcRenderer.emit(channel, {}, payload);
  expect(others).not.toHaveBeenCalled();
  expect(receive).toHaveBeenCalledTimes(2);
  expect(receive).toHaveBeenCalledWith(payload);
  off();
  off();
  cleanup.forEach(stop => stop());
  ipcRenderer.emit(channel, {}, payload);
  expect(receive).toHaveBeenCalledTimes(3);
  second();
  expect(ipcRenderer.listenerCount(channel)).toBe(0);
});
