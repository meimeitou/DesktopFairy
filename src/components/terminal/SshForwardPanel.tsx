import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  Check,
  Copy,
  ExternalLink,
  Play,
  Plug,
  Plus,
  Square,
  Trash2,
  X,
} from "lucide-react";
import type { ForwardRequest, ForwardRow, ForwardSnapshot } from "../../shared/sshForward";
import "./SshForwardPanel.css";

const api = window.electronAPI;
function endpoint(host: string, port: number) {
  return (host.includes(":") ? "[" + host + "]" : host) + ":" + port;
}

export default function SshForwardPanel({
  tabId,
  sessionId,
  visible,
  open,
  show,
  focusTerminal,
}: {
  tabId: string;
  sessionId: string;
  visible: boolean;
  open: boolean;
  show: (value: boolean) => void;
  focusTerminal: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<ForwardSnapshot>();
  const [adding, add] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [deleting, askRemove] = useState("");
  const [copied, setCopied] = useState("");
  const rules = view?.rules || [];
  const active = rules.filter((r) => r.listening).length;
  const hasFailure = rules.some((r) => r.error);
  const receive = useCallback(
    (data: ForwardSnapshot) => {
      if (data.tabId === tabId && data.sessionId === sessionId)
        setView((prev) => (prev && prev.revision > data.revision ? prev : data));
    },
    [sessionId, tabId],
  );

  useEffect(() => {
    let disposed = false;
    const off = api.onSshForwardChanged(receive, sessionId);
    void api
      .invoke("ssh:forward", { action: "list", sessionId, tabId })
      .then((data) => {
        if (disposed) return;
        if ("error" in data) fail(data.error);
        else receive(data);
      })
      .catch((e) => {
        if (!disposed) fail(e.message);
      });
    return () => {
      disposed = true;
      off();
    };
  }, [sessionId, tabId, receive]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) show(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || !visible) return;
      e.preventDefault();
      e.stopPropagation();
      if (adding || deleting) {
        add(false);
        askRemove("");
        fail("");
      } else {
        show(false);
        focusTerminal();
      }
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open, visible, focusTerminal, adding, deleting, show]);

  async function run(input: ForwardRequest) {
    if (busy) return;
    setBusy(true);
    fail("");
    try {
      const result = await api.invoke("ssh:forward", input);
      if ("error" in result) {
        fail(result.error);
        return;
      }
      receive(result);
      add(false);
      askRemove("");
    } catch {
      fail("SSH 会话已变化，请重新连接");
    } finally {
      setBusy(false);
    }
  }
  async function copy(row: ForwardRow) {
    try {
      await navigator.clipboard.writeText(endpoint("127.0.0.1", row.localPort));
      setCopied(row.id);
    } catch {
      fail("无法复制地址");
    }
  }
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(""), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const target = { sessionId, tabId };
  function newRule() {
    askRemove("");
    fail("");
    add(true);
  }
  return (
    <div className="fw-root" ref={root}>
      <button
        type="button"
        title={
          "SSH 端口转发" + (active ? " · " + active + " 条监听中" : "") + (hasFailure ? " · 连接失败" : "")
        }
        className="fw-toggle"
        aria-label="端口转发"
        aria-expanded={open && visible}
        data-error={hasFailure}
        onClick={() => {
          if (!open) {
            add(false);
            askRemove("");
            if (view) fail("");
          }
          show(!open);
        }}
      >
        <ArrowLeftRight size={15} />
        {active > 0 && <b>{active}</b>}
      </button>
      {visible && open && (
        <div className="tc-popover fw-panel" role="dialog" aria-label="SSH 端口转发">
          <div className="fw-head">
            <Plug size={13} aria-hidden />
            <strong>{adding ? "新建端口转发" : "端口转发"}</strong>
            <span title={view?.host}>{view?.host}</span>
            {!adding && !!rules.length && (
              <button disabled={busy} aria-label="新建端口转发" title="新建端口转发" onClick={newRule}>
                <Plus size={16} />
              </button>
            )}
            <button
              aria-label="关闭端口转发面板"
              title="关闭面板，不停止转发"
              onClick={() => {
                show(false);
                focusTerminal();
              }}
            >
              <X size={15} />
            </button>
          </div>
          {adding ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const fields = new FormData(e.currentTarget);
                void run({
                  ...target,
                  action: "start",
                  save: fields.has("save"),
                  rule: {
                    name: String(fields.get("name")),
                    remoteHost: String(fields.get("host")),
                    localPort: Number(fields.get("local")),
                    remotePort: Number(fields.get("remote")),
                  },
                });
              }}
            >
              <label>
                名称
                <input
                  type="text"
                  name="name"
                  aria-label="转发名称"
                  autoComplete="off"
                  maxLength={64}
                  placeholder="可选，如 Web 服务"
                />
              </label>
              <div className="fw-pair">
                <label>
                  本地端口
                  <input
                    type="number"
                    name="local"
                    aria-label="本地端口"
                    min={1}
                    max={65535}
                    required
                    autoFocus
                    placeholder="18080"
                  />
                </label>
                <label>
                  远程端口
                  <input
                    type="number"
                    name="remote"
                    aria-label="远程端口"
                    min={1}
                    max={65535}
                    required
                    placeholder="8080"
                  />
                </label>
              </div>
              <label>
                远程地址
                <input
                  type="text"
                  name="host"
                  aria-label="远程地址"
                  autoComplete="off"
                  required
                  maxLength={254}
                  defaultValue="127.0.0.1"
                />
              </label>
              <p>远程地址由 SSH 主机访问。本地仅监听 127.0.0.1。</p>
              <div className="fw-actions">
                <label>
                  <input type="checkbox" name="save" />
                  保存到当前主机
                </label>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    add(false);
                    fail("");
                  }}
                >
                  取消
                </button>
                <button className="tc-cta" disabled={busy} type="submit">
                  {busy ? "启动中…" : "启动"}
                </button>
              </div>
            </form>
          ) : (
            <>
              {!rules.length && view && (
                <div className="fw-empty">
                  <p>通过当前 SSH 连接，在本机访问远程服务。</p>
                  <button className="tc-cta" onClick={newRule}>
                    <Plus size={14} />
                    新建端口转发
                  </button>
                </div>
              )}
              {rules.map((row) => {
                const { id, listening } = row;
                const local = endpoint("127.0.0.1", row.localPort);
                return (
                  <div key={id} className="fw-rule" data-listening={listening} data-error={!!row.error}>
                    <div className="fw-line">
                      <i />
                      <span title={row.name}>{row.name || "本地转发"}</span>
                      <small>
                        {row.saved ? "已保存" : "临时"} · {listening ? "监听中" : "已停止"}
                      </small>
                    </div>
                    <div className="fw-route">
                      <code>{local}</code> <ArrowRight size={13} />{" "}
                      <code>{endpoint(row.remoteHost, row.remotePort)}</code>
                    </div>
                    {row.error && <p role="alert">{row.error}</p>}
                    <div className="fw-actions">
                      {deleting === id ? (
                        <>
                          <span>删除此规则？</span>
                          <button disabled={busy} onClick={() => askRemove("")}>
                            取消
                          </button>
                          <button disabled={busy} onClick={() => run({ ...target, action: "remove", id })}>
                            确认删除
                          </button>
                        </>
                      ) : listening ? (
                        <>
                          <button onClick={() => copy(row)}>
                            {copied === id ? <Check size={13} /> : <Copy size={13} />}
                            {copied === id ? "已复制" : "复制地址"}
                          </button>
                          <button
                            disabled={busy}
                            title={"http://" + local}
                            onClick={() => run({ ...target, action: "open", id })}
                          >
                            <ExternalLink size={13} />
                            浏览器打开
                          </button>
                          <button disabled={busy} onClick={() => run({ ...target, action: "stop", id })}>
                            <Square size={12} />
                            停止
                          </button>
                        </>
                      ) : (
                        <>
                          <button disabled={busy} onClick={() => askRemove(id)}>
                            <Trash2 size={13} />
                            删除
                          </button>
                          <button
                            disabled={busy}
                            className="tc-cta"
                            onClick={() => run({ ...target, action: "start", id })}
                          >
                            <Play size={13} />
                            启动
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
              {!!rules.length && <p className="fw-note">仅本机可访问。SSH 断开后停止，重连需手动启动。</p>}
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
}
