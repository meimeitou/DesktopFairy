const {
  compareVersions,
  detectInstallKind,
  isAllowedDownloadUrl,
  parseMountPoint,
  parseSha256Digest,
  pickUpdateAsset,
  releaseFromPayload,
  resolveAppBundle,
} = require('./updateService.cjs');

it('compares dotted versions and strips a leading v', () => {
  expect(compareVersions('0.7.4', '0.7.3')).toBe(1);
  expect(compareVersions('v0.7.3', '0.7.3')).toBe(0);
  expect(compareVersions('0.7.3', '0.8.0')).toBe(-1);
});

it('picks the zip asset before the dmg for the same version', () => {
  const assets = [
    { name: 'DesktopFairy-0.7.4-arm64.dmg', browser_download_url: 'https://example.com/dmg' },
    { name: 'DesktopFairy-0.7.4-arm64.zip', browser_download_url: 'https://example.com/zip' },
  ];
  expect(pickUpdateAsset(assets, 'v0.7.4')?.name).toBe('DesktopFairy-0.7.4-arm64.zip');
  expect(pickUpdateAsset(assets.slice(0, 1), '0.7.4')?.name).toBe('DesktopFairy-0.7.4-arm64.dmg');
});

it('accepts only GitHub release download URLs and sha256 digests', () => {
  expect(isAllowedDownloadUrl('https://github.com/meimeitou/DesktopFairy/releases/download/v0.7.4/DesktopFairy-0.7.4-arm64.dmg')).toBe(true);
  expect(isAllowedDownloadUrl('https://evil.example/DesktopFairy-0.7.4-arm64.dmg')).toBe(false);
  expect(parseSha256Digest('sha256:86afe377adf310a57c55051ce438658f04db8fae5c5024e75ad2a6a60a70e90b')).toBe(
    '86afe377adf310a57c55051ce438658f04db8fae5c5024e75ad2a6a60a70e90b',
  );
  expect(parseSha256Digest('md5:abcd')).toBeNull();
});

it('resolves the running app bundle and rejects unpackaged or volume installs', () => {
  expect(resolveAppBundle('/Applications/DesktopFairy.app/Contents/MacOS/DesktopFairy')).toBe(
    '/Applications/DesktopFairy.app',
  );
  expect(resolveAppBundle('/usr/local/bin/electron')).toBeNull();
  expect(detectInstallKind('/Applications/DesktopFairy.app/Contents/MacOS/DesktopFairy', false)).toBe('dev');
  expect(detectInstallKind('/Volumes/DesktopFairy/DesktopFairy.app/Contents/MacOS/DesktopFairy', true)).toBe('volume');
  expect(detectInstallKind('/tmp/Electron', true)).toBe('unsupported');
});

it('reads the newest release only when it is newer and downloadable', () => {
  const payload = {
    tag_name: 'v0.7.4',
    assets: [{
      name: 'DesktopFairy-0.7.4-arm64.dmg',
      browser_download_url: 'https://github.com/meimeitou/DesktopFairy/releases/download/v0.7.4/DesktopFairy-0.7.4-arm64.dmg',
      digest: 'sha256:86afe377adf310a57c55051ce438658f04db8fae5c5024e75ad2a6a60a70e90b',
    }],
  };
  expect(releaseFromPayload(payload, '0.7.3')).toMatchObject({
    version: '0.7.4',
    assetName: 'DesktopFairy-0.7.4-arm64.dmg',
  });
  expect(releaseFromPayload(payload, '0.7.4')).toBeNull();
});

it('parses the hdiutil mount point from attach output', () => {
  const stdout = [
    '/dev/disk4          \tGUID_partition_scheme          \t',
    '/dev/disk4s1        \tApple_HFS                      \t/Volumes/DesktopFairy',
  ].join('\n');
  expect(parseMountPoint(stdout)).toBe('/Volumes/DesktopFairy');
});
