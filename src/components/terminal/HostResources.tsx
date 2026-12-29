import { Activity, RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ResourceResult, ResourceUsage } from "../../shared/sshResources";
import { monitorHost } from "./hostMonitor";
import "./HostResources.css";

const percent = (value?: number | null) => (value == null ? "—" : value + "%");
const level = (value?: number | null) => (value >= 95 ? "critical" : value >= 85 ? "high" : undefined);
function bytes(value: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    index++;
    value /= 1024;
  }
  return Number(value.toFixed(1)) + " " + units[index];
}
function duration(seconds: number) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds / 3600) % 24;
  return (days ? days + " 天 " : "") + hours + " 小时 " + (Math.floor(seconds / 60) % 60) + " 分钟";
}
function Meter({
  name,
  value,
  capacity,
}: {
  name: string;
  value?: number | null;
  capacity?: ResourceUsage | null;
}) {
  return (
    <div className="hr-meter" data-level={level(value)}>
      <b>{name}</b>
      <div className="hr-track">{value != null && <div style={{ width: value + "%" }} />}</div>
      <b>{percent(value)}</b>
      {capacity && (
        <small>
          {bytes(capacity.used * 1024)} / {bytes(capacity.total * 1024)}
        </small>
      )}
    </div>
  );
}

type Props = {
  tabId: string;
  sessionId: string;
  visible: boolean;
  open: boolean;
  compact: boolean;
  disabled: boolean;
  toggle: () => void;
  analyze: (time: number) => void;
};

export default function HostResources({
  tabId,
  sessionId,
  visible,
  open,
  compact,
  disabled,
  toggle,
  analyze,
}: Props) {
  const [result, setResult] = useState<ResourceResult>();
  const [loading, setLoading] = useState(false);
  const [shown, setShown] = useState(() => !document.hidden);
  const monitor = useRef<ReturnType<typeof monitorHost> | null>(null);
  useEffect(() => {
    if (!visible) return;
    const change = () => setShown(!document.hidden);
    change();
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, [visible]);
  useEffect(() => {
    if (!visible || !shown || document.hidden) return;
    const target = { tabId, sessionId };
    const run = monitorHost(
      () => window.electronAPI.invoke("ssh:resources", target),
      (data, pending) => {
        setResult(data);
        setLoading(pending);
      },
    );
    monitor.current = run;
    void run.refresh();
    return () => {
      run.stop();
      monitor.current = null;
      void window.electronAPI.invoke("ssh:resources", { ...target, pause: true }).catch(() => {});
    };
  }, [tabId, sessionId, visible, shown]);
  useEffect(() => monitor.current?.expand(open), [open, visible, shown, sessionId]);

  const data = result && "snapshot" in result ? result.snapshot : undefined;
  const error = result && "error" in result ? result.error : "";
  const cpu = data?.cpu,
    mem = data?.memory?.percent,
    disk = data?.disk?.percent;
  const summary = data
    ? "CPU " + percent(cpu) + "  内存 " + percent(mem) + "  根分区 " + percent(disk)
    : error || "正在读取主机资源";
  return (
    <>
      <button
        className="hr-toggle"
        aria-label="主机概览"
        title={"主机概览 · " + summary}
        disabled={disabled}
        aria-expanded={open}
        data-compact={compact || !data}
        onClick={toggle}
      >
        <Activity size={14} data-level={level(Math.max(cpu ?? 0, mem ?? 0, disk ?? 0))} />
        {data && (
          <>
            <b data-level={level(cpu)}>CPU {percent(cpu)}</b>
            <b data-level={level(mem)}>内存 {percent(mem)}</b>
            <b data-level={level(disk)}>磁盘 {percent(disk)}</b>
          </>
        )}
        {error && <small>不可用</small>}
      </button>
      {visible && open && (
        <div className="tc-popover hr-panel" role="dialog" aria-label="主机资源">
          <div className="hr-head">
            <Activity size={17} aria-hidden />
            <strong>主机资源</strong>
            <span>{data && new Date(data.sampledAt).toLocaleTimeString("zh-CN", { hour12: false })}</span>
            <button
              aria-label="刷新主机资源"
              title="刷新"
              disabled={loading}
              onClick={() => void monitor.current?.refresh()}
            >
              <RefreshCw size={14} />
            </button>
            <button aria-label="关闭主机概览" onClick={toggle}>
              <X size={15} />
            </button>
          </div>
          {!data ? (
            <p role="status">{error || "正在读取主机资源…"}</p>
          ) : (
            <>
              <div className="hr-host">
                <strong>{data.hostname || data.os}</strong>
                <div>
                  {[data.hostname && data.os, data.arch, data.cores && data.cores + " 核"]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
                <div>已运行 {duration(data.uptime)}</div>
              </div>
              <Meter name="CPU" value={cpu} />
              <Meter name="内存" value={mem} capacity={data.memory} />
              <Meter name="根分区 /" value={disk} capacity={data.disk} />
              <dl>
                <dt title="过去 1、5、15 分钟的平均负载">平均负载</dt>
                <dd>{data.load?.map((n) => n.toFixed(2)).join(" / ") ?? "—"}</dd>
                <dt title="汇总非回环网卡">网络</dt>
                <dd>
                  {data.network
                    ? "↑ " + bytes(data.network.up) + "/s　↓ " + bytes(data.network.down) + "/s"
                    : "—"}
                </dd>
              </dl>
              <div className="hr-foot">
                <small>仅将快照加入输入框</small>
                <button
                  className="tc-cta"
                  disabled={disabled || loading}
                  onClick={() => analyze(data.sampledAt)}
                >
                  让 Pi 分析
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}
