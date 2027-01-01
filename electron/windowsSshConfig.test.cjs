const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { parseWindowsSshConfig, pickWindowsSshConfigs } = require('./windowsSshConfig.cjs');

const home = 'C:\\Users\\测试 用户';
const parse = text => parseWindowsSshConfig(text, 'config', home);

it('resolves later jump aliases, first-defined values, quoted Windows paths and comments', () => {
  const result = parse([
    'Host target',
    '  HostName = dev.example.net # comments',
    '  User=deploy',
    '  Port 2222',
    '  IdentityFile "%USERPROFILE%\\.ssh\\项目 #1.key" # comment',
    '  ProxyJump BASTION',
    'Host bastion jump',
    '  HostName 127.0.0.1',
    '  User alice',
    '  IdentityFile "~/.ssh/堡垒机 key"',
    'Host *',
    '  User default',
    '  Port 2200',
  ].join('\r\n'));
  expect(result.warnings).toEqual([]);
  expect(result.hosts.map(host => host.name)).toEqual(['target', 'bastion', 'jump']);
  expect(result.hosts[0]).toMatchObject({
    host: 'dev.example.net', user: 'deploy', port: 2222, authMethod: 'privateKey',
    privateKeyPath: home + '\\.ssh\\项目 #1.key', proxyJump: 'alice@127.0.0.1:2200',
    proxyJumpAuthMethod: 'privateKey', proxyJumpPrivateKeyPath: home + '\\.ssh\\堡垒机 key',
  });
});

it('keeps UNC keys, native drive paths and jump overrides while excluding wildcard hosts', () => {
  const result = parse([
    'Host qa prod', 'User test', 'IdentityFile "\\\\server\\share\\my key"',
    'Host p* !prod', 'Port 33',
    'Host prod', 'ProxyJump other@jump:2202',
    'Host jump', 'User saved', 'HostName via.example.net', 'IdentityFile D:/keys/id',
    'Host *', 'Port 44',
  ].join('\n'));
  expect(result.hosts.map(host => host.name)).toEqual(['qa', 'prod', 'jump']);
  expect(result.hosts[1]).toMatchObject({
    privateKeyPath: '\\\\server\\share\\my key', proxyJump: 'other@via.example.net:2202',
    proxyJumpPrivateKeyPath: 'D:\\keys\\id', port: 44,
  });
});

it('never silently connects directly when a route or identity cannot be represented', () => {
  const result = parse([
    'User demo', 'Host good', 'HostName direct.example', 'ProxyJump none',
    'Host bad', 'ProxyJump first,second',
    'Host nested', 'ProxyJump bad',
    'Host proxy', 'ProxyCommand custom --do-not-execute',
    'Host malformed', 'Port 65536',
    'Host key', 'IdentityFile C:\\Windows\\NUL',
    'Host paths', 'IdentityFile D:\\a', 'IdentityFile D:\\b',
  ].join('\n'));
  expect(result.hosts.map(host => host.name)).toEqual(['good']);
  expect(result.warnings).toHaveLength(6);
  expect(JSON.stringify(result)).not.toContain('do-not-execute');
  expect(() => parse('Host x\n Match exec "command"')).toThrow('Match');
  expect(() => parse('Include ~/.ssh/config.d/*')).toThrow('Include');
  expect(() => parse('Host bad\nIdentityFile "unfinished')).toThrow('引号');
});

it('imports only selected text files and isolates encoding failures and inactive directives', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-import-'));
  try {
    const filePaths = ['config', '第二份', 'invalid', 'large', 'dynamic'].map(f => path.join(dir, f));
    await fs.writeFile(filePaths[0], '\ufeffHost one\r\nUser test\r\nLocalCommand hidden');
    await fs.writeFile(filePaths[1], '\ufeffHost two\r\nUser 用户', 'utf16le');
    await fs.writeFile(filePaths[2], Buffer.from([0x80, 0xff]));
    await fs.writeFile(filePaths[3], Buffer.alloc(512 * 1024 + 1));
    await fs.writeFile(filePaths[4], 'Include another');
    const dialog = { showOpenDialog: async options => {
      expect(options.defaultPath).toBe(home + '\\.ssh\\config');
      return { filePaths };
    } };
    const result = await pickWindowsSshConfigs(dialog, home);
    expect(result.hosts.map(h => h.user)).toEqual(['test', '用户']);
    expect(result.warnings).toHaveLength(3);
    expect(JSON.stringify(result)).not.toContain('hidden');
    expect(await pickWindowsSshConfigs({ showOpenDialog: async () => ({ canceled: true }) }, home)).toBeNull();
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
