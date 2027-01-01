const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Filter before crossing contextBridge: a busy terminal should not copy every
// frame into every mounted tab. Output can precede session creation, so route
// it by tab; session/attempt validation still belongs to the receiver.
function terminalEvents(channel, field = 'sessionId') {
  const groups = new Map();
  const dispatch = (_, payload) => {
    const group = groups.get(payload[field]);
    if (group) for (const callback of [...group]) callback(payload);
  };
  return (callback, id) => {
    if (!id) throw new Error('Missing terminal event target');
    if (!groups.size) ipcRenderer.on(channel, dispatch);
    if (!groups.has(id)) groups.set(id, new Set());
    const group = groups.get(id);
    const receive = payload => callback(payload);
    group.add(receive);
    return () => {
      if (!group.delete(receive)) return;
      if (!group.size) groups.delete(id);
      if (!groups.size) ipcRenderer.removeListener(channel, dispatch);
    };
  };
}

contextBridge.exposeInMainWorld('electronAPI', {
  isWindows: process.platform === 'win32',
  invoke: (channel, ...args) => {
    // Only allow specific IPC channels (security whitelist)
    const allowedChannels = [
      'reapply_window_float',
      'show_main_window',
      'hide_main_window',
      'toggle_click_through',
      'open_settings_window',
      'pi:extensions:pick',
      'pi:extensions:search',
      'pi:extensions:install',
      'pi:memory',
      'open_chat_window',
      'open_chat_with_text',
      'quit_app',
      'resize_main_window',
      'get_shortcut',
      'set_shortcut',
      'get_chat_shortcut',
      'set_chat_shortcut',
      'chat:session:load',
      'chat:session:save',
      'chat:tool-result:read',
      'chat:log:load',
      'chat:topics:list',
      'chat:topics:create',
      'chat:topics:bindTerminal',
      'chat:topics:fork',
      'chat:topics:delete',
      'chat:topics:rename',
      'chat:topics:setActive',
      'chat:topics:updateOrder',
      'chat:list_models',
      'chat:check',
      'settings:sync',
      'open_chat_with_payload',
      'selection:copy',
      'selection:open_url',
      'selection:resize_tip',
      'selection:hide_tip',
      'live2d:list_models',
      'live2d:switch_model',
      'live2d:command',
      'live2d:bubble',
      'live2d:inspect_model',
      'live2d:select_model_dir',
      'live2d:validate_model_path',
      'live2d:is_hidden',
      'selection:check_accessibility',
      'selection:prompt_accessibility',
      'selection:retry_hook',
      'file:select',
      'file:read',
      'file:stat_path',
      'file:open_path',
      'terminal:local-files:list',
      'terminal:local-files:reveal',
      'file:save_temp',
      'screenshot:capture',
      'screenshot:capture_to_chat',
      'screenshot:copy_text',
      ...(process.platform === 'win32' ? [] : ['pty:create', 'pty:input', 'pty:resize', 'pty:kill', 'pty:busy']),
      'terminal:context:reply',
      'terminal:command:state',
      'terminal:command:takeover',
      'terminal:diagnosis:prepare',
      'terminal:diagnosis:stage',
      'terminal:diagnosis:verification',
  'terminal:command:incident',
  'terminal:diagnosis:generate',
  'terminal:diagnosis:plan',
  'terminal:diagnosis:report',
  'terminal:diagnosis:case',
      'chat:reference:prepare',
      'terminal:command:read',
      'terminal:command:insert',
      'terminal:command:edit',
      'terminal:command:service',
      'terminal:command:library',
      'terminal:command:suggest',
      'terminal:command:suggest_cancel',
      'resource:inspect',
      'ssh:create',
      'ssh:input',
      'ssh:resize',
      'sftp:editor:open', 'sftp:editor:save', 'sftp:editor:dirty', 'sftp:editor:close', 'sftp:editor:suggest', 'sftp:editor:cancel',
      ...(process.platform === 'win32' ? ['sftp:reveal'] : []),
      'sftp:access', 'sftp:list', 'sftp:delete', 'sftp:upload', 'sftp:download', 'sftp:cancel', 'sftp:retry', 'sftp:resolve', 'sftp:transfers',
      'ssh:kill',
      'ssh:busy',
      'ssh:forward',
      'ssh:resources',
      'ssh:test',
      'ssh:import_configs',
      'agent:abort',
      'ai:stream_open',
      'ai:stream_enqueue',
      'ai:stream_withdraw',
      'ai:stream_inputs',
      'ai:stream_inputs_clear',
      'ai:stream_attach',
      'ai:stream_detach',
      'ai:stream_abort',
      'ai:tool:allow_for_task',
      'ai:terminal:clear_sudo',
      'agent:tool:cancel',
      'agent:tool:approve',
      'agent:tool:answer',
      'agent:skills:scan',
      'agent:skills:open_dir',
      'agent:skills:remove',
      'agent:skills:import_directory',
      'mcp:servers:list',
      'mcp:servers:save',
      'mcp:servers:delete',
      'mcp:servers:instructions',
      'mcp:servers:tools',
      'mcp:servers:prompts',
      'mcp:servers:resources',
      'mcp:servers:import_json',
      'mcp:servers:pick_directory',
      'mcp:servers:test',
      'mcp:servers:restart',
      'mcp:servers:stop',
      'mcp:servers:status',
      'mcp:servers:logs',
      'agent:avatar:select',
      'agent:avatar:resolve',
      'agent:avatar:clear_image',
      'decision-model:test',
      'model:test',
      'websearch:test',
      'browser:open',
      'browser:register',
      'browser:ui',
      'knowledge:list_bases',
      'knowledge:list_directories',
      'knowledge:list_notes',
      'knowledge:select_vaults',
      'knowledge:update_base',
      'knowledge:delete_base',
      'knowledge:rebuild_all',
      'knowledge:search',
      'knowledge:read_item',
      'knowledge:resolve_link',
      'knowledge:open_file',
      'knowledge:open_vault',
      'chat:topics:updateMeta',
      'update:get_status',
      ...(process.platform === 'win32' ? ['update:check'] : []),
      'update:install',
      'chat:window:get_bounds',
      'chat:window:ensure_width',
    ];

    if (allowedChannels.includes(channel)) {
      return ipcRenderer.invoke(channel, ...args);
    }
    throw new Error(`IPC channel not allowed: ${channel}`);
  },

  // Window management APIs
  windowGetSize: () => ipcRenderer.invoke('window:get_size'),
  windowSetSize: (width, height) => ipcRenderer.invoke('window:set_size', { width, height }),
  windowGetPosition: () => ipcRenderer.invoke('window:get_position'),
  windowSetPosition: (x, y) => ipcRenderer.invoke('window:set_position', { x, y }),
  screenGetCursorPoint: () => ipcRenderer.invoke('screen:get_cursor_point'),

  selectSftpFiles: ({tabId, sessionId, grant, directory}, files) => ipcRenderer.invoke('sftp:select', {
    tabId, sessionId, grant, directory, paths: files?.map(file => webUtils.getPathForFile(file)),
  }),
  onSshForwardChanged: terminalEvents('ssh:forward:changed'),
  onSftpRevoked: terminalEvents('sftp:revoked'),
  onSftpProgress: terminalEvents('sftp:progress'),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },

  // Event listeners
  onChatPrefill: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('chat:prefill', listener);
    return () => ipcRenderer.removeListener('chat:prefill', listener);
  },

  onChatNavigate: (callback) => {
    const listener = (_event, view) => callback(view);
    ipcRenderer.on('chat:navigate', listener);
    return () => ipcRenderer.removeListener('chat:navigate', listener);
  },

  onPiMemoryUpdated: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('pi:memory:updated', listener);
    return () => ipcRenderer.removeListener('pi:memory:updated', listener);
  },
  onSettingsUpdated: (callback) => {
    const listener = (_event, settings) => callback(settings);
    ipcRenderer.on('settings:updated', listener);
    return () => ipcRenderer.removeListener('settings:updated', listener);
  },

  onChatWindowFullscreenChanged: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('chat:window:fullscreen_changed', listener);
    return () => ipcRenderer.removeListener('chat:window:fullscreen_changed', listener);
  },

  onChatWindowMaximizedChanged: (callback) => {
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('chat:window:maximized_changed', listener);
    return () => ipcRenderer.removeListener('chat:window:maximized_changed', listener);
  },

  onMainWindowLayoutChanged: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('main-window:layout-changed', listener);
    return () => ipcRenderer.removeListener('main-window:layout-changed', listener);
  },

  onMainWindowVisibilityChanged: (callback) => {
    const listener = (_event, visible) => callback(visible);
    ipcRenderer.on('main-window:visibility-changed', listener);
    return () => ipcRenderer.removeListener('main-window:visibility-changed', listener);
  },

  // Load settings from disk synchronously (used as localStorage fallback on startup)
  loadSettingsFromDisk: () => ipcRenderer.sendSync('settings:load:sync'),

  // Shortcut management
  getShortcut: () => ipcRenderer.invoke('get_shortcut'),
  setShortcut: (shortcut) => ipcRenderer.invoke('set_shortcut', shortcut),
  getChatShortcut: () => ipcRenderer.invoke('get_chat_shortcut'),
  setChatShortcut: (shortcut) => ipcRenderer.invoke('set_chat_shortcut', shortcut),

  // Live2D commands pushed from main process
  onLive2DCommand: (callback) => {
    const listener = (_event, cmd) => callback(cmd);
    ipcRenderer.on('live2d:command', listener);
    return () => ipcRenderer.removeListener('live2d:command', listener);
  },

  onLive2DBubble: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('live2d:bubble', listener);
    return () => ipcRenderer.removeListener('live2d:bubble', listener);
  },

  onSelectionTipText: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('selection:tip_text', listener);
    return () => ipcRenderer.removeListener('selection:tip_text', listener);
  },

  // Model switch pushed from main process (tray menu)
  onSwitchModel: (callback) => {
    const listener = (_event, modelPath) => callback(modelPath);
    ipcRenderer.on('live2d:switch_model', listener);
    return () => ipcRenderer.removeListener('live2d:switch_model', listener);
  },

  // Chat streaming events from main process
  onChatStreamChunk: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('chat:stream:chunk', listener);
    return () => ipcRenderer.removeListener('chat:stream:chunk', listener);
  },
  onChatStreamDone: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('chat:stream:done', listener);
    return () => ipcRenderer.removeListener('chat:stream:done', listener);
  },
  onChatStreamError: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('chat:stream:error', listener);
    return () => ipcRenderer.removeListener('chat:stream:error', listener);
  },
  onChatStreamCitations: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('chat:stream:citations', listener);
    return () => ipcRenderer.removeListener('chat:stream:citations', listener);
  },
  onKnowledgeUpdated: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('knowledge:updated', listener);
    return () => ipcRenderer.removeListener('knowledge:updated', listener);
  },
  onChatStreamKnowledgeError: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('chat:stream:knowledge_error', listener);
    return () => ipcRenderer.removeListener('chat:stream:knowledge_error', listener);
  },

  onAgentStreamTool: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('agent:stream:tool', listener);
    return () => ipcRenderer.removeListener('agent:stream:tool', listener);
  },

  onAgentInputUpdated: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('agent:input:updated', listener);
    return () => ipcRenderer.removeListener('agent:input:updated', listener);
  },
  onDiagnosisUpdated: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('terminal:diagnosis:updated', listener);
    return () => ipcRenderer.removeListener('terminal:diagnosis:updated', listener);
  },
  onTerminalCommandChanged: terminalEvents('terminal:command:changed'),
  onTerminalContextRequest: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('terminal:context:request', listener);
    return () => ipcRenderer.removeListener('terminal:context:request', listener);
  },
  onAgentTaskAuto: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('agent:stream:task_auto', listener);
    return () => ipcRenderer.removeListener('agent:stream:task_auto', listener);
  },
  onAgentStreamInput: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('agent:stream:input', listener);
    return () => ipcRenderer.removeListener('agent:stream:input', listener);
  },
  onAiStreamChunk: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('ai:stream:chunk', listener);
    return () => ipcRenderer.removeListener('ai:stream:chunk', listener);
  },
  onAiStreamDone: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('ai:stream:done', listener);
    return () => ipcRenderer.removeListener('ai:stream:done', listener);
  },
  onAiStreamError: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('ai:stream:error', listener);
    return () => ipcRenderer.removeListener('ai:stream:error', listener);
  },

  // PTY events from main process
  onPtyOutput: terminalEvents('pty:output', 'tabId'),
  onPtyExit: terminalEvents('pty:exit', 'tabId'),

  // SSH events from main process
  onSshOutput: terminalEvents('ssh:output', 'tabId'),
  onSshExit: terminalEvents('ssh:exit', 'tabId'),

  // MCP runtime events from main process
  onMcpStatusChanged: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('mcp:servers:status_changed', listener);
    return () => ipcRenderer.removeListener('mcp:servers:status_changed', listener);
  },
  onMcpLog: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('mcp:servers:log', listener);
    return () => ipcRenderer.removeListener('mcp:servers:log', listener);
  },
  onMcpToolsChanged: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('mcp:servers:tools_changed', listener);
    return () => ipcRenderer.removeListener('mcp:servers:tools_changed', listener);
  },
  onMcpToolProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('mcp:tool:progress', listener);
    return () => ipcRenderer.removeListener('mcp:tool:progress', listener);
  },

  onBrowserState: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('browser:state', listener);
    return () => ipcRenderer.removeListener('browser:state', listener);
  },
  onBrowserResume: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('browser:resume', listener);
    return () => ipcRenderer.removeListener('browser:resume', listener);
  },
  onBrowserPaneOpen: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('browser:pane:open', listener);
    return () => ipcRenderer.removeListener('browser:pane:open', listener);
  },
  onUpdateStatus: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('update:status', listener);
    return () => ipcRenderer.removeListener('update:status', listener);
  },
});
