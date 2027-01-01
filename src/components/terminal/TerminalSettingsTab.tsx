import { flushSavedSshSettings, getSettingsSnapshot } from "../../shared/settingsStore";
import { Button, Dialog, DialogContent, DialogHeader, DialogTitle, Input, Switch, warning } from "@cherrystudio/ui";
import { Form, FormItem } from "../Form";
import { ChevronDown, Copy, Eye, FolderPlus, KeyRound, Pencil, Plug, Plus, RefreshCw, Server, Trash2, Zap } from "lucide-react";
import Select from "../Select";
import { SshKeyForm, type KeyPrompt, type KeyUnlock } from "./SshKeyForm";
import { useEffect, useMemo, useRef, useState } from "react";
import { useConfirm } from "../../hooks/useConfirm";
import type { AppSettings } from "../../shared/settings";
import type { SshHost, SshCredential, SshAuthMethod } from "../../shared/terminalSettings";
import { migrateInlineCredentials, newWindowsSshHosts, buildSshConnectionParams, DEFAULT_TERMINAL_ASSIST, DEFAULT_TERMINAL_FONT_FAMILY, TERMINAL_FONT_PRESETS, SSH_UNGROUPED_LABEL } from "../../shared/terminalSettings";
import "../../pages/SettingsPage.css";
import "../../pages/TerminalPage.css";


const api = window.electronAPI;
const assistance = [
  ["slash", "斜杠指令", "在空白命令行输入 / 打开菜单，按空格询问智能体。"],
  ["history", "行内智能补全", "匹配当前主机命令历史，按 → 接受，Tab 仍由 Shell 处理。"],
  ["ai", "AI 自动补全", "输入停顿后将命令前缀发送给当前模型。关闭时可手动请求单次补全。"],
  ["correction", "命令纠错", "在本地识别常见拼写错误，修正时保留参数。"],
  ["natural", "自然语言识别", "输入中文需求时，提示转给智能体。"],
  ["analysis", "失败提示", "命令失败时显示排查入口，点击分析后才调用模型。"],
] as const;
const fontOptions = [...TERMINAL_FONT_PRESETS, { key: "custom", label: "自定义字体" }];

function AuthMethodPicker({ value, onChange }: {
  value?: SshAuthMethod;
  onChange?: (method: SshAuthMethod) => void;
}) {
  return (
    <div className="iris-segments ssh-auth-methods" role="group" aria-label="认证方式">
      {([["auto", "自动（推荐）"], ["password", "密码"], ["privateKey", "私钥文件"], ["agent", "SSH Agent"]] as const).map(([method, label]) => (
        <button key={method} type="button" aria-label={label} aria-pressed={value === method} onClick={() => onChange?.(method)}>
          {label}
        </button>
      ))}
    </div>
  );
}

interface Props {
  isActive: boolean;
  settings: AppSettings;
  onChange: (patch: Partial<AppSettings>) => void;
  onConnectSsh: (hostId: string) => void;
  onQuickConnect: (host: SshHost) => void;
  /** 外部请求切换分区（如助手抽屉跳转），nonce 变化才生效 */
  sectionRequest?: { section: Section; nonce: number };
  /** 外部请求编辑某个主机（侧栏分组图标的编辑按钮），nonce 变化才生效 */
  hostEditRequest?: { hostId: string; nonce: number };
  /** 外部请求打开添加主机表单，nonce 变化才生效 */
  hostAddRequest?: { nonce: number };
  onHostEditHandled?: () => void;
  onHostAddHandled?: () => void;
  /** 设置页锁定到单一分区时隐藏内部分区条 */
  lockedSection?: Section;
}

interface HostForm {
  name: string;
  host: string;
  port: number;
  user: string;
  authMethod: SshAuthMethod;
  // 引用 SshCredential.id；空串表示不绑定凭据（agent + 默认私钥）。
  credentialId: string;
  group: string;
  proxyJump: string;
  proxyJumpAuthMethod: SshAuthMethod;
  proxyJumpCredentialId: string;
}

const EMPTY_FORM: HostForm = {
  name: "",
  host: "",
  port: 22,
  user: "",
  authMethod: "auto",
  credentialId: "",
  group: "",
  proxyJump: "",
  proxyJumpAuthMethod: "auto",
  proxyJumpCredentialId: "",
};

interface CredForm {
  name: string;
  password: string;
  privateKeyPath: string;
  note: string;
}

const EMPTY_CRED_FORM: CredForm = {
  name: "",
  password: "",
  privateKeyPath: "",
  note: "",
};

export type Section =
  | "appearance"
  | "ssh"
  | "credentials";
type FormMode = "add" | "edit" | "quick" | "duplicate";
type CredFormMode = "add" | "edit";
type TestStatus = "testing" | "ok" | "fail";

const UNGROUPED = SSH_UNGROUPED_LABEL;

export default function TerminalSettingsTab({
  isActive,
  settings,
  onChange,
  onConnectSsh,
  onQuickConnect,
  sectionRequest,
  hostEditRequest,
  hostAddRequest,
  onHostEditHandled,
  onHostAddHandled,
  lockedSection,
}: Props) {
  const [activeSection, setActiveSection] = useState<Section>(lockedSection ?? "appearance");
  const contentRef = useRef<HTMLElement>(null);
  // 该组件是 keep-alive 的：外部跳转靠 nonce 触发一次分区切换，并回到分区顶部。
  useEffect(() => {
    if (lockedSection) {
      setActiveSection(lockedSection);
      return;
    }
    if (!sectionRequest) return;
    setActiveSection(sectionRequest.section);
    contentRef.current?.scrollTo({ top: 0 });
  }, [sectionRequest?.nonce, lockedSection]);
  const [formMode, setFormMode] = useState<FormMode | null>(null);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<HostForm>(EMPTY_FORM);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [testPrompt, setTestPrompt] = useState<{ hostId: string; prompt: KeyPrompt }>();
  const [testStatus, setTestStatus] = useState<Record<string, TestStatus>>({});
  const [renamingGroup, setRenamingGroup] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [showAddGroupModal, setShowAddGroupModal] = useState(false);
  const [addGroupName, setAddGroupName] = useState("");
  const [addGroupError, setAddGroupError] = useState("");

  // 凭据管理 state
  const [credFormMode, setCredFormMode] = useState<CredFormMode | null>(null);
  const [editingCredId, setEditingCredId] = useState<string | null>(null);
  const [credForm, setCredForm] = useState<CredForm>(EMPTY_CRED_FORM);
  // 列表中密码临时显示/隐藏状态（按 credId 记录）
  const [revealedCreds, setRevealedCreds] = useState<Record<string, boolean>>({});
  // 弹窗中密码显示/隐藏
  const [showCredPassword, setShowCredPassword] = useState(false);
  // 库 Form 实例：主机 / 凭据 / 分组 三张表单（选文件等命令式写入走 setFieldValue）
  const [hostFormApi] = Form.useForm();
  const [credFormApi] = Form.useForm();

  const { terminal, sshHosts, sshGroups, sshCredentials } = settings;
  const assist = terminal.assist ?? DEFAULT_TERMINAL_ASSIST;
  const [editingFont, setEditingFont] = useState(false);
  const customFont = editingFont || !TERMINAL_FONT_PRESETS.some(font => font.key === terminal.fontFamily);

  // 按 group 聚合：空 group 归入 "未分组"。
  // sshGroups 保存无主机的空分组；有主机的分组由 sshHosts 推导。
  // 始终保证"未分组"在第一位（即使无主机也作为默认组可见）。
  const groups = useMemo(() => {
    const map = new Map<string, SshHost[]>();
    for (const g of sshGroups) {
      if (!map.has(g)) map.set(g, []);
    }
    for (const h of sshHosts) {
      const g = h.group?.trim() || UNGROUPED;
      if (!map.has(g)) map.set(g, []);
      map.get(g)!.push(h);
    }
    if (!map.has(UNGROUPED)) map.set(UNGROUPED, []);
    const entries = Array.from(map.entries());
    const ungroupedIdx = entries.findIndex(([g]) => g === UNGROUPED);
    if (ungroupedIdx > 0) {
      const [ungrouped] = entries.splice(ungroupedIdx, 1);
      entries.unshift(ungrouped);
    }
    return entries;
  }, [sshHosts, sshGroups]);

  const updateTerminal = (patch: Partial<typeof terminal>) => {
    onChange({ terminal: { ...terminal, ...patch } });
  };

  // 统一提交：按 formMode 分支处理 add / edit / quick
  // - add: 追加到 sshHosts 并持久化
  // - edit: 替换 sshHosts 中 editingId 对应项并持久化
  // - quick: 构造临时 SshHost（不持久化）直接触发连接
  // values 来自库 Form 校验通过后的 onFinish；hostForm state 是字段联动的镜像。
  const handleSubmit = (values: Record<string, unknown>) => {
    const v = values as unknown as HostForm;
    const hasJump = !!v.proxyJump.trim();
    const groupName = v.group.trim() || undefined;
    const baseHost: Omit<SshHost, "id"> = {
      name: v.name.trim(),
      host: v.host.trim(),
      port: v.port || 22,
      user: v.user.trim(),
      authMethod: v.authMethod,
      // 凭据引用：agent 模式下 credentialId 仍保留（用户可同时绑 agent + 兜底密码）
      credentialId: v.credentialId || undefined,
      group: groupName,
      proxyJump: v.proxyJump.trim() || undefined,
      proxyJumpAuthMethod: hasJump ? v.proxyJumpAuthMethod : undefined,
      proxyJumpCredentialId: hasJump && v.proxyJumpCredentialId ? v.proxyJumpCredentialId : undefined,
    };
    const nextSshGroups = groupName ? sshGroups.filter((g) => g !== groupName) : sshGroups;

    if (formMode === "quick") {
      const tempHost: SshHost = {
        ...baseHost,
        id: `ssh_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      };
      onQuickConnect(tempHost);
    } else if (formMode === "edit" && editingId) {
      const updated: SshHost = { ...baseHost, id: editingId };
      onChange({
        sshHosts: sshHosts.map((h) => (h.id === editingId ? updated : h)),
        sshGroups: nextSshGroups,
      });
    } else if (formMode === "add" || formMode === "duplicate") {
      const newHost: SshHost = {
        ...baseHost,
        id: `ssh_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      };
      onChange({ sshHosts: [...sshHosts, newHost], sshGroups: nextSshGroups });
    }
    setForm(EMPTY_FORM);
    setFormMode(null);
    setEditingId(null);
  };

  const handleEditHost = (host: SshHost) => {
    setForm({
      name: host.name,
      host: host.host,
      port: host.port,
      user: host.user,
      authMethod: host.authMethod,
      credentialId: host.credentialId ?? "",
      group: host.group ?? "",
      proxyJump: host.proxyJump ?? "",
      proxyJumpAuthMethod: host.proxyJumpAuthMethod ?? "auto",
      proxyJumpCredentialId: host.proxyJumpCredentialId ?? "",
    });
    setEditingId(host.id);
    setFormMode("edit");
  };

  // 复制主机：预填全部字段（含认证、跳板机），名称追加「 副本」后缀，
  // editingId 保持 null —— 提交时生成新 ID 追加到 sshHosts，原主机不受影响。
  const handleDuplicateHost = (host: SshHost) => {
    setForm({
      name: `${host.name} 副本`,
      host: host.host,
      port: host.port,
      user: host.user,
      authMethod: host.authMethod,
      credentialId: host.credentialId ?? "",
      group: host.group ?? "",
      proxyJump: host.proxyJump ?? "",
      proxyJumpAuthMethod: host.proxyJumpAuthMethod ?? "auto",
      proxyJumpCredentialId: host.proxyJumpCredentialId ?? "",
    });
    setEditingId(null);
    setFormMode("duplicate");
  };

  // 侧栏分组标题的编辑按钮：分区切换与弹窗在同一次提交里完成，nonce 变化才生效。
  useEffect(() => {
    const hostId = hostEditRequest?.hostId;
    if (!hostId) return;
    if ((lockedSection ?? activeSection) !== "ssh") return;
    const host = sshHosts.find((h) => h.id === hostId);
    if (host) handleEditHost(host);
    onHostEditHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostEditRequest?.nonce]);

  useEffect(() => {
    if (!hostAddRequest?.nonce) return;
    if ((lockedSection ?? activeSection) !== "ssh") return;
    setForm(EMPTY_FORM);
    setFormMode("add");
    setEditingId(null);
    onHostAddHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostAddRequest?.nonce]);

  const handleDeleteHost = async (id: string) => {
    const host = sshHosts.find((h) => h.id === id);
    if (!host) return;
    let topicCount = 0;
    try {
      const store = (await api.invoke("chat:topics:list", {
        scope: "host",
      })) as { topics?: { host?: { hostId?: string } }[] };
      topicCount = (store.topics || []).filter((t) => t.host?.hostId === id).length;
    } catch {
      /* count optional — confirmation still shows without it */
    }
    const extra = topicCount > 0 ? `将同时删除其 ${topicCount} 个主机对话，` : "";
    if (
      !(await confirm({
        title: "删除主机",
        content: `删除主机「${host.name}」${extra}确定吗？`,
      }))
    ) {
      return;
    }
    onChange({ sshHosts: sshHosts.filter((h) => h.id !== id) });
  };

  // 新增分组：写入 sshGroups，可创建无主机的空分组。
  const handleAddGroup = () => {
    setAddGroupName("");
    setAddGroupError("");
    setShowAddGroupModal(true);
  };

  const cancelAddGroup = () => {
    setShowAddGroupModal(false);
    setAddGroupName("");
    setAddGroupError("");
  };

  const commitAddGroup = () => {
    const trimmed = addGroupName.trim();
    if (!trimmed) {
      setAddGroupError("请输入分组名称");
      return;
    }
    if (trimmed === UNGROUPED) {
      setAddGroupError(`「${UNGROUPED}」是保留名，请用其他名称`);
      return;
    }
    if (groups.some(([g]) => g === trimmed) || sshGroups.includes(trimmed)) {
      setAddGroupError(`分组「${trimmed}」已存在`);
      return;
    }
    onChange({ sshGroups: [...sshGroups, trimmed] });
    setShowAddGroupModal(false);
    setAddGroupName("");
    setAddGroupError("");
  };

  const handleCancelForm = () => {
    setForm(EMPTY_FORM);
    setFormMode(null);
    setEditingId(null);
  };

  const toggleGroup = (name: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [name]: !prev[name] }));
  };

  const startRenameGroup = (name: string) => {
    setRenamingGroup(name);
    setRenameValue(name);
  };

  const cancelRenameGroup = () => {
    setRenamingGroup(null);
    setRenameValue("");
  };

  const commitRenameGroup = (oldName: string) => {
    const newName = renameValue.trim();
    setRenamingGroup(null);
    setRenameValue("");
    if (!newName || newName === oldName) return;
    if (newName === UNGROUPED) return;
    if (groups.some(([g]) => g === newName)) return;
    onChange({
      sshHosts: sshHosts.map((h) =>
        h.group === oldName ? { ...h, group: newName } : h,
      ),
      sshGroups: sshGroups.map((g) => (g === oldName ? newName : g)),
    });
  };

  const handleTestHost = async (host: SshHost, keyUnlock?: KeyUnlock) => {
    setTestStatus((prev) => ({ ...prev, [host.id]: "testing" }));
    try {
      await flushSavedSshSettings();
      const settings = getSettingsSnapshot();
      const saved = settings.sshHosts.find((entry) => entry.id === host.id);
      if (!saved) throw new Error("已保存的 SSH 主机不存在");
      const result = await api.invoke("ssh:test", {
        ...(!api.isWindows && buildSshConnectionParams(saved, settings.sshCredentials)),
        savedHostId: host.id,
        ...(keyUnlock && { keyUnlock }),
      });
      const testResult = result as { ok?: boolean; keyPrompt?: KeyPrompt; error?: string } | null;
      if (api.isWindows && testResult?.keyPrompt) {
        setTestPrompt({ hostId: host.id, prompt: testResult.keyPrompt });
        setTestStatus(prev => { const next = { ...prev }; delete next[host.id]; return next; });
        return;
      }
      if (api.isWindows && testResult?.error) warning(testResult.error);
      setTestStatus((prev) => ({
        ...prev,
        [host.id]: testResult?.ok ? "ok" : "fail",
      }));
      // 5 秒后清除状态
      setTimeout(() => {
        setTestStatus((prev) => {
          const next = { ...prev };
          delete next[host.id];
          return next;
        });
      }, 5000);
    } catch {
      setTestStatus((prev) => ({ ...prev, [host.id]: "fail" }));
      setTimeout(() => {
        setTestStatus((prev) => {
          const next = { ...prev };
          delete next[host.id];
          return next;
        });
      }, 5000);
    }
  };

  const importWindowsConfig = async () => {
    const parsed = await api.invoke("ssh:import_configs") as { hosts: SshHost[]; warnings: string[] } | null;
    if (!parsed) return;
    const added = newWindowsSshHosts(getSettingsSnapshot().sshHosts, parsed.hosts);
    if (!added.length) {
      warning(parsed.warnings[0] ?? (parsed.hosts.length ? "导入的主机均已存在" : "未找到可导入的 SSH 主机"));
      return;
    }
    const skipped = parsed.hosts.length - added.length;
    const ok = await confirm({
      title: `导入 ${added.length} 台 SSH 主机`,
      danger: false,
      okText: "确认导入",
      content: (
        <div className="ssh-import-preview">
          <p>仅保存主机信息和私钥路径。已有主机保持不变。</p>
          {added.map(host => (
            <div key={host.id}>
              <strong>{host.name}</strong> · {host.user}@{host.host}:{host.port}
              {host.proxyJump && <div>跳板机 {host.proxyJump}</div>}
              {host.privateKeyPath && <div>私钥 {host.privateKeyPath}</div>}
              {host.proxyJumpPrivateKeyPath && <div>跳板机私钥 {host.proxyJumpPrivateKeyPath}</div>}
            </div>
          ))}
          {skipped > 0 && <p>已跳过 {skipped} 条重复记录。</p>}
          {parsed.warnings.map((message, i) => <p key={i}>已跳过 {message}</p>)}
        </div>
      ),
    });
    if (!ok) return;
    // The dialog can stay open across updates from other windows.
    const current = getSettingsSnapshot();
    const fresh = newWindowsSshHosts(current.sshHosts, added);
    if (!fresh.length) return;
    const migrated = migrateInlineCredentials(fresh, [], current.sshCredentials);
    onChange({
      sshHosts: [...current.sshHosts, ...migrated.sshHosts],
      sshCredentials: migrated.sshCredentials,
    });
    await flushSavedSshSettings();
  };

  const handleImportConfig = async () => {
    if (api.isWindows) {
      try {
        await importWindowsConfig();
      } catch (error) {
        warning(error instanceof Error ? error.message : "SSH 配置导入失败");
      }
      return;
    }
    const result = await api.invoke("file:select", {
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "SSH Config", extensions: ["config", "*"] }],
    });
    if (!Array.isArray(result) || result.length === 0) return;
    const files: Array<{ name: string; path: string; content: string }> = [];
    for (const f of result as Array<{ path?: string }>) {
      if (!f?.path) continue;
      // file:read 返回 { kind: 'text', text, name, size }（强制 kind: 'text' 跳过图片探测）
      const read = (await api.invoke("file:read", {
        path: f.path,
        kind: "text",
      })) as { name?: string; text?: string } | null;
      const name = read?.name || f.path.split("/").pop() || f.path;
      const content = typeof read?.text === "string" ? read.text : "";
      if (content) files.push({ name, path: f.path, content });
    }
    if (files.length === 0) return;
    const parsed = (await api.invoke("ssh:import_configs", { files })) as {
      hosts?: SshHost[];
    } | null;
    if (!parsed?.hosts?.length) {
      warning("未从所选文件中解析到任何 SSH 主机");
      return;
    }
    // 去重合并：以 host|user|port 为键
    const existingKeys = new Set(sshHosts.map((h) => `${h.host}|${h.user}|${h.port}`));
    const newHosts = parsed.hosts.filter(
      (h) => !existingKeys.has(`${h.host}|${h.user}|${h.port}`),
    );
    if (newHosts.length === 0) {
      warning("导入的主机均已存在，已跳过");
      return;
    }
    onChange({ sshHosts: [...sshHosts, ...newHosts] });
    warning(
      `已导入 ${newHosts.length} 个主机（跳过 ${parsed.hosts.length - newHosts.length} 个重复）`,
    );
  };

  // —— 凭据 CRUD ——
  const credTitle = credFormMode === "edit" ? "编辑凭据" : "添加凭据";

  const handleCancelCredForm = () => {
    setCredForm(EMPTY_CRED_FORM);
    setCredFormMode(null);
    setEditingCredId(null);
    setShowCredPassword(false);
  };

  // values 来自库 Form onFinish；「密码/私钥至少一项」由 FormItem rules validator 校验。
  const handleSubmitCred = (values: Record<string, unknown>) => {
    const v = values as unknown as CredForm;
    const cred: SshCredential = {
      id: editingCredId || `cred_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: v.name.trim(),
      password: v.password || undefined,
      privateKeyPath: v.privateKeyPath.trim() || undefined,
      note: v.note.trim() || undefined,
    };
    if (credFormMode === "edit" && editingCredId) {
      onChange({ sshCredentials: sshCredentials.map((c) => (c.id === editingCredId ? cred : c)) });
    } else {
      onChange({ sshCredentials: [...sshCredentials, cred] });
    }
    handleCancelCredForm();
  };

  const handleEditCred = (cred: SshCredential) => {
    setCredForm({
      name: cred.name,
      password: cred.password ?? "",
      privateKeyPath: cred.privateKeyPath ?? "",
      note: cred.note ?? "",
    });
    setEditingCredId(cred.id);
    setCredFormMode("edit");
  };

  const handleDeleteCred = async (id: string) => {
    const cred = sshCredentials.find((c) => c.id === id);
    if (!cred) return;
    // 扫描引用：sshHosts + sshRecent
    const refCount =
      sshHosts.filter((h) => h.credentialId === id || h.proxyJumpCredentialId === id).length +
      settings.sshRecent.filter((e) => e.host.credentialId === id || e.host.proxyJumpCredentialId === id).length;
    const msg = refCount > 0
      ? `凭据「${cred.name}」被 ${refCount} 处主机引用，删除后这些主机将无法连接。确定删除？`
      : `确定删除凭据「${cred.name}」吗？`;
    if (!(await confirm({ title: "删除凭据", content: msg }))) return;
    // 删除凭据，并解除主机侧 + 最近连接侧的引用（置空 credentialId）
    onChange({
      sshCredentials: sshCredentials.filter((c) => c.id !== id),
      sshHosts: sshHosts.map((h) => ({
        ...h,
        credentialId: h.credentialId === id ? undefined : h.credentialId,
        proxyJumpCredentialId: h.proxyJumpCredentialId === id ? undefined : h.proxyJumpCredentialId,
      })),
      sshRecent: settings.sshRecent.map((e) => ({
        ...e,
        host: {
          ...e.host,
          credentialId: e.host.credentialId === id ? undefined : e.host.credentialId,
          proxyJumpCredentialId: e.host.proxyJumpCredentialId === id ? undefined : e.host.proxyJumpCredentialId,
        },
      })),
    });
  };

  // 选私钥文件后直接写入 Form store（setFieldValue 会触发 onValuesChange 镜像刷新）
  const handlePickCredKeyFile = async () => {
    const result = await api.invoke("file:select", {
      properties: ["openFile"],
      filters: [{ name: "All Files", extensions: ["*"] }],
    });
    if (Array.isArray(result) && result.length > 0 && result[0]?.path) {
      credFormApi.setFieldValue("privateKeyPath", result[0].path);
    }
  };

  // 凭据类型徽标文字
  const credKindLabel = (c: SshCredential) => {
    if (c.password && c.privateKeyPath) return "密码+私钥";
    if (c.password) return "密码";
    if (c.privateKeyPath) return "私钥";
    return "—";
  };

  const formTitle =
    formMode === "edit" ? "编辑主机" : formMode === "quick" ? "快速连接" : formMode === "duplicate" ? "复制主机" : "添加主机";
  const askPassword = api.isWindows && formMode === "quick" && form.authMethod === "password";
  const submitLabel = formMode === "edit" ? "保存" : formMode === "quick" ? "连接" : formMode === "duplicate" ? "添加" : "添加";

  return (
    <div className={`terminal-settings-tab${isActive ? " active" : ""}${lockedSection ? " embedded" : ""}`}>
      {!lockedSection && (
      <div className="terminal-settings-tabstrip">
        <Button variant="ghost" className={`terminal-tabstrip-btn${activeSection === "appearance" ? " active" : ""}`} onClick={() => setActiveSection("appearance")}>
          终端外观
        </Button>
        <Button variant="ghost" className={`terminal-tabstrip-btn${activeSection === "ssh" ? " active" : ""}`} onClick={() => setActiveSection("ssh")}>
          远程主机
        </Button>
        <Button variant="ghost" className={`terminal-tabstrip-btn${activeSection === "credentials" ? " active" : ""}`} onClick={() => setActiveSection("credentials")}>
          凭据
        </Button>

      </div>
      )}

      <main ref={contentRef} className="terminal-settings-content">
        {activeSection === "appearance" && (
          <>
          <div className="terminal-sample" aria-label="终端预览">
            <div>终端预览</div>
            <samp style={{ fontFamily: terminal.fontFamily, fontSize: Math.min(32, Math.max(8, terminal.fontSize)) }}>
              <b>deploy@web-01</b> <i>/srv/atlas</i> ❯ git status<br/>
              On branch main<br/>
              <b>nothing to commit, working tree clean</b><br/>
              ❯ <span data-cursor={terminal.cursorStyle}/>
            </samp>
          </div>
          <section className="settings-section terminal-appearance-section">
            <div className="terminal-appearance-grid">
              <div className="field-row">
                <label htmlFor="terminal-font-size">字号<small>终端文字的显示大小。</small></label>
                <Input id="terminal-font-size" type="number" min={8} max={32} value={terminal.fontSize} onChange={(e) => updateTerminal({ fontSize: Number(e.target.value) })} />
              </div>

              <div className="field-row">
                <label id="terminal-font-label">字体<small>终端使用的等宽字体。</small></label>
                <div className="terminal-font-picker">
                  <Select
                    aria-labelledby="terminal-font-label"
                    options={fontOptions}
                    value={customFont ? "custom" : terminal.fontFamily}
                    onChange={(fontFamily) => {
                      setEditingFont(fontFamily === "custom");
                      if (fontFamily !== "custom") updateTerminal({ fontFamily });
                    }}
                  />
                  {customFont && (
                    <Input type="text" aria-label="自定义字体" value={terminal.fontFamily}
                      onChange={(e) => updateTerminal({ fontFamily: e.target.value })}
                      placeholder={DEFAULT_TERMINAL_FONT_FAMILY} spellCheck={false} />
                  )}
                </div>
              </div>

              <div className="field-row">
                <label>光标样式</label>
                <div className="iris-segments" role="group" aria-label="光标样式">
                  {([["block", "方块"], ["beam", "竖线"], ["underline", "下划线"]] as const).map(([key, label]) =>
                    <button key={key} type="button" aria-pressed={terminal.cursorStyle === key}
                      onClick={() => updateTerminal({ cursorStyle: key })}>{label}</button>
                  )}
                </div>
              </div>

              <div className="field-row">
                <label htmlFor="terminal-scrollback">回滚行数<small>保留可回看的历史输出。</small></label>
                <Input id="terminal-scrollback" type="number" min={1000} max={100000} step={1000} value={terminal.scrollback} onChange={(e) => updateTerminal({ scrollback: Number(e.target.value) })} />
              </div>
            </div>
          </section>
          <section className="settings-section terminal-assist-settings">
            <h3>智能辅助</h3>
            <div className="terminal-appearance-grid">
            {assistance.map(([key, label, hint]) => (
              <div className="field-row" key={key}>
                <label htmlFor={"terminal-assist-" + key}>{label}<small>{hint}</small></label>
                <Switch id={"terminal-assist-" + key} aria-label={label} checked={assist[key]}
                  onCheckedChange={enabled => updateTerminal({ assist: { ...assist, [key]: enabled } })}/>
              </div>
            ))}
            </div>
            <small>密码输入和交互程序中暂停辅助。命令填入后请手动回车执行。</small>
          </section>
          </>
        )}

        {activeSection === "ssh" && (
          <section className="settings-section ssh-config">
            <div className="ssh-section-actions">
              <Button variant="outline" onClick={handleImportConfig}>
                <RefreshCw size={15} /> {api.isWindows ? "导入 SSH 配置" : "同步 ~/.ssh/config"}
              </Button>
              <Button className="ssh-add" onClick={() => { setForm(EMPTY_FORM); setFormMode("add"); }}>
                <Plus size={15} /> 添加主机
              </Button>
              <Button variant="outline" onClick={handleAddGroup}>
                <FolderPlus size={15} /> 新增分组
              </Button>
              <Button variant="outline" onClick={() => { setForm(EMPTY_FORM); setFormMode("quick"); }}>
                <Zap size={15} /> 快速连接
              </Button>
            </div>

            {groups.map(([groupName, hosts]) => {
              const collapsed = collapsedGroups[groupName];
              const isUngrouped = groupName === UNGROUPED;
              return (
                <div key={groupName} className="ssh-group">
                  <div
                    className={`ssh-group-header${collapsed ? " collapsed" : ""}${isUngrouped ? " is-ungrouped" : ""}`}
                    onClick={() => toggleGroup(groupName)}
                  >
                    <ChevronDown className="toggle-arrow" size={14} />
                    {renamingGroup === groupName ? (
                      <Input className="ssh-group-rename-input" autoFocus value={renameValue} onClick={(e) => e.stopPropagation()} onChange={(e) => setRenameValue(e.target.value)} onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitRenameGroup(groupName);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            cancelRenameGroup();
                          }
                        }} onBlur={() => commitRenameGroup(groupName)} />
                    ) : (
                      <span
                        className="ssh-group-name"
                        onDoubleClick={
                          isUngrouped
                            ? undefined
                            : (e) => {
                                e.stopPropagation();
                                startRenameGroup(groupName);
                              }
                        }
                        title={isUngrouped ? "默认分组" : "双击重命名分组"}
                      >
                        {groupName}
                      </span>
                    )}
                    <span className="ssh-group-count">{hosts.length}</span>
                    {!isUngrouped && renamingGroup !== groupName && (
                      <Button variant="ghost" size="sm" className="ssh-group-rename-btn" onClick={(e) => {
                          e.stopPropagation();
                          startRenameGroup(groupName);
                        }} title="重命名分组"><Pencil size={12} /></Button>
                    )}
                  </div>
                  <div className={`ssh-group-hosts${collapsed ? " collapsed" : ""}`}>
                    {hosts.map((host) => {
                      const status = testStatus[host.id];
                      return (
                        <div key={host.id} className="ssh-host-item">
                          <Server className="ssh-host-glyph" size={35} />
                          <div className="ssh-host-info">
                            <span className="ssh-host-name">{host.name}</span>
                            <span className="ssh-host-detail">
                              {host.user}@{host.host}:{host.port}
                              {host.proxyJump ? ` via ${host.proxyJump}` : ""}
                            </span>
                          </div>
                          <div className="ssh-host-actions">
                            <Button variant="outline" onClick={() => onConnectSsh(host.id)}>
                              <Plug size={15} /> 连接
                            </Button>
                            <Button variant="ghost" size="sm" className={`ssh-host-icon-btn test-btn ${status || ""}`} onClick={() => handleTestHost(host)} disabled={status === "testing"} title={status === "testing" ? "测试中" : status === "ok" ? "连接正常" : status === "fail" ? "连接失败" : "测试连接"}>
                              {status === "testing" ? "···" : status === "ok" ? "✓" : status === "fail" ? "✗" : "测试"}
                            </Button>
                            <Button variant="ghost" size="sm" className="ssh-host-icon-btn" onClick={() => handleEditHost(host)} title="编辑"><Pencil size={13} /></Button>
                            <Button variant="ghost" size="sm" className="ssh-host-icon-btn" onClick={() => handleDuplicateHost(host)} title="复制"><Copy size={16} /></Button>
                            <Button variant="ghost" size="sm" className="ssh-host-icon-btn danger" onClick={() => void handleDeleteHost(host.id)} title="删除"><Trash2 size={13} /></Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </section>
        )}

        {activeSection === "credentials" && (
          <section>
            <div className="settings-list-title">
              <span>SSH 凭据</span>
              <Button variant="default" size="sm" onClick={() => {
                  setCredForm(EMPTY_CRED_FORM);
                  setEditingCredId(null);
                  setCredFormMode("add");
                }}>
                <Plus size={15} />添加凭据
              </Button>
            </div>

            {sshCredentials.length === 0 ? (
              <div className="ssh-credential-empty">
                还没有凭据。添加一个密码或私钥路径，可在多台 SSH 主机间复用。
              </div>
            ) : (
              <div className="settings-rows">
                {sshCredentials.map((cred) => {
                  const refCount =
                    sshHosts.filter((h) => h.credentialId === cred.id || h.proxyJumpCredentialId === cred.id).length +
                    settings.sshRecent.filter((e) => e.host.credentialId === cred.id || e.host.proxyJumpCredentialId === cred.id).length;
                  return (
                    <div key={cred.id} className="setting-row">
                      <KeyRound aria-hidden className="setting-glyph" />
                      <div className="ssh-credential-info">
                        <div className="ssh-credential-row">
                          <span className="ssh-credential-name">{cred.name}</span>
                          <span className="ssh-credential-badge">{credKindLabel(cred)}</span>
                        </div>
                        <div className="ssh-credential-value">
                          {cred.password && (
                            <>
                              {cred.privateKeyPath && <span className="ssh-credential-value-label">密码</span>}
                              <span className="ssh-credential-value-text">
                                {revealedCreds[cred.id] ? cred.password : "••••••"}
                              </span>
                              <Button variant="ghost" size="sm" className="ssh-credential-toggle" onClick={() =>
                                  setRevealedCreds((prev) => ({ ...prev, [cred.id]: !prev[cred.id] }))
                                } title={revealedCreds[cred.id] ? "隐藏" : "显示"}><Eye size={13} /></Button>
                            </>
                          )}
                          {cred.privateKeyPath && (
                            <>
                              {cred.password && <span className="ssh-credential-value-label">私钥</span>}
                              <span className="ssh-credential-value-text mono">{cred.privateKeyPath}</span>
                            </>
                          )}
                        </div>
                        {cred.note && <div className="ssh-credential-note">{cred.note}</div>}
                      </div>
                      {refCount > 0 && <span className="ssh-credential-ref">{refCount} 处引用</span>}
                      <div className="ssh-credential-actions">
                        <Button variant="ghost" size="sm" className="ssh-host-icon-btn" onClick={() => handleEditCred(cred)} title="编辑"><Pencil size={13} /></Button>
                        <Button variant="ghost" size="sm" className="ssh-host-icon-btn danger" onClick={() => void handleDeleteCred(cred.id)} title="删除"><Trash2 size={13} /></Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

      </main>

      {formMode !== null && (lockedSection ?? activeSection) === "ssh" && (
        <Dialog open={true} onOpenChange={(next) => { if (!next) (handleCancelForm)(); }}>
      <DialogContent className={"ssh-form-modal"} style={{ maxWidth: 590 }}>
        <DialogHeader><DialogTitle className="ssh-form-title"><Server className="ssh-host-glyph" size={35} />{formTitle}</DialogTitle></DialogHeader>
        
          <Form
            form={hostFormApi}
            layout="vertical"
            colon={false}
            requiredMark
            initialValues={form as unknown as Record<string, unknown>}
            onValuesChange={(_, all) => setForm(all as unknown as HostForm)}
            onFinish={(values) => handleSubmit(values)}
          >
            <div className="ssh-form-group">
              <FormItem label="名称" name="name" rules={[{ required: true, whitespace: true, message: "请输入名称" }]}>
                <Input type="text" placeholder="我的服务器" />
              </FormItem>
              <div className="ssh-form-row-2">
                <FormItem label="主机" name="host" className="ssh-form-host" rules={[{ required: true, whitespace: true, message: "请输入主机" }]}>
                  <Input type="text" placeholder="example.com 或 IP" />
                </FormItem>
                <FormItem label="端口" name="port" className="ssh-form-port" normalize={(v) => Number(v) || 22}>
                  <Input type="number" min={1} max={65535} />
                </FormItem>
              </div>
              <div className="ssh-form-row-2 equal">
                <FormItem label="用户名" name="user" rules={[{ required: true, whitespace: true, message: "请输入用户名" }]}>
                  <Input type="text" placeholder="root" />
                </FormItem>
                <FormItem label="分组" name="group">
                  <Input type="text" placeholder="未分组（可输入新分组名）" />
                </FormItem>
              </div>
            </div>

            <div className="ssh-form-group">
              <FormItem label="认证方式" name="authMethod">
                <AuthMethodPicker />
              </FormItem>
              {form.authMethod !== "agent" && (
                <div className="ssh-form-cred-row">
                  <FormItem label="凭据" name="credentialId" className="ssh-form-cred-item">
                    <Select
                      value=""
                      onChange={() => {}}
                      options={[
                        { key: "", label: askPassword ? "连接时输入密码" : "（无，靠 Agent / 默认私钥）" },
                        ...sshCredentials
                          .filter((c) => {
                            if (form.authMethod === "password") return !!c.password;
                            if (form.authMethod === "privateKey") return !!c.privateKeyPath;
                            return true;
                          })
                          .map((c) => ({
                            key: c.id,
                            label: `${c.name}${c.password && c.privateKeyPath ? "（密码+私钥）" : c.password ? "（密码）" : "（私钥）"}`,
                          })),
                      ]}
                    />
                  </FormItem>
                  <Button variant="link" size="sm" type="button" className="ssh-form-cred-manage" onClick={() => setActiveSection("credentials")} title="去凭据 tab 管理">
                    管理
                  </Button>
                </div>
              )}
              {api.isWindows && form.authMethod === "agent" && (
                <div className="ssh-form-hint">优先使用 SSH_AUTH_SOCK，未设置时连接 Windows OpenSSH Agent。</div>
              )}
              {form.authMethod !== "agent" && !form.credentialId && (
                <div className="ssh-form-hint">
                  {askPassword ? "密码只用于本次登录，重新连接时需要再次输入。" : (
                    <>未选择凭据时，{form.authMethod === "auto" ? "将依赖 SSH Agent 或 ~/.ssh/ 默认私钥" : "连接将失败"}。可在「凭据」tab 创建凭据。</>
                  )}
                </div>
              )}
            </div>

            <details className="ssh-form-group" open={!!form.proxyJump}>
              <summary>高级</summary>
              <FormItem label="跳板机" name="proxyJump">
                <Input type="text" placeholder="user@jump-host:port（可选）" />
              </FormItem>
              {form.proxyJump.trim() && (
                <>
                  <FormItem label="跳板认证方式" name="proxyJumpAuthMethod">
                    <Select
                      value=""
                      onChange={() => {}}
                      options={[
                        { key: "auto", label: "自动（推荐）" },
                        { key: "password", label: "密码" },
                        { key: "privateKey", label: "私钥文件" },
                        { key: "agent", label: "SSH Agent" },
                      ]}
                    />
                  </FormItem>
                  {form.proxyJumpAuthMethod !== "agent" && (
                    <div className="ssh-form-cred-row">
                      <FormItem label="跳板凭据" name="proxyJumpCredentialId" className="ssh-form-cred-item">
                        <Select
                          value=""
                          onChange={() => {}}
                          options={[
                            { key: "", label: "（无，靠 Agent / 默认私钥）" },
                            ...sshCredentials
                              .filter((c) => {
                                if (form.proxyJumpAuthMethod === "password") return !!c.password;
                                if (form.proxyJumpAuthMethod === "privateKey") return !!c.privateKeyPath;
                                return true;
                              })
                              .map((c) => ({
                                key: c.id,
                                label: `${c.name}${c.password && c.privateKeyPath ? "（密码+私钥）" : c.password ? "（密码）" : "（私钥）"}`,
                              })),
                          ]}
                        />
                      </FormItem>
                      <Button variant="link" size="sm" type="button" className="ssh-form-cred-manage" onClick={() => setActiveSection("credentials")} title="去凭据 tab 管理">
                        管理
                      </Button>
                    </div>
                  )}
                </>
              )}
            </details>
            <div className="provider-modal-footer">
              <Button variant="outline" type="button" onClick={handleCancelForm}>
                取消
              </Button>
              <Button variant="default" type="submit">
                {submitLabel}
              </Button>
            </div>
          </Form>
        
        
      </DialogContent>
    </Dialog>
      )}

      {showAddGroupModal && (
        <Dialog open={true} onOpenChange={(next) => { if (!next) (cancelAddGroup)(); }}>
      <DialogContent className={"ssh-form-modal"}>
        <DialogHeader><DialogTitle>{"新增分组"}</DialogTitle></DialogHeader>
        
          <Form layout="vertical" colon={false} requiredMark onFinish={() => commitAddGroup()}>
            <FormItem
              label="分组名称"
              name="groupName"
              rules={[{ required: true, whitespace: true, message: "请输入分组名称" }]}
            >
              <Input type="text" autoFocus placeholder="例如：生产环境" onChange={(e) => {
                  setAddGroupName(e.target.value);
                  if (addGroupError) setAddGroupError("");
                }} />
            </FormItem>
            {addGroupError && <div className="ssh-form-hint ssh-form-error">{addGroupError}</div>}
            <div className="provider-modal-footer">
              <Button variant="outline" type="button" onClick={cancelAddGroup}>
                取消
              </Button>
              <Button variant="default" type="submit">
                创建
              </Button>
            </div>
          </Form>
        
        
      </DialogContent>
    </Dialog>
      )}

      {credFormMode !== null && (
        <Dialog open={true} onOpenChange={(next) => { if (!next) (handleCancelCredForm)(); }}>
      <DialogContent className={"ssh-form-modal"} style={{ maxWidth: 590 }}>
        <DialogHeader><DialogTitle className="ssh-form-title"><KeyRound className="ssh-host-glyph" size={35} />{credTitle}</DialogTitle></DialogHeader>
        
          <Form
            form={credFormApi}
            layout="vertical"
            colon={false}
            requiredMark
            initialValues={credForm as unknown as Record<string, unknown>}
            onValuesChange={(_, all) => setCredForm(all as unknown as CredForm)}
            onFinish={(values) => handleSubmitCred(values)}
          >
            <div className="ssh-form-group">
              <span className="ssh-form-group-label">凭据信息</span>
              <FormItem
                label="名称"
                name="name"
                help="密码和私钥路径至少填写一项"
                rules={[
                  { required: true, whitespace: true, message: "请输入名称" },
                  // 库 validator 空值短路，跨字段校验挂在必填字段上才能执行
                  {
                    validator: (_rule, _value) =>
                      credForm.password || credForm.privateKeyPath.trim()
                        ? Promise.resolve()
                        : Promise.reject("密码和私钥路径至少填写一项"),
                  },
                ]}
              >
                <Input type="text" placeholder="例如：公司跳板机密钥" />
              </FormItem>
              <div className="ssh-form-cred-row">
                <FormItem
                  label="密码"
                  name="password"
                  className="ssh-form-cred-item"
                >
                  <Input type={showCredPassword ? "text" : "password"} placeholder="（可选）留空则不使用密码" />
                </FormItem>
                <Button variant="link" size="sm" type="button" className="ssh-form-cred-manage" onClick={() => setShowCredPassword((v) => !v)} title={showCredPassword ? "隐藏" : "显示"}>
                  {showCredPassword ? "隐藏" : "显示"}
                </Button>
              </div>
              <div className="ssh-form-cred-row">
                <FormItem label="私钥路径" name="privateKeyPath" className="ssh-form-cred-item">
                  <Input type="text" placeholder={api.isWindows ? "（可选）如 %USERPROFILE%\\.ssh\\id_ed25519" : "（可选）如 ~/.ssh/id_ed25519"} />
                </FormItem>
                <Button variant="link" size="sm" type="button" className="ssh-form-cred-manage" onClick={handlePickCredKeyFile}>
                  选择
                </Button>
              </div>
              <FormItem label="备注" name="note">
                <Input type="text" placeholder="（可选）" />
              </FormItem>
              <div className="ssh-form-hint">
                一个凭据可同时持有密码和私钥（适配「自动」认证模式）。
              </div>
            </div>
            <div className="provider-modal-footer">
              <Button variant="outline" type="button" onClick={handleCancelCredForm}>
                取消
              </Button>
              <Button variant="default" type="submit">
                {credFormMode === "edit" ? "保存" : "添加"}
              </Button>
            </div>
          </Form>
        
        
      </DialogContent>
    </Dialog>
      )}
      {testPrompt && (
        <Dialog open onOpenChange={open => { if (!open) setTestPrompt(undefined); }}>
          <DialogContent>
            <DialogHeader><DialogTitle>测试 SSH 连接</DialogTitle></DialogHeader>
            <SshKeyForm testing prompt={testPrompt.prompt} cancel={() => setTestPrompt(undefined)}
              submit={answer => {
                setTestPrompt(undefined);
                const host = sshHosts.find(h => h.id === testPrompt.hostId);
                if (host) void handleTestHost(host, answer);
              }} />
          </DialogContent>
        </Dialog>
      )}
      {confirmDialog}
    </div>
  );
}
