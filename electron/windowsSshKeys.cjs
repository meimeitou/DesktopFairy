const { createHmac, randomBytes } = require('node:crypto');
const { utils } = require('ssh2');

const scope = randomBytes(32);

// Only return public endpoint labels and an opaque ID to the renderer. A reply
// belongs to the exact route and key files that prompted it, even after edits.
function unlockWindowsKeys({ target, jump }, answer) {
  const binding = createHmac('sha256', scope);
  const needed = [];
  for (const [role, config] of [['jump', jump], ['target', target]]) {
    if (!config) continue;
    const { username, host, port, privateKey } = config;
    binding.update(JSON.stringify([role, username, host, port, privateKey?.length]));
    if (!privateKey) continue;
    binding.update(privateKey);
    const parsed = parse(privateKey);
    if (parsed instanceof Error && /no passphrase given/i.test(parsed.message)) {
      needed.push({ role, address: username + '@' + host + ':' + port });
    } else if (!parsed?.isPrivateKey?.()) {
      return { error: label(role) + '私钥格式无效或暂不支持，请检查文件或使用 SSH Agent' };
    }
  }

  const id = binding.digest('hex');
  if (answer && answer.id !== id) return { error: '主机或私钥已变化，请重新连接' };
  if (!needed.length) return;
  if (!answer) {
    return {
      error: '需要输入私钥口令，请在终端中连接，或使用 SSH Agent',
      keyPrompt: { id, keys: needed },
    };
  }
  for (const { role } of needed) {
    const phrase = answer[role];
    const config = role === 'jump' ? jump : target;
    const key = typeof phrase === 'string' && phrase && parse(config.privateKey, phrase);
    if (!key?.isPrivateKey?.()) return { error: label(role) + '私钥解锁失败，请检查私钥口令和文件' };
    // ssh2's publickey auth step accepts an already parsed key, including
    // Ed25519. Keep its normal auth order and never send the local phrase.
    delete config.privateKey;
    config.authHandler = ['none'];
    if (config.password) config.authHandler.push('password');
    config.authHandler.push({ type: 'publickey', username: config.username, key });
    if (config.agent) config.authHandler.push('agent');
    if (config.tryKeyboard) config.authHandler.push('keyboard-interactive');
  }
}

function label(role) {
  return role === 'jump' ? '跳板机' : '目标主机';
}

function parse(bytes, phrase) {
  try {
    const parsed = utils.parseKey(bytes, phrase);
    return Array.isArray(parsed) ? parsed[0] : parsed;
  } catch {
    return null;
  }
}

module.exports = { unlockWindowsKeys };
