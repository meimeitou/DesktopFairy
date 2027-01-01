const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { version } = require('../package.json');
const { assetName, verifySignatures } = require('../electron/windowsUpdate.cjs');

async function main() {
  if (process.argv.includes('--preflight')) {
    if (process.platform !== 'win32' || !process.env.WIN_CSC_LINK || !process.env.WIN_CSC_KEY_PASSWORD) {
      throw Error('签名构建需要 Windows 和 WIN_CSC_LINK、WIN_CSC_KEY_PASSWORD');
    }
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('签名渠道仅支持稳定版本');
    return;
  }

  const dir = path.join(__dirname, '..', 'release', 'windows');
  const name = assetName(version);
  const file = path.join(dir, name);
  if (process.argv.includes('--signed')) {
    await verifySignatures(path.join(dir, 'win-unpacked', 'DesktopFairy.exe'), file, version);
  }
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  const checksum = hash.digest('hex') + '  ' + name + '\n';
  fs.writeFileSync(file + '.sha256', checksum);
  console.log(checksum.trim());
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
