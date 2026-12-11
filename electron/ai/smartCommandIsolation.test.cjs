const { runLocalRestricted } = require('./smartCommandApproval.cjs');

// Requires a running local Podman engine with the documented image already cached.
it.skipIf(process.env.DF_TEST_PODMAN !== '1')('runs arbitrary bash with actual filesystem and network isolation', async () => {
  const command = [
    'set -eu',
    'test "$(id -u)" = 65534',
    'test "$PWD" = /',
    'test -z "${SSH_AUTH_SOCK:-}"',
    'test "$(ls /sys/class/net)" = lo',
    'test ! -e /run/podman/podman.sock',
    'for n in 2 3; do printf "%s " "$((n*n))"; done',
  ].join('\n');
  const result = await runLocalRestricted(command, 10);
  expect(result.content[0].text).toContain('4 9');
  await expect(runLocalRestricted('touch /tmp/df-isolation-check', 5)).rejects.toThrow();
}, 60000);
