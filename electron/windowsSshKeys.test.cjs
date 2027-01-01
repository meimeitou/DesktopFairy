const { generateKeyPairSync } = require('node:crypto');
const { utils } = require('ssh2');
const { unlockWindowsKeys } = require('./windowsSshKeys.cjs');

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
const encrypt = passphrase => rsa.export({ type: 'pkcs1', format: 'pem', cipher: 'aes-256-cbc', passphrase });
const gateway = encrypt('gate phrase');
const server = encrypt('目标口令');
const route = () => ({
  target: { host: 'app', username: 'deploy', port: 22, privateKey: server },
  jump: { host: 'gateway', username: 'alice', port: 2200, privateKey: gateway },
});

it('asks only for local encrypted keys, keeping key contents and phrases out of prompts', () => {
  const request = route();
  const { keyPrompt } = unlockWindowsKeys(request);
  expect(keyPrompt.keys).toEqual([
    { role: 'jump', address: 'alice@gateway:2200' },
    { role: 'target', address: 'deploy@app:22' },
  ]);
  expect(JSON.stringify(keyPrompt)).not.toMatch(/PRIVATE KEY|gate phrase|目标口令/);
  const answer = { id: keyPrompt.id, target: '目标口令', jump: 'gate phrase' };
  expect(unlockWindowsKeys(request, answer)).toBeUndefined();
  for (const config of Object.values(request)) {
    expect(config.authHandler[1].key.isPrivateKey()).toBe(true);
    expect(config.password).toBeUndefined();
    expect(config.passphrase).toBeUndefined();
    expect(config.privateKey).toBeUndefined();
  }
  expect(unlockWindowsKeys(route()).keyPrompt.keys).toHaveLength(2);
});

it('rejects an empty or incorrect phrase with the correct role and no secret in the error', () => {
  const { id } = unlockWindowsKeys(route()).keyPrompt;
  expect(unlockWindowsKeys(route(), { id, jump: '' }).error).toContain('跳板机');
  const result = unlockWindowsKeys(route(), { id, jump: 'gate phrase', target: 'incorrect-fixture' });
  expect(result.error).toContain('目标主机');
  expect(JSON.stringify(result)).not.toMatch(/incorrect-fixture|gate phrase|PRIVATE KEY/);
});

it('invalidates the answer if the destination, jump or key changes while the form is open', () => {
  const { id } = unlockWindowsKeys(route()).keyPrompt;
  for (const update of [
    r => { r.target.host = 'changed'; },
    r => { r.jump.port = 2201; },
    r => { r.jump.privateKey = server; },
    r => { delete r.target.privateKey; },
  ]) {
    const request = route();
    update(request);
    expect(unlockWindowsKeys(request, { id }).error).toContain('已变化');
  }
});

it('keeps OpenSSH Ed25519 keys separate from login passwords and preserves agent fallback', () => {
  const fixture = utils.generateKeyPairSync('ed25519', { cipher: 'aes256-ctr', passphrase: 'test-key-phrase' });
  const target = { host: 'app', username: 'user', port: 22, privateKey: fixture.private,
    password: 'login-password', agent: 'fixture', tryKeyboard: true };
  const { id } = unlockWindowsKeys({ target }).keyPrompt;
  expect(unlockWindowsKeys({ target }, { id, target: 'test-key-phrase' })).toBeUndefined();
  expect(target.authHandler).toEqual(['none', 'password', expect.objectContaining({ type: 'publickey' }), 'agent', 'keyboard-interactive']);
  expect(target.password).toBe('login-password');
  expect(target.authHandler[2].key.getPublicSSH().equals(utils.parseKey(fixture.public).getPublicSSH())).toBe(true);
});

it('leaves plain keys and agent logins alone, and rejects malformed or public-only files', () => {
  const plain = rsa.export({ type: 'pkcs1', format: 'pem' });
  const request = { target: { privateKey: plain }, jump: { agent: 'fixture' } };
  expect(unlockWindowsKeys(request)).toBeUndefined();
  expect(request.target.privateKey).toBe(plain);
  for (const privateKey of ['invalid', utils.generateKeyPairSync('ed25519').public]) {
    const issue = unlockWindowsKeys({ target: { privateKey } });
    expect(issue.error).toMatch(/私钥格式/);
    expect(issue.keyPrompt).toBeUndefined();
  }
});
