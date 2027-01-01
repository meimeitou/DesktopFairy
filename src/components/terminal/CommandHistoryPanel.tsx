import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTerminalMenu } from "./useTerminalMenu";
import { Copy, Ellipsis, LocateFixed, Pencil, Search, Star, Trash2, X, MessageSquareText, Stethoscope } from "lucide-react";
import type { CommandItem, CommandOperation, CommandPage } from "../../shared/terminalCommands";
import type { TerminalBlocks } from "./terminalBlocks";
import "./CommandHistoryPanel.css";

const api = window.electronAPI;
type Edit = { name: string; command: string; global: boolean; id?: string; owner?: string };
type Decision = { title: string; detail: string; ok: string; run: () => Promise<void> };

export default function CommandHistoryPanel({
  blocks,
  close,
  focusTerminal,
  multi,
  preview,
  initialFavorite, query, setQuery, explain, investigate,
  children,
}: {
  blocks: TerminalBlocks;
  close: () => void;
  focusTerminal: () => void;
  multi: () => void;
  preview: (commandId: string) => void;
  initialFavorite?: string;
  explain: (commandId: string) => void;
  investigate: (commandId: string) => void;
  query: string;
  setQuery: (value: string) => void;
  children: ReactNode;
}) {
  const { tabId, sessionId } = blocks;
  const target = { tabId, sessionId };
  const [favorites, selectFavorites] = useState(false);
  const [all, showAll] = useState(false);
  const [offset, page] = useState(0);
  const [revision, refresh] = useState(0);
  const [index, highlight] = useState(0);
  const [result, setResult] = useState<CommandPage>();
  const [edit, setEdit] = useState<Edit>();
  const [decision, confirm] = useState<Decision>();
  const [notice, notify] = useState("");
  const [options, expand] = useState(false);
  const pending = useRef(false);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; row: CommandItem }>();
  const menuRef = useTerminalMenu(menu, () => setMenu(undefined), () => search.current?.focus());
  const latest = blocks.state?.latest?.commandId;
  const active = result?.rows[index];
  const invoke = (p: CommandOperation) => api.invoke("terminal:command:library", { ...target, ...p });
  function fail(e: unknown) {
    notify(
      e instanceof Error ? e.message.replace(/^Error invoking remote method .*?: Error: /, "") : String(e),
    );
  }
  function back() {
    setEdit(undefined);
    confirm(undefined);
    expand(false);
    notify("");
    requestAnimationFrame(() => search.current?.focus());
  }
  async function run(fn: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    notify("");
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      pending.current = false;
    }
  }
  function update(p: CommandOperation) {
    return async () => {
      await invoke(p);
      back();
      if (p.action === "favorite") setQuery("");
      page(0);
      setResult(undefined);
      refresh((v) => v + 1);
    };
  }
  useEffect(() => {
    let ignore = false;
    const timer = setTimeout(
      () => {
        api
          .invoke("terminal:command:library", {
            tabId,
            sessionId,
            action: "list",
            query,
            favorites,
            all,
            offset,
          })
          .then((data: CommandPage) => {
            if (!ignore) {
              setMenu(undefined);
              setResult(data);
              highlight(0);
              if (list.current) list.current.scrollTop = 0;
            }
          })
          .catch((e) => {
            if (!ignore) fail(e);
          });
      },
      query ? 80 : 0,
    );
    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [tabId, sessionId, query, favorites, all, offset, revision, latest]);
  useEffect(() => {
    if (!initialFavorite) return;
    let ignore = false;
    api
      .invoke("terminal:command:read", { tabId, sessionId, commandId: initialFavorite, field: "command" })
      .then((r) => {
        if (ignore) return;
        if (r.warnings.length) notify(r.warnings.join(" · "));
        else setEdit({ name: "", command: r.text, global: false });
      })
      .catch((e) => {
        if (!ignore) fail(e);
      });
    return () => {
      ignore = true;
    };
  }, [initialFavorite, tabId, sessionId]);
  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }, [index]);
  function change() {
    setResult(undefined);
    page(0);
    notify("");
    expand(false);
    search.current?.focus();
  }
  function fill(row: CommandItem) {
    if (!result || pending.current) return;
    if (row.blocked) {
      notify("仅完整且不含敏感信息的命令可填入");
      return;
    }
    const send = async () => {
      await api.invoke("terminal:command:insert", {
        ...target,
        epoch: result.epoch,
        ...(row.commandId
          ? { commandId: row.commandId }
          : { storedId: row.id, confirmFrom: row.foreign ? row.label : undefined }),
      });
      close();
      focusTerminal();
    };
    if (row.foreign)
      confirm({
        title: "跨主机填入",
        detail: row.label + " → " + result.target + "\n" + row.command,
        ok: "确认填入",
        run: send,
      });
    else void run(send);
  }
  function copy(row: CommandItem) {
    void run(async () => {
      await navigator.clipboard.writeText(row.command);
      notify("已复制");
    });
  }
  function remove(row: CommandItem) {
    confirm({
      title: row.favorite ? "取消收藏？" : "从命令历史删除？",
      detail: row.command,
      ok: row.favorite ? "取消收藏" : "删除",
      run: update({ action: "remove", id: row.id, commandId: row.commandId }),
    });
  }
  function star(row: CommandItem) {
    if (row.star && !row.favorite) remove({ ...row, id: row.star, commandId: undefined, favorite: true });
    else {
      notify("");
      setEdit({
        command: row.command,
        name: row.name || "",
        global: row.global,
        id: row.favorite ? row.id : undefined,
        owner: row.favorite && row.foreign ? row.label : undefined,
      });
    }
  }
  return (
    <div
      className="ch-panel"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if ((window.electronAPI.isWindows ? e.ctrlKey && !e.altKey : e.metaKey) && e.shiftKey && e.code === "KeyH") {
          e.preventDefault();
          e.stopPropagation();
          close();
          focusTerminal();
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          if (edit || decision || options) back();
          else {
            close();
            focusTerminal();
          }
        }
      }}
    >
      {decision ? (
        <div className="ch-confirm">
          <strong>{decision.title}</strong>
          <pre>{decision.detail}</pre>
          <div className="ch-line">
            <button autoFocus onClick={back}>
              取消
            </button>
            <button className="tc-cta" onClick={() => void run(decision.run)}>
              {decision.ok}
            </button>
          </div>
        </div>
      ) : edit ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void run(update({ action: "favorite", ...edit }));
          }}
        >
          <div className="ch-line">
            <strong>{edit.id ? "编辑收藏" : "收藏命令"}</strong>
            <button type="button" aria-label="关闭收藏" onClick={back}>
              <X size={14} />
            </button>
          </div>
          <label>
            名称
            <input
              autoFocus
              aria-label="收藏名称"
              placeholder="可选，方便搜索"
              maxLength={80}
              value={edit.name}
              onChange={(e) => setEdit({ ...edit, name: e.target.value })}
            />
          </label>
          <label>
            命令
            <textarea
              aria-label="收藏命令内容"
              rows={3}
              value={edit.command}
              onChange={(e) => setEdit({ ...edit, command: e.target.value })}
            />
          </label>
          <div className="ch-line">
            <select
              aria-label="收藏范围"
              value={edit.global ? "global" : "host"}
              onChange={(e) => setEdit({ ...edit, global: e.target.value === "global" })}
            >
              <option value="host">{edit.owner || result?.target || "当前主机"}</option>
              <option value="global">全部主机</option>
            </select>
            <button type="submit" className="tc-cta">
              {edit.id ? "保存" : "收藏"}
            </button>
          </div>
          <p>仅保存在本机，请勿保存密码或密钥。</p>
        </form>
      ) : (
        <>
          <div className="ch-line ch-head">
            <button
              aria-pressed={!favorites}
              onClick={() => {
                change();
                selectFavorites(false);
              }}
            >
              最近命令
            </button>
            <button
              aria-pressed={favorites}
              onClick={() => {
                change();
                selectFavorites(true);
              }}
            >
              <Star size={13} />
              收藏
            </button>
            <span />
            <select
              aria-label="命令范围"
              value={all ? "all" : "host"}
              onChange={(e) => {
                change();
                showAll(e.target.value === "all");
              }}
            >
              <option value="host">{sessionId.startsWith("ssh_") ? "当前主机" : "本机"}</option>
              <option value="all">全部主机</option>
            </select>
            <button aria-label="历史设置与排障" aria-expanded={options} onClick={() => expand(!options)}>
              <Ellipsis size={15} />
            </button>
          </div>
          {options ? (
            <div className="ch-options">
              <button
                disabled={!result}
                onClick={() =>
                  confirm({
                    title: result?.enabled ? "停止保存历史？" : "保存后续命令历史？",
                    detail: result?.enabled
                      ? "已有历史和收藏将保留。"
                      : "对所有主机生效，仅在本机加密保存后续命令，不保存输出。敏感信息过滤可能遗漏，请勿在命令中输入凭据。",
                    ok: result?.enabled ? "停止保存" : "开启保存",
                    run: update({ action: "configure", enabled: !result?.enabled }),
                  })
                }
              >
                {result?.enabled ? "停止保存命令历史" : "开启本地历史"}
              </button>
              <button
                onClick={() =>
                  confirm({
                    title: "清空" + (all ? "全部主机" : "当前主机") + "历史？",
                    detail: "保留收藏和当前终端的命令块。",
                    ok: "清空历史",
                    run: update({ action: "clear", all }),
                  })
                }
              >
                清空历史
              </button>
              {children}
            </div>
          ) : (
            <>
              <div className="ch-line ch-search">
                <Search size={14} />
                <input
                  ref={search}
                  type="search"
                  autoFocus
                  aria-label="搜索命令"
                  placeholder={favorites ? "搜索收藏名称、命令" : "搜索命令，空格分隔关键词"}
                  value={query}
                  onChange={(e) => {
                    change();
                    setQuery(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!result?.rows.length) return;
                      if (e.key === "Enter") {
                        if (!e.repeat && active) fill(active);
                      } else
                        highlight(
                          (i) =>
                            (i + (e.key === "ArrowDown" ? 1 : -1) + result.rows.length) % result.rows.length,
                        );
                    } else if (
                      (window.electronAPI.isWindows ? e.ctrlKey && !e.altKey : e.metaKey) &&
                      e.key.toLowerCase() === "c" &&
                      active &&
                      !active.blocked &&
                      e.currentTarget.selectionStart === e.currentTarget.selectionEnd
                    ) {
                      e.preventDefault();
                      copy(active);
                    }
                  }}
                />
              </div>
              <div className="ch-list" ref={list}>
                {result?.rows.map((row, i) => {
                  const block = row.commandId && blocks.get(row.commandId);
                  return (
                    <div
                      key={row.commandId || row.id}
                      className="ch-entry"
                      data-active={index === i}
                      data-command-id={row.commandId}
                      onFocus={() => highlight(i)}
                      onContextMenu={event => {
                        event.preventDefault();
                        highlight(i);
                        setMenu({x: event.clientX, y: event.clientY, row});
                      }}
                    >
                      <button
                        className="ch-main"
                        title={row.blocked ? "记录不完整或可能含凭据，无法填入" : row.command}
                        disabled={row.blocked}
                        onClick={() => fill(row)}
                      >
                        <span>{row.name || row.command}</span>
                        <small>
                          {row.name ? row.command : ""}
                          {row.name ? " · " : ""}
                          {row.source === "agent" ? "Pi · " : ""}
                          {all || row.global ? row.label + " · " : ""}
                          {row.blocked
                            ? "不可复用"
                            : row.favorite
                              ? "收藏"
                              : new Date(row.time).toLocaleString()}
                          {!!row.exitCode && <b> · 退出 {row.exitCode}</b>}
                          {row.count && row.count > 1 ? " · " + row.count + " 次" : ""}
                        </small>
                      </button>
                      {block && blocks.normal && (
                        <button
                          title="定位命令"
                          onClick={() => {
                            close();
                            blocks.reveal(row.commandId!);
                          }}
                        >
                          <LocateFixed size={13} />
                        </button>
                      )}
                      {!row.blocked && (
                        <button title="复制命令" onClick={() => copy(row)}>
                          <Copy size={13} />
                        </button>
                      )}
                      {row.favorite && (
                        <button title="编辑收藏" onClick={() => star(row)}>
                          <Pencil size={13} />
                        </button>
                      )}
                      {!row.favorite && !row.blocked && (
                        <button title={row.star ? "取消收藏" : "收藏命令"} onClick={() => star(row)}>
                          <Star size={14} fill={row.star ? "currentColor" : "none"} />
                        </button>
                      )}
                      {row.commandId && (
                        <button
                          aria-label="命令操作"
                          onClick={(event) => {
                            const rect = event.currentTarget.getBoundingClientRect();
                            close();
                            blocks.showMenu(row.commandId!, rect.left, rect.bottom, "history");
                          }}
                        >
                          <Ellipsis size={14} />
                        </button>
                      )}
                      <button title={row.favorite ? "取消收藏" : "删除历史"} onClick={() => remove(row)}>
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })}
                {result && !result.rows.length && (
                  <p>
                    {query
                      ? "未找到匹配的命令"
                      : favorites
                        ? "点击命令旁的星标添加收藏"
                        : "暂无记录。命令完成后会显示在这里。"}
                  </p>
                )}
              </div>
              {active && <pre className="ch-detail">{active.command}</pre>}
              <div className="ch-line ch-foot">
                {!favorites && (
                  <button title="多选当前会话命令进行排障" onClick={multi}>
                    多选
                  </button>
                )}
                {active?.commandId && (
                  <button title="预览命令和输出" onClick={() => preview(active.commandId!)}>
                    预览
                  </button>
                )}
                {favorites && (
                  <button onClick={() => setEdit({ name: "", command: "", global: false })}>新增收藏</button>
                )}
                <span title={result?.enabled ? "本地历史已开启" : "可在右上角开启本地历史"}>
                  {!favorites && !result?.enabled && "会话 · "}
                  {result?.total || 0} 条 · ↵ 填入不执行
                </span>
                {result && result.total > 60 && (
                  <>
                    <button
                      disabled={!offset}
                      onClick={() => {
                        change();
                        page(offset - 60);
                      }}
                    >
                      上一页
                    </button>
                    <button
                      disabled={offset + 60 >= result.total}
                      onClick={() => {
                        change();
                        page(offset + 60);
                      }}
                    >
                      下一页
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </>
      )}
      {menu && createPortal(
        <div className="workspace-tab-menu sf-context" ref={menuRef} role="menu" aria-label="命令快捷操作"
          onMouseDown={e => e.stopPropagation()} onContextMenu={e => e.preventDefault()} onClick={() => setMenu(undefined)}>
          {!menu.row.blocked && <>
            <button className="workspace-tab-menu-item" role="menuitem" onClick={() => copy(menu.row)}>
              <Copy size={15}/>复制命令
            </button>
            <button className="workspace-tab-menu-item" role="menuitem" onClick={() => star(menu.row)}>
              {menu.row.favorite ? <Pencil size={15}/> : <Star size={15}/>}
              {menu.row.favorite ? "编辑收藏" : menu.row.star ? "取消收藏" : "收藏命令"}
            </button>
          </>}
          {menu.row.commandId && blocks.hasEvidence(menu.row.commandId) && <>
            {!menu.row.blocked && <button className="workspace-tab-menu-item" role="menuitem"
              onClick={() => explain(menu.row.commandId!)}><MessageSquareText size={15}/>解释命令</button>}
            <button className="workspace-tab-menu-item" role="menuitem"
              onClick={() => investigate(menu.row.commandId!)}><Stethoscope size={15}/>加入排障</button>
          </>}
          <button className="workspace-tab-menu-item sf-danger" role="menuitem" onClick={() => remove(menu.row)}>
            <Trash2 size={15}/>{menu.row.favorite ? "取消收藏" : "删除历史"}
          </button>
        </div>, document.body)}
      {(notice || result?.error) && <p role="status">{notice || result?.error}</p>}
    </div>
  );
}
