const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { atomicWrite } = require('./terminalAssistantMigration.cjs');

function createSshHostVerifier(file, confirmFingerprint) {
  function readFingerprints() {
    let fingerprints;
    try {
      fingerprints = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return {};
      throw error;
    }
    if (!fingerprints || typeof fingerprints !== 'object' || Array.isArray(fingerprints)) {
      throw new Error('SSH 主机指纹文件格式无效');
    }
    return fingerprints;
  }

  return async ({ host, port, key, isActive, automatic }) => {
    const address = `[${host.toLowerCase()}]:${port || 22}`;
    const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
    function matches(fingerprints) {
      if (!Object.hasOwn(fingerprints, address)) return false;
      if (fingerprints[address] !== fingerprint) {
        throw new Error(`SSH 主机 ${address} 的指纹已变化。已信任：${fingerprints[address]}，当前：${fingerprint}`);
      }
      return true;
    }

    if (matches(readFingerprints())) return;
    if (automatic) throw new Error('请手动连接以核对 SSH 主机指纹');
    if (!isActive()) throw new Error('SSH 连接已结束，请重新连接');
    if (!await confirmFingerprint({ address, fingerprint })) {
      throw new Error(`SSH 主机 ${address} 的指纹未获信任`);
    }
    if (!isActive()) throw new Error('SSH 连接已结束，请重新连接');

    // A different connection may have recorded a fingerprint during confirmation.
    const fingerprints = readFingerprints();
    if (!matches(fingerprints)) atomicWrite(file, { ...fingerprints, [address]: fingerprint });
  };
}

module.exports = { createSshHostVerifier };
