const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

function preload() {
  const ipcRenderer = new EventEmitter();
  let api;
  const contextBridge = { exposeInMainWorld: (_, value) => { api = value; } };
  runInNewContext(readFileSync(require.resolve('./preload.cjs'), 'utf8'), {
    require: () => ({ ipcRenderer, contextBridge }),
  });
  return { api, ipcRenderer };
}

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
