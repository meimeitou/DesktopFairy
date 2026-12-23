// A separate, non-PTY exec channel on the terminal's existing SSH connection.
// No renderer/host input is interpolated. Never source remote os-release.
const script = `export LC_ALL=C
test "$(uname -s)" = Linux && test -r /proc/stat || { echo DF_RESOURCES_UNSUPPORTED; exit 0; }
echo DF_RESOURCES_1
printf 'host '; uname -n
printf 'arch '; uname -m
sed -n 's/^PRETTY_NAME=//p' /etc/os-release 2>/dev/null | head -n 1 | sed 's/^/os /'
awk '/^cpu / {print "cpu",$2,$3,$4,$5,$6,$7,$8,$9} /^cpu[0-9]+ / {n++} END {print "cores",n}' /proc/stat
awk '/^(MemTotal|MemAvailable):/ {print $1,$2}' /proc/meminfo
awk '{print "uptime",$1}' /proc/uptime
awk '{print "load",$1,$2,$3}' /proc/loadavg
awk -F '[: ]+' 'NR>2 {i=($1==""?2:1); if ($i!="lo") {rx+=$(i+1);tx+=$(i+9)}} END {printf "net %.0f %.0f\\n",rx,tx}' /proc/net/dev
df -Pk / | awk 'NR==2 {print "disk",$2,$3,$5}'
echo DF_RESOURCES_END`;
const command = "sh -c '" + script.replaceAll("'", "'\\''") + "'";
const unavailable = "未能读取主机资源";
const clean = (value) =>
  value
    ?.replace(/[^\p{L}\p{N} ._()+/-]/gu, "")
    .trim()
    .slice(0, 80);
const valid = (values, length) =>
  values?.length === length &&
  values.every((v) => Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER);

function parse(text, previous, sampledAt = Date.now()) {
  const lines = text.trim().split(/\r?\n/);
  if (lines.at(-1) === "DF_RESOURCES_UNSUPPORTED") return { unsupported: true };
  const start = lines.indexOf("DF_RESOURCES_1");
  if (start < 0 || lines.at(-1) !== "DF_RESOURCES_END") throw Error(unavailable);
  const fields = new Map();
  for (const line of lines.slice(start + 1, -1)) {
    const space = line.indexOf(" ");
    const value = line.slice(space + 1).trim();
    if (space > 0 && value) fields.set(line.slice(0, space), value);
  }
  const numbers = (key) => fields.get(key)?.split(/\s+/).map(Number);
  const cpu = numbers("cpu");
  const uptime = numbers("uptime");
  if (!valid(cpu, 8) || !valid(uptime, 1)) throw Error(unavailable);
  const net = numbers("net");
  const counters = { cpu, uptime: uptime[0], net: valid(net, 2) ? net : null };
  const seconds = counters.uptime - previous?.uptime;
  const load = numbers("load");
  const cores = Number(fields.get("cores"));
  const snapshot = {
    sampledAt,
    hostname: clean(fields.get("host")),
    arch: clean(fields.get("arch")),
    os: clean(fields.get("os")) || "Linux",
    uptime: counters.uptime,
    cores: Number.isSafeInteger(cores) && cores > 0 ? cores : null,
    load: valid(load, 3) ? load : null,
    cpu: null,
    network: null,
    memory: null,
    disk: null,
  };
  if (seconds > 0 && seconds <= 30) {
    const delta = cpu.map((n, i) => n - previous.cpu[i]);
    const total = delta.reduce((a, b) => a + b, 0);
    if (total > 0 && delta.every((n) => n >= 0))
      snapshot.cpu = Math.round((100 * (total - delta[3] - delta[4])) / total);
    if (counters.net && previous.net && net.every((n, i) => n >= previous.net[i])) {
      snapshot.network = {
        down: Math.round((net[0] - previous.net[0]) / seconds),
        up: Math.round((net[1] - previous.net[1]) / seconds),
      };
    }
  }
  const total = Number(fields.get("MemTotal:"));
  const available = Number(fields.get("MemAvailable:"));
  if (valid([total, available], 2) && total > 0 && available <= total)
    snapshot.memory = {
      total,
      used: total - available,
      percent: Math.round((100 * (total - available)) / total),
    };
  const disk = fields.get("disk")?.replace(/%$/, "").split(/\s+/).map(Number);
  if (valid(disk, 3) && disk[0] > 0 && disk[1] <= disk[0] && disk[2] <= 100)
    snapshot.disk = { total: disk[0], used: disk[1], percent: disk[2] };
  return { counters, snapshot };
}

function stop(session) {
  session.resources?.cancel?.();
  delete session.resources;
}

function sample(session) {
  const state = (session.resources ??= {});
  if (state.pending) return state.pending;
  const result = new Promise((resolve) => {
    let stream,
      finished = false,
      size = 0;
    const chunks = [];
    const timer = setTimeout(() => finish({ error: "读取主机资源超时" }), 5000);
    function finish(value) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (!value.snapshot) {
        delete state.snapshot;
        delete state.counters;
      }
      resolve(value);
      if (value.error) stream?.close();
    }
    state.cancel = () => finish({ error: "已暂停采集" });
    const fail = () => finish({ error: unavailable });
    try {
      session.conn.exec(command, (err, ch) => {
        if (err) return fail();
        ch.on("error", fail);
        ch.stderr.on("error", fail);
        ch.stderr.on("data", (data) => {
          size += data.length;
          if (size > 8192) fail();
        });
        if (finished) return ch.close();
        stream = ch;
        ch.on("data", (data) => {
          if (finished) return;
          size += data.length;
          if (size > 8192) return fail();
          chunks.push(data);
        });
        ch.once("close", (code) => {
          if (finished) return;
          if (code != null && code !== 0) return fail();
          try {
            const data = parse(Buffer.concat(chunks).toString("utf8"), state.counters);
            if (data.unsupported) return finish({ error: "仅支持 Linux 主机", unsupported: true });
            Object.assign(state, data);
            finish({ snapshot: data.snapshot });
          } catch {
            fail();
          }
        });
      });
    } catch {
      fail();
    }
  });
  state.pending = result.finally(() => {
    delete state.pending;
    delete state.cancel;
  });
  return state.pending;
}

function evidence(session, sampledAt) {
  const s = session.resources?.snapshot;
  if (!s || s.sampledAt !== sampledAt || Date.now() - sampledAt > 30000)
    throw Error("资源快照已变化，请刷新后重新选择");
  const usage = (v) => (v ? v.used + "/" + v.total + " KiB (" + v.percent + "%)" : "未知");
  return [
    "主机资源快照 " + new Date(sampledAt).toISOString(),
    [s.hostname, s.os, s.arch].filter(Boolean).join(" · "),
    "在线 " +
      Math.floor(s.uptime) +
      " 秒，CPU " +
      (s.cores ?? "未知") +
      " 核，使用率 " +
      (s.cpu == null ? "未知" : s.cpu + "%"),
    "内存 " + usage(s.memory),
    "根分区 / " + usage(s.disk),
    "平均负载 (1/5/15 分钟) " + (s.load?.join(" / ") ?? "未知"),
    "网络（非回环）" +
      (s.network ? "上传 " + s.network.up + " B/s，下载 " + s.network.down + " B/s" : "未知"),
  ].join("\n");
}

module.exports = { sample, stop, evidence, parse, command };
