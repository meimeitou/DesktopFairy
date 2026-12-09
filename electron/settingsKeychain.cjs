const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');

const service = 'com.desktop.fairy.settings';

function security(args, input) {
  return spawnSync('/usr/bin/security', args, { input, encoding: 'utf8', timeout: 30000 });
}

function readPart(account) {
  const result = security(['find-generic-password', '-s', service, '-a', account, '-w']);
  if (result.status !== 0) throw new Error('无法从 macOS 钥匙串读取设置凭据');
  return result.stdout.trim();
}

function accounts(reference) {
  const match = /^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}):([1-9]\d{0,5})$/.exec(reference);
  if (!match) throw new Error('设置中的钥匙串引用无效');
  return Array.from({ length: Number(match[2]) }, (_, index) => `${match[1]}-${index}`);
}

function remove(reference) {
  for (const account of accounts(reference)) {
    security(['delete-generic-password', '-s', service, '-a', account]);
  }
}

function write(value) {
  // security -i reads credentials from stdin. Keep each command under its 4096-byte limit.
  const parts = Buffer.from(JSON.stringify(value), 'utf8').toString('base64').match(/.{1,3000}/g);
  const reference = `${randomUUID()}:${parts.length}`;
  try {
    accounts(reference).forEach((account, index) => {
      const part = parts[index];
      const result = security(['-i'], `add-generic-password -s ${service} -a ${account} -w ${part}\n`);
      if (result.status !== 0 || readPart(account) !== part) {
        throw new Error('无法将设置凭据保存到 macOS 钥匙串');
      }
    });
    return reference;
  } catch {
    remove(reference);
    throw new Error('无法将设置凭据保存到 macOS 钥匙串');
  }
}

function read(reference) {
  const encoded = accounts(reference).map(readPart).join('');
  try {
    const value = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    if (typeof value === 'string') return value;
  } catch { /* The stored value cannot be decoded. */ }
  throw new Error('macOS 钥匙串中的设置凭据格式无效');
}

module.exports = { read, write, remove };
