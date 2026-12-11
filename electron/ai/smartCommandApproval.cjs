const fs = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const os = require('node:os');
const path = require('node:path');
const run = promisify(execFile);

const IMAGE = 'docker.io/library/debian:bookworm-slim';
const OUTPUT_LABEL = '[只读隔离容器，未挂载宿主目录]';

// Reject extra mounts from site-wide Podman configuration before starting user code.
const bootstrap = `
set -eu
/usr/bin/awk '
  $5 == "/" && $6 ~ /^ro,/ { next }
  $5 ~ /^\\/dev(\\/(shm|pts|mqueue|null|zero|full|tty|random|urandom))?$/ { next }
  $5 ~ /^\\/sys(\\/(fs\\/(cgroup|selinux)|firmware))?$/ && $6 ~ /^ro,/ { next }
  $5 == "/proc" && $0 ~ / - proc / { next }
  $5 ~ /^\\/proc\\/(acpi|kcore|keys|latency_stats|scsi|timer_list|interrupts|bus|fs|irq|sys|sysrq-trigger)$/ && $6 ~ /^ro,/ { next }
  $5 ~ /^\\/etc\\/(hosts|hostname|resolv.conf)$/ && $6 ~ /^ro,/ { next }
  $5 == "/run/.containerenv" && $6 ~ /^ro,/ { next }
  $5 == "/run/secrets" && $0 ~ / - tmpfs / && $6 ~ /^ro,/ { next }
  { print "unexpected sandbox mount: " $5 > "/dev/stderr"; exit 1 }
' /proc/self/mountinfo || exit 125
payload=$(/usr/bin/printf %s "$1" | /usr/bin/base64 -d) || exit 125
exec /bin/bash --noprofile --norc -c "$payload"
`.trim();

function containerArgs(command, timeout) {
  const seconds = Math.max(1, Math.min(30, Math.ceil(Number(timeout)) || 30));
  return ['run', '--rm', '--pull=never', '--network=none', '--read-only', '--read-only-tmpfs=false',
    '--tmpfs=/run/secrets:ro,noexec,nosuid,nodev,size=4k', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--user=65534:65534', '--image-volume=ignore',
    '--pid=private', '--ipc=private', '--uts=private', '--cgroupns=private', '--pids-limit=32',
    '--memory=128m', '--memory-swap=128m', '--cpus=1', '--timeout=' + seconds, '--log-driver=none',
    '--http-proxy=false', '--passwd=false', '--unsetenv-all', '--no-hosts', '--workdir=/',
    '--entrypoint=/usr/bin/env', IMAGE, '-i', 'PATH=/usr/bin:/bin', 'LC_ALL=C',
    '/bin/bash', '--noprofile', '--norc', '-c', bootstrap, 'bash', Buffer.from(command).toString('base64')];
}

async function runLocalRestricted(command, timeout, signal) {
  const env = { HOME: os.homedir(), PATH: '/usr/bin:/bin', TMPDIR: os.tmpdir() };
  const options = { env, cwd: '/', signal, timeout: 40000, maxBuffer: 128 * 1024 };
  let binary = '/usr/bin/podman';
  let engine = ['--remote=false'];
  if (process.platform === 'darwin') {
    const candidates = ['/opt/podman/bin/podman', '/opt/homebrew/bin/podman', '/usr/local/bin/podman'];
    for (const candidate of candidates) {
      if (await fs.access(candidate, fs.constants.X_OK).then(() => true, () => false)) {
        binary = candidate;
        break;
      }
    }
    // A configured default connection can point to a different host. Bind to the local VM socket.
    const { stdout } = await run(binary, ['machine', 'inspect', 'podman-machine-default',
      '--format', '{{.ConnectionInfo.PodmanSocket.Path}}'], options);
    const socket = stdout.trim();
    if (!path.isAbsolute(socket) || !(await fs.stat(socket)).isSocket()) throw new Error('本地 Podman VM 不可用');
    engine = ['--url', 'unix://' + socket];
  }
  const { stdout, stderr } = await run(binary, [...engine, ...containerArgs(command, timeout)], options);
  return { content: [{ type: 'text', text: OUTPUT_LABEL + '\n' + stdout + stderr }] };
}

function remoteRestrictedCommand(command, timeout) {
  // The login shell sees only constant launcher syntax and base64 data. No raw user text.
  const args = containerArgs(command, timeout).map(arg => "'" + arg.replaceAll("'", "'\\''") + "'");
  return '/usr/bin/podman --remote=false ' + args.join(' ');
}

module.exports = { runLocalRestricted, remoteRestrictedCommand, OUTPUT_LABEL };
