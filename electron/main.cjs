// 退出时 stdout/stderr 管道会先于 pending async 回调关闭（如 tip window 的
// loadTipContent reject），写 console 会抛 EPIPE 并升级成 uncaughtException。
// 静音这类 EPIPE，避免退出竞态报错。其他错误照常抛出。
for (const _s of [process.stdout, process.stderr]) {
  _s?.on?.('error', (_err) => {
    if (_err?.code === 'EPIPE') return;
    throw _err;
  });
}
const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, screen, globalShortcut, clipboard, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const isWindows = process.platform === 'win32';
const windowsShortcuts = isWindows ? require('./windowsShortcuts.cjs') : null;
const windowsDisplays = isWindows ? require('./windowsDisplays.cjs') : null;
const [smallestModelWindow] = require('./live2dDisplay.json').windowSizes;

/** Dev + DMG share one settings dir (matches package.json name). Must run before app.ready. */
const USER_DATA_DIR = path.join(app.getPath('appData'), 'desktop-fairy');
app.setPath('userData', USER_DATA_DIR);
if (isWindows) {
  app.setAppUserModelId('com.desktop.fairy');
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
}

const selectionService = require('./selectionService.cjs');
const chatShortcutService = require('./chatShortcutService.cjs');
const tipWindow = require('./tipWindow.cjs');
const { isOverlayElevated } = require('./tipWindowMacPolicy.cjs');
const { registerFileHandlers } = require('./fileService.cjs');
const { registerKnowledgeHandlers } = require('./knowledge/vaultService.cjs');
const { prependSystemDate } = require('./systemDate.cjs');
const { registerScreenshotHandlers, captureRegion, screenshotCopyText, isOcrAvailable } = require('./screenshotService.cjs');
const {
  registerLive2DSchemes,
  registerLive2DProtocol,
  registerLive2DHandlers,
  pushLive2DBubble,
} = require('./live2dService.cjs');
const { registerChatSessionHandlers } = require('./chatSessionService.cjs');
const { classifyCatalog } = require('./modelKind.cjs');
const { registerPtyHandlers, killAllSessions, killSessionsForSender } = require('./ptyService.cjs');
const { registerSshHandlers, killAllSshSessions, killSshSessionsForSender, configureSshHostVerifier } = require('./sshService.cjs');
const { registerAgentSkillHandlers } = require('./agentSkillService.cjs');
const { registerDecisionModelHandlers } = require('./decisionModelService.cjs');
const { registerAgentHandlers } = require('./agentService.cjs');
const { registerAiStreamHandlers, abortAllAiStreams, manager: aiStreamManager } = require('./aiStreamService.cjs');
const { abortRequestApprovals } = require('./agentToolApproval.cjs');
const { createHostConversationService } = require('./hostConversationService.cjs');
const {
  registerToolAbortHandlers,
  clearAllToolAborts,
} = require('./agentToolAbort.cjs');
const { registerToolApprovalHandlers } = require('./agentToolApproval.cjs');
const { registerMcpServerHandlers } = require('./mcpServerService.cjs');
const { registerMcpRuntimeHandlers, disposeAll: disposeAllMcpClients } = require('./mcpRuntimeService.cjs');
const { registerAgentAvatarHandlers } = require('./agentAvatarService.cjs');
const { installBuiltinSkills } = require('./builtinSkills.cjs');
const {
  resolveStartupModelPosition,
  resolveChatWindowPosition,
  presentChatWindow,
  hideChatWindow,
  attachChatToAllSpaces,
  detachChatFromAllSpaces,
} = require('./chatWindowPosition.cjs');
const {
  DEFAULT_CHAT_BOUNDS,
  readChatBounds,
  writeChatBounds,
  clampChatBounds,
} = require('./chatWindowBounds.cjs');
const { installChatRendererRecovery } = require('./chatRendererRecovery.cjs');
const {
  attachWindowOpenHandler,
  registerBrowserHandlers,
} = require('./browserService.cjs');
const { readSettings, writeSettings, migrateSettingsSecrets, redactSettings } = require('./settingsStorage.cjs');
const { persistSettingsSync } = require('./settingsSync.cjs');
const settingsSnapshot = require('./settingsSnapshot.cjs');
const { registerUpdateHandlers } = require('./updateService.cjs');

registerLive2DSchemes();

// Dev server URL (Vite)
const DEV_SERVER_URL = 'http://localhost:15173';
// Production: load from built files
const PROD_INDEX_PATH = path.join(__dirname, '../dist/index.html');

const isDev = !app.isPackaged;

const shouldOpenDevTools = () =>
  isDev && process.env.ELECTRON_OPEN_DEVTOOLS === '1';

const getDevToolsMode = () => {
  const mode = process.env.ELECTRON_DEVTOOLS_MODE || 'detach';
  return ['detach', 'right', 'bottom', 'undocked'].includes(mode) ? mode : 'detach';
};

const openDevToolsForWindow = (win) => {
  if (!win || win.isDestroyed() || !shouldOpenDevTools()) return;
  if (win.webContents.isDevToolsOpened()) return;
  win.webContents.openDevTools({ mode: getDevToolsMode() });
};

// Scan public/models for model subdirectories
const MODELS_DIR = isDev
  ? path.join(__dirname, '../public/models')
  : path.join(__dirname, '../dist/models');

const PUBLIC_ROOT = isDev
  ? path.join(__dirname, '../public')
  : path.join(__dirname, '../dist');

let mainWindow = null;
let chatWindow = null;
let tray = null;
let isQuitting = false;
let currentShortcut = windowsShortcuts?.defaults.selectionShortcut || 'Command+Shift+C'; // mirrored for get_shortcut IPC
let currentChatShortcut = windowsShortcuts?.defaults.chatShortcut || 'Command+R'; // mirrored for get_chat_shortcut IPC
let modelHiddenByUser; // initialized after the disk helpers below

const selectionDeps = () => ({
  loadURL,
  isDev,
});

const chatShortcutDeps = () => ({
  toggle: () => togglePresence(),
});

const applySelectionSettings = (settings) => {
  const result = selectionService.applySelectionSettings(settings, selectionDeps());
  if (settings?.selectionShortcut && (!isWindows || result.shortcutRegistered)) {
    currentShortcut = settings.selectionShortcut;
  }
  return result;
};

const applyChatShortcutSettings = (settings) => {
  const ok = chatShortcutService.applyChatShortcutSettings(settings, chatShortcutDeps());
  if (settings?.chatShortcut && (!isWindows || ok)) {
    currentChatShortcut = settings.chatShortcut;
  }
  return ok;
};

const SETTINGS_PATH = () => path.join(app.getPath('userData'), 'da_settings.json');
const { piChatPath } = require('./ai/piChatPaths.cjs');
const CHAT_SESSION_PATH = () => piChatPath('chat.json');
const CHAT_TOPICS_INDEX_PATH = () => piChatPath('topics.json');
const CHAT_SESSIONS_DIR = () => piChatPath('views');
const CHAT_TOOL_RESULTS_DIR = () => piChatPath('tool-results');
const CHAT_LOGS_DIR = () => piChatPath('logs');
const MODEL_HIDDEN_PATH = () => path.join(app.getPath('userData'), 'da_model_hidden.json');
const CHAT_BOUNDS_PATH = () => path.join(app.getPath('userData'), 'da_chat_window.json');
const readModelHiddenFromDisk = () => {
  try {
    return JSON.parse(fs.readFileSync(MODEL_HIDDEN_PATH(), 'utf8')).hidden === true;
  } catch {
    return false;
  }
};
modelHiddenByUser = readModelHiddenFromDisk();
const writeModelHiddenToDisk = (hidden) => {
  try {
    fs.writeFileSync(MODEL_HIDDEN_PATH(), JSON.stringify({ hidden }));
  } catch (e) {
    console.warn('[main] failed to persist model hidden state:', e);
  }
};
const loadSettingsFromDisk = () => {
  try {
    return readSettings(SETTINGS_PATH());
  } catch {
    return null;
  }
};

/** Startup defaults — keep in sync with src/shared/settings.ts DEFAULT_SETTINGS */
const DEFAULT_SELECTION_SETTINGS = {
  selectionEnabled: true,
  selectionTriggerMode: 'shortcut',
  selectionShortcut: 'Command+Shift+C',
  selectionMaxLength: 500,
  chatShortcut: 'Command+R',
  ...windowsShortcuts?.defaults,
};

const resolveStartupSettings = () => {
  const settings = { ...DEFAULT_SELECTION_SETTINGS, ...(loadSettingsFromDisk() || {}) };
  return isWindows ? windowsShortcuts.normalizeShortcuts(settings) : settings;
};

// Seed main-process snapshot so early sends resolve without waiting for renderer sync.
// backfillBuiltinAgents guarantees the always-present builtin agents exist —
// a stale disk file missing them must not break early stream resolution.
let startupMigrationError;


const TRAY_GUID = 'c9adcbe4-8ce9-538a-88c3-ca2306a76eac';

const getTrayIcon = () => {
  if (process.platform === 'darwin') {
    // A 16pt template (+ @2x representation) needs less menu-bar space than an emoji title.
    const icon = nativeImage.createFromPath(path.join(PUBLIC_ROOT, 'trayIconTemplate.png'));
    if (!icon.isEmpty()) icon.setTemplateImage(true);
    return icon;
  }

  if (isWindows) {
    const icon = nativeImage.createFromPath(path.join(PUBLIC_ROOT, 'favicon.png'));
    if (!icon.isEmpty()) return icon.resize({ width: 16, height: 16 });
  }
  const legacyPath = path.join(PUBLIC_ROOT, 'trayTemplate.png');
  const legacy = nativeImage.createFromPath(legacyPath);
  if (!legacy.isEmpty()) return legacy.resize({ width: 22, height: 22 });

  return nativeImage.createEmpty();
};

/** Hide Dock after Tray is registered (menu-bar-only app). */
const hideMacDock = () => {
  if (process.platform !== 'darwin') return;
  // Keep regular activation while selection tip floats over external apps.
  if (isOverlayElevated() || tipWindow.isVisible()) return;
  app.setActivationPolicy('accessory');
  if (app.dock?.hide) app.dock.hide();
};

const showWorkspace = (screen, mainWindow, chatWindow, refPoint, options = {}) => {
  if (isWindows) {
    if (chatWindow.isMinimized()) chatWindow.restore();
    chatWindow.show();
    chatWindow.focus();
    return;
  }
  presentChatWindow(screen, mainWindow, chatWindow, refPoint, {
    ...options,
    showMain: !modelHiddenByUser,
  });
  hideMacDock();
};

const dismissChatWindow = (win) => {
  hideChatWindow(win);
  hideMacDock();
};

const destroyTray = () => {
  if (tray && !tray.isDestroyed()) {
    tray.removeAllListeners();
    tray.destroy();
  }
  tray = null;
};

let trayRefreshTimer = null;
const scheduleTrayRefresh = () => {
  if (process.platform !== 'darwin') return;
  if (trayRefreshTimer) clearTimeout(trayRefreshTimer);
  trayRefreshTimer = setTimeout(() => {
    trayRefreshTimer = null;
    setupTray();
    hideMacDock();
  }, 250);
};

// macOS: make window float above all spaces and all other windows.
const floatWindowOnAllSpaces = (win) => {
  if (process.platform === 'darwin') {
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
};

const observeDevRenderer = (win, name) => {
  const contents = win.webContents;
  const prefix = `[renderer:${name}:${contents.id}]`;
  contents.on('render-process-gone', (_event, { reason, exitCode }) => {
    console.error(prefix, 'process gone', { reason, exitCode });
  });
  contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) console.error(prefix, 'load failed', { code, description });
  });
  win.on('unresponsive', () => console.error(prefix, 'unresponsive'));
  win.on('responsive', () => console.warn(prefix, 'responsive again'));
  contents.on('console-message', ({ level, message, sourceId, lineNumber }) => {
    if (level !== 'error' || (!sourceId?.startsWith(`${DEV_SERVER_URL}/`) && !message.startsWith('[ErrorBoundary]'))) return;
    console.error(prefix, `${sourceId?.split('?')[0] || 'app'}:${lineNumber}`, message.slice(0, 2000));
  });
};

const loadURL = (win, queryString = '') => {
  const query = queryString
    ? queryString.startsWith('?')
      ? queryString
      : `?${queryString}`
    : '';
  if (isDev) {
    observeDevRenderer(win, new URLSearchParams(query).get('window') || 'pet');
    win.loadURL(`${DEV_SERVER_URL}/index.html${query}`);
  } else {
    win.loadFile(PROD_INDEX_PATH, {
      query: queryString ? Object.fromEntries(new URLSearchParams(queryString)) : {},
    });
  }
};

const navigateChatWindow = (win, view = 'chat') => {
  if (!win || win.isDestroyed()) return;
  const send = () => win.webContents.send('chat:navigate', view);
  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', send);
  } else {
    send();
  }
};

const getSelectionChatAnchor = () => {
  const bounds = tipWindow.getBounds();
  if (bounds) {
    return {
      x: bounds.x + bounds.width / 2,
      y: bounds.y + bounds.height / 2,
    };
  }
  return screen.getCursorScreenPoint();
};

const isTipWebContents = (webContents) => {
  if (!webContents || webContents.isDestroyed()) return false;
  try {
    const url = new URL(webContents.getURL());
    return url.searchParams.get('window') === 'tip';
  } catch {
    return false;
  }
};

const createChatWindow = (options = {}) => {
  const {
    view = null,
    refPoint = screen.getCursorScreenPoint(),
    anchor = 'main',
  } = options;
  const positionOptions = { anchor };

  if (chatWindow && !chatWindow.isDestroyed()) {
    showWorkspace(screen, mainWindow, chatWindow, refPoint, positionOptions);
    if (view) navigateChatWindow(chatWindow, view);
    return chatWindow;
  }

  const savedBounds = readChatBounds(fs, CHAT_BOUNDS_PATH());
  const initialSize = savedBounds || DEFAULT_CHAT_BOUNDS;
  const initialPos = savedBounds && Number.isFinite(savedBounds.x) && Number.isFinite(savedBounds.y)
    ? savedBounds
    : resolveChatWindowPosition(
      screen,
      mainWindow,
      null,
      refPoint,
      positionOptions
    );

  const bounds = isWindows
    ? clampChatBounds(
        { ...initialSize, x: initialPos.x, y: initialPos.y },
        windowsDisplays.workAreaFor(screen, { ...initialSize, x: initialPos.x, y: initialPos.y }),
      )
    : { ...initialSize, x: initialPos.x, y: initialPos.y };

  chatWindow = new BrowserWindow({
    title: isWindows ? 'DesktopFairy' : ' ',
    ...bounds,
    minWidth: 640,
    minHeight: 520,
    resizable: true,
    fullscreenable: false,
    center: false,
    show: false,
    skipTaskbar: !isWindows,
    autoHideMenuBar: true,
    backgroundColor: '#f5f8e0',
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: '#f5f8e0',
            symbolColor: 'rgba(74, 54, 32, 0.75)',
            height: 44,
          },
          trafficLightPosition: { x: 14, y: 13 },
        }
      : { frame: isWindows }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      webviewTag: true,
    },
  });

  const viewSuffix =
    view === 'settings'
      ? 'view=settings'
      : view === 'terminal'
        ? 'view=terminal'
        : '';
  const query = viewSuffix ? `?window=chat&${viewSuffix}` : '?window=chat';
  const contents = chatWindow.webContents;
  installChatRendererRecovery(contents, () => isQuitting, () => {
    aiStreamManager.detachWindow(contents);
    killSessionsForSender(contents);
    killSshSessionsForSender(contents);
  });
  loadURL(chatWindow, query);
  openDevToolsForWindow(chatWindow);

  chatWindow.once('ready-to-show', () => {
    if (!chatWindow || chatWindow.isDestroyed()) return;
    showWorkspace(screen, mainWindow, chatWindow, refPoint, positionOptions);
  });

  chatWindow.on('close', (e) => {
    if (!isQuitting) {
      // When in native fullscreen on macOS, intercepting close can deadlock the
      // window manager. Let the first close exit fullscreen; the next close hides.
      if (!chatWindow.isFullScreen()) {
        e.preventDefault();
        dismissChatWindow(chatWindow);
      }
    }
  });

  chatWindow.on('hide', () => {
    hideMacDock();
  });

  // Sync fullscreen/maximized state to renderer so the custom title bar can
  // adjust its traffic-light padding (same pattern as cherry-studio).
  chatWindow.on('enter-full-screen', () => {
    if (chatWindow.isDestroyed()) return;
    detachChatFromAllSpaces(chatWindow);
    chatWindow.webContents.send('chat:window:fullscreen_changed', true);
  });

  chatWindow.on('leave-full-screen', () => {
    if (chatWindow.isDestroyed()) return;
    attachChatToAllSpaces(chatWindow);
    chatWindow.webContents.send('chat:window:fullscreen_changed', false);
  });

  chatWindow.on('maximize', () => {
    if (chatWindow.isDestroyed()) return;
    chatWindow.webContents.send('chat:window:maximized_changed', true);
  });

  chatWindow.on('unmaximize', () => {
    if (chatWindow.isDestroyed()) return;
    chatWindow.webContents.send('chat:window:maximized_changed', false);
  });

  // Minimizing from fullscreen/maximized can deadlock on macOS panel windows.
  // Drop out of fullscreen first, then minimize.
  chatWindow.on('minimize', () => {
    if (chatWindow.isDestroyed()) return;
    if (chatWindow.isFullScreen()) {
      chatWindow.setFullScreen(false);
    }
  });

  let chatBoundsTimer = null;
  const persistChatBounds = () => {
    if (!chatWindow || chatWindow.isDestroyed() || chatWindow.isFullScreen() || chatWindow.isMaximized()) return;
    if (chatBoundsTimer) clearTimeout(chatBoundsTimer);
    chatBoundsTimer = setTimeout(() => {
      if (!chatWindow || chatWindow.isDestroyed()) return;
      if (isWindows && (chatWindow.isMinimized() || chatWindow.isMaximized())) return;
      try {
        writeChatBounds(fs, CHAT_BOUNDS_PATH(), isWindows ? windowsDisplays.logicalBounds(chatWindow) : chatWindow.getBounds());
      } catch {
        /* disk unavailable */
      }
    }, 250);
  };
  if (isWindows) {
    const refit = () => windowsDisplays.fitWindow(screen, chatWindow);
    refit();
    chatWindow.on('restore', refit);
    chatWindow.on('unmaximize', refit);
  }
  chatWindow.on('resize', persistChatBounds);
  chatWindow.on('move', persistChatBounds);

  chatWindow.on('closed', () => {
    chatWindow = null;
  });

  return chatWindow;
};

const getScreenshotWindows = () => [mainWindow, chatWindow];

const SPEECH_BUBBLE_COPY_OK = '已帮主人复制~';
const SPEECH_BUBBLE_COPY_FAIL = '没有可以复制的东西呢～';

function deliverLive2DBubble(text) {
  pushLive2DBubble(
    () => mainWindow,
    { text: String(text || ''), source: 'system' },
    { showWindow: true, delayMs: 300 }
  );
}

function notifyScreenshotCopyBubble(success) {
  deliverLive2DBubble(success ? SPEECH_BUBBLE_COPY_OK : SPEECH_BUBBLE_COPY_FAIL);
}

const sendChatPrefill = (payload, options = {}) => {
  const fromSelection = options.fromSelection === true;
  const win = createChatWindow({
    view: 'chat',
    anchor: fromSelection ? 'cursor' : 'main',
    refPoint: fromSelection ? getSelectionChatAnchor() : screen.getCursorScreenPoint(),
  });
  const data = payload || { text: '', autoSend: false };
  const send = () => win.webContents.send('chat:prefill', data);
  if (win.webContents.isLoading()) {
    win.webContents.once('dom-ready', send);
  } else {
    send();
  }
};

async function screenshotToChat() {
  const attachment = await captureRegion(getScreenshotWindows);
  if (!isWindows && chatWindow && !chatWindow.isDestroyed() && chatWindow.isVisible()) {
    showWorkspace(screen, mainWindow, chatWindow, screen.getCursorScreenPoint());
  }
  if (!attachment) return null;
  sendChatPrefill({ attachments: [attachment] });
  return attachment;
}

async function screenshotCopyTextHandler() {
  try {
    const text = await screenshotCopyText(getScreenshotWindows);
    if (!isWindows || text !== null) notifyScreenshotCopyBubble(!!text);
  } catch (e) {
    console.error('[screenshot:copy_text]', e);
    if (isWindows) dialog.showErrorBox('截图复制', e.message);
    else notifyScreenshotCopyBubble(false);
  }
}

const screenshotMenuItems = () => {
  const items = [];
  if ((isWindows || process.platform === 'darwin') && isOcrAvailable()) {
    items.push({ label: '截图复制', click: screenshotCopyTextHandler });
  }
  items.push({
    label: '截图询问',
    click: () => {
      screenshotToChat().catch((e) => {
        console.error('[screenshot]', e);
        if (isWindows) dialog.showErrorBox('截图询问', '无法获取屏幕图像，请检查屏幕捕获权限');
      });
    },
  });
  return items;
};

const syncMainWindowVisibility = (visible) => {
  refreshMenus(visible);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('main-window:visibility-changed', visible);
  }
};

const createMainWindow = (showWhenReady = !modelHiddenByUser) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return mainWindow;
  }

  const { windowWidth, windowHeight } = settingsSnapshot.getSnapshot() || {};
  mainWindow = new BrowserWindow({
    title: 'DesktopFairy',
    width: Number.isInteger(windowWidth) && windowWidth >= smallestModelWindow.width
      ? windowWidth : smallestModelWindow.width,
    height: Number.isInteger(windowHeight) && windowHeight >= smallestModelWindow.height
      ? windowHeight : smallestModelWindow.height,
    frame: false,
    transparent: true,
    alwaysOnTop: isWindows,
    ...(isWindows && { skipTaskbar: true }),
    resizable: false,
    fullscreenable: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: true,
    },
  });

  if (process.platform === 'darwin') {
    floatWindowOnAllSpaces(mainWindow);
  }

  mainWindow.once('ready-to-show', () => {
    // The workspace may have already shown the model and taken focus.
    if (showWhenReady && !mainWindow.isVisible()) showMainWindow();
  });

  // Restart the native hook after the renderer loads to pick up Accessibility grants.
  if (!isWindows) mainWindow.webContents.once('did-finish-load', () => {
    selectionService.reinitAfterAccessibilityGrant(resolveStartupSettings(), selectionDeps());
  });

  // Window close = hide (not quit)
  mainWindow.on('close', (e) => {
    e.preventDefault();
    mainWindow.hide();
  });

  // Rebuild menus when visibility changes
  mainWindow.on('show', () => syncMainWindowVisibility(true));
  mainWindow.on('hide', () => syncMainWindowVisibility(false));

  // Re-assert float behavior after macOS Space moves or focus changes
  mainWindow.on('moved', () => {
    if (process.platform === 'darwin' && !mainWindow.isFullScreen()) {
      floatWindowOnAllSpaces(mainWindow);
    }
  });
  mainWindow.on('focus', () => {
    if (process.platform === 'darwin' && !mainWindow.isFullScreen()) {
      floatWindowOnAllSpaces(mainWindow);
      hideMacDock();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  loadURL(mainWindow);
  openDevToolsForWindow(mainWindow);
  return mainWindow;
};

const showMainWindow = () => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow(true);
    return;
  }
  if (isWindows) windowsDisplays.fitWindow(screen, mainWindow, true);
  mainWindow.show();
  mainWindow.focus();
  // macOS can make the floating window visible without emitting `show`.
  syncMainWindowVisibility(mainWindow.isVisible());
};

// Tip window lifecycle is managed by electron/tipWindow.cjs (via selectionService)

// ── IPC handlers ──────────────────────────────────────────────────────────────

const setupIPC = () => {
  // Synchronous settings load — used by renderer as localStorage fallback
  ipcMain.on('settings:load:sync', (event) => {
    try {
      event.returnValue = JSON.stringify(readSettings(SETTINGS_PATH()));
    } catch {
      event.returnValue = null;
    }
  });

  ipcMain.handle('reapply_window_float', async () => {
    if (isWindows) return windowsDisplays.fitWindow(screen, mainWindow, true);
    if (mainWindow && !mainWindow.isDestroyed() && process.platform === 'darwin' && !mainWindow.isFullScreen()) {
      floatWindowOnAllSpaces(mainWindow);
    }
  });

  ipcMain.handle('show_main_window', async () => {
    showMainWindow();
  });

  ipcMain.handle('hide_main_window', async () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.hide();
      syncMainWindowVisibility(false);
    }
  });

  ipcMain.handle('live2d:is_hidden', async () => Boolean(modelHiddenByUser));

  ipcMain.handle('chat:window:get_bounds', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return null;
    return win.getBounds();
  });

  ipcMain.handle('chat:window:ensure_width', async (event, { width } = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || win.isFullScreen() || win.isMaximized()) return null;
    const bounds = win.getBounds();
    const needed = Math.max(640, Math.round(Number(width) || 0));
    if (bounds.width >= needed) return bounds;
    const display = screen.getDisplayMatching(bounds);
    const next = clampChatBounds(
      { ...bounds, width: needed },
      display.workArea,
    );
    win.setBounds(next);
    if (isWindows) windowsDisplays.fitWindow(screen, win);
    return win.getBounds();
  });

  ipcMain.handle('toggle_click_through', async (_event, enabled) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setIgnoreMouseEvents(enabled);
    }
  });

  ipcMain.handle('open_settings_window', async () => {
    createChatWindow({ view: 'settings' });
  });
  ipcMain.handle('pi:extensions:pick', async (_event, kind) => {
    const result = await dialog.showOpenDialog({
      title: '选择本地 Pi 插件或包',
      properties: isWindows ? [kind === 'directory' ? 'openDirectory' : 'openFile'] : ['openFile', 'openDirectory'],
      filters: [{ name: 'Pi 插件', extensions: ['js', 'mjs', 'ts'] }],
    });
    return result.canceled ? null : result.filePaths[0];
  });
  require('./ai/piPackageService.cjs').registerPiPackageHandlers(ipcMain, {
    getChatWindow: () => chatWindow,
    getPackagesDir: () => require('./ai/piChatPaths.cjs').piChatPath('extension-packages'),
  });
  ipcMain.handle('open_chat_window', async () => {
    createChatWindow();
  });
  ipcMain.handle('quit_app', async () => app.quit());

  // Open chat window with prefilled text (legacy)
  ipcMain.handle('open_chat_with_text', async (_event, text) => {
    sendChatPrefill({ text, autoSend: false });
  });

  ipcMain.handle('open_chat_with_payload', async (event, payload) => {
    sendChatPrefill(payload, {
      fromSelection: isTipWebContents(event.sender),
    });
  });

  ipcMain.handle('settings:sync', async (event, settings) => {
    const migration = require('./terminalAssistantMigration.cjs');
    try {
      migrateSettingsSecrets(SETTINGS_PATH());
      migration.migrateTerminalFiles(SETTINGS_PATH(), CHAT_TOPICS_INDEX_PATH(), redactSettings);
      if (settings.terminalAssistantMigrationSource) {
        migration.backupRendererSettings(SETTINGS_PATH(), redactSettings(settings.terminalAssistantMigrationSource));
      }
      settings = migration.migrateTerminalSettings(settings);
    } catch (e) {
      if (isWindows && e.code === 'WINDOWS_CREDENTIALS_LOCKED') {
        return { persisted: false, error: e.message, retryable: false };
      }
      return { persisted: false, error: '设置迁移失败：' + e.message };
    }
    if (isWindows) windowsShortcuts.normalizeShortcuts(settings);
    const result = persistSettingsSync(SETTINGS_PATH(), settings, hostConversationService.deleteTopicsByHost);
    if (!result.persisted) return result;
    startupMigrationError = null;
    applySelectionSettings(settings);
    applyChatShortcutSettings(settings);
    // Broadcast to every window, including the sender. Chat / Settings /
    // Terminal share one BrowserWindow (keep-alive tabs); skipping the sender
    // left ChatPage stuck on stale provider model lists.
    const payload = { settings, revision: result.revision };
    for (const win of [mainWindow, chatWindow]) {
      if (win && !win.isDestroyed()) {
        win.webContents.send('settings:updated', payload);
      }
    }
    return result;
  });

  registerLive2DHandlers({
    ipcMain,
    getMainWindow: () => mainWindow,
    modelsDir: MODELS_DIR,
    publicRoot: PUBLIC_ROOT,
    settingsPath: SETTINGS_PATH,
  });

  const topicStore = registerChatSessionHandlers({
    ipcMain: require('./startupSettings.cjs').guardSessionIpc(ipcMain, () => startupMigrationError),
    sessionPath: CHAT_SESSION_PATH,
    topicsIndexPath: CHAT_TOPICS_INDEX_PATH,
    sessionsDir: CHAT_SESSIONS_DIR,
    toolResultsDir: CHAT_TOOL_RESULTS_DIR,
    chatLogsDir: CHAT_LOGS_DIR,
    deleteAgentSession: require('./ai/piSessionHistory.cjs').deletePiSession,
    getAbortHandler: (topicId) => () => {
      const { manager } = require('./aiStreamService.cjs');
      const { abortRequestApprovals } = require('./agentToolApproval.cjs');
      try { manager.abort(topicId); } catch { /* no stream */ }
      // Approvals are keyed by requestId, not topicId. manager.abort's signal
      // already unblocks the local waiter; this covers any stragglers.
      const requestId = manager.activeStreams.get(topicId)?.requestId;
      try { if (requestId) abortRequestApprovals(requestId); } catch { /* none pending */ }
    },
    getSshHosts: () => settingsSnapshot.getSnapshot()?.sshHosts || [],
    getDefaultAgentId: () => settingsSnapshot.getSnapshot()?.activeChatAgentId || "personal-assistant",
  });

  const hostConversationService = createHostConversationService({
    topicStore,
    settingsSnapshot,
    manager: aiStreamManager,
    abortRequestApprovals,
    getWindows: getScreenshotWindows,
    settingsPath: SETTINGS_PATH,
  });

  registerPtyHandlers({ ipcMain, onDisconnected: sessionId => aiStreamManager.abortTerminal(sessionId) });

  const { createSshHostVerifier } = require('./sshHostTrust.cjs');
  configureSshHostVerifier(createSshHostVerifier(
    path.join(app.getPath('userData'), 'ssh-host-fingerprints.json'),
    async ({ address, fingerprint }) => {
      const { response } = await dialog.showMessageBox({
        type: 'warning',
        title: '核对 SSH 主机指纹',
        message: `首次连接 SSH 主机 ${address}`,
        detail: `服务器指纹：${fingerprint}\n请通过可信渠道核对指纹后再继续。`,
        buttons: ['取消', '信任并连接'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return response === 1;
    },
  ));
  require('./sftpTransferService.cjs').register(ipcMain);
  require('./sftpEditorService.cjs').register(ipcMain, hostConversationService);
  registerSshHandlers({ ipcMain, onDisconnected: sessionId => aiStreamManager.abortTerminal(sessionId) });

  registerAgentSkillHandlers(ipcMain);
  registerMcpServerHandlers(ipcMain);
  registerMcpRuntimeHandlers(ipcMain);
  registerAgentAvatarHandlers(ipcMain);
  registerToolAbortHandlers(ipcMain);
  registerToolApprovalHandlers(ipcMain, aiStreamManager);
  registerDecisionModelHandlers(ipcMain);
  ipcMain.handle('model:test', (_event, config) => require('./modelTestService.cjs').testProviderModel(config));
  registerAgentHandlers(ipcMain);
  require('./ai/agentInputRuntime.cjs').configure(piChatPath('inputs'));
  registerAiStreamHandlers(ipcMain, {
    getTopicMcpServerIds: (topicId) => topicStore.getMcpServerIds(topicId),
    getWindows: getScreenshotWindows,
    getParentWindow: () => {
      if (chatWindow && !chatWindow.isDestroyed()) return chatWindow;
      if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
      return null;
    },
    hostConversationService,
    protectedDir: () => app.getPath('userData'),
  });

  registerBrowserHandlers(ipcMain, {
    getTopicName: (topicId) => hostConversationService.getTopic(topicId)?.name,
    getChatWindow: () => (chatWindow && !chatWindow.isDestroyed() ? chatWindow : null),
    openExternal: (url) => shell.openExternal(url),
  });

  ipcMain.handle('selection:copy', async (_event, text) => {
    clipboard.writeText(String(text || ''));
  });

  ipcMain.handle('selection:open_url', async (_event, url) => {
    if (url) await shell.openExternal(String(url));
  });

  ipcMain.handle('selection:resize_tip', async (event, { width, height }) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win && !win.isDestroyed()) {
      const w = Math.max(80, Math.ceil(width));
      const h = Math.max(36, Math.ceil(height));
      win.setSize(w, h, true);
    }
  });

  ipcMain.handle('selection:hide_tip', async () => {
    selectionService.hideTip();
  });

  ipcMain.handle('resize_main_window', async (_event, { width, height }) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setSize(Math.round(width), Math.round(height), true);
      mainWindow.webContents.send('main-window:layout-changed');
    }
  });

  ipcMain.handle('window:get_size', async () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      const [width, height] = mainWindow.getSize();
      return { width, height };
    }
    return null;
  });

  ipcMain.handle('window:set_size', async (_event, { width, height }) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setSize(width, height, true);
  });

  const windowFromEvent = (event) => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    if (senderWindow && !senderWindow.isDestroyed()) return senderWindow;
    if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
    return null;
  };

  ipcMain.handle('window:get_position', async (event) => {
    const win = windowFromEvent(event);
    if (!win) return null;
    const [x, y] = win.getPosition();
    return { x, y };
  });

  ipcMain.handle('window:set_position', async (event, { x, y }) => {
    const win = windowFromEvent(event);
    if (!win) return;
    if (isWindows) windowsDisplays.moveWindow(win, x, y, win === mainWindow);
    else win.setPosition(x, y);
  });

  // Global cursor position for Live2D head tracking
  ipcMain.handle('screen:get_cursor_point', async () => {
    const point = screen.getCursorScreenPoint();
    return { x: point.x, y: point.y };
  });

  // Get/set global shortcut for selection assist
  ipcMain.handle('get_shortcut', async () => {
    const disk = loadSettingsFromDisk();
    if (isWindows && disk) windowsShortcuts.normalizeShortcuts(disk);
    return disk?.selectionShortcut || currentShortcut;
  });

  ipcMain.handle('set_shortcut', async (_event, shortcut) => {
    if (startupMigrationError) throw new Error('配置迁移未完成，暂不能修改快捷键');
    const settings = resolveStartupSettings();
    settings.selectionShortcut = shortcut;
    // Windows validates the draft on blur. The renderer commits only a
    // successful binding through the normal settings:sync transaction.
    if (isWindows) return !!shortcut && applySelectionSettings(settings).shortcutRegistered;
    try {
      writeSettings(SETTINGS_PATH(), settings);
    } catch (e) {
      console.warn('Failed to persist shortcut:', e);
    }
    const result = selectionService.applySelectionSettings(settings, selectionDeps());
    if (result.shortcutRegistered) {
      currentShortcut = shortcut;
    }
    return result.shortcutRegistered;
  });

  // Get/set global shortcut that opens the chat window
  ipcMain.handle('get_chat_shortcut', async () => {
    const disk = loadSettingsFromDisk();
    if (isWindows && disk) windowsShortcuts.normalizeShortcuts(disk);
    return disk?.chatShortcut || currentChatShortcut;
  });

  ipcMain.handle('set_chat_shortcut', async (_event, shortcut) => {
    if (startupMigrationError) throw new Error('配置迁移未完成，暂不能修改快捷键');
    const settings = resolveStartupSettings();
    settings.chatShortcut = shortcut;
    if (isWindows) return !!shortcut && applyChatShortcutSettings(settings);
    try {
      writeSettings(SETTINGS_PATH(), settings);
    } catch (e) {
      console.warn('Failed to persist chat shortcut:', e);
    }
    const ok = applyChatShortcutSettings(settings);
    if (ok) {
      currentChatShortcut = shortcut;
    }
    return ok;
  });

  ipcMain.handle('selection:check_accessibility', async () => ({
    ...selectionService.getAccessibilityStatus(),
    userDataPath: app.getPath('userData'),
    settingsPath: SETTINGS_PATH(),
  }));

  ipcMain.handle('selection:prompt_accessibility', async () => {
    const granted = selectionService.promptAccessibility();
    if (granted) {
      selectionService.reinitAfterAccessibilityGrant(
        resolveStartupSettings(),
        selectionDeps()
      );
    }
    return granted;
  });

  ipcMain.handle('selection:retry_hook', async () => {
    const status = selectionService.getAccessibilityStatus();
    if (!status.trusted) {
      return { ...status, restarted: false, reason: 'not_trusted' };
    }
    const result = selectionService.reinitAfterAccessibilityGrant(
      resolveStartupSettings(),
      selectionDeps()
    );
    return { ...result, restarted: true };
  });

  // ── Chat completion (OpenAI-compatible, streaming) ──────────────────────────

  // 仅允许 http/https：防止 file:/data: 等非预期 scheme 经渲染进程配置外泄。
  function assertHttpUrl(raw) {
    let u;
    try { u = new URL(String(raw)); } catch { throw new Error('URL 无效'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new Error(`不支持的协议: ${u.protocol}（仅允许 http/https）`);
    }
    return u.href;
  }

  // Fetch the provider's model catalog (chat/embedding/rerank) — shared by
  // chat:list_models and chat:check (connectivity probe without a model).
  async function fetchModelCatalog(apiHost, apiKey, providerType, signal) {
    const host = String(apiHost);
    if (providerType === 'ollama') {
      const base = host.replace(/\/$/, '').replace(/\/v1$/, '').replace(/\/api$/, '');
      const res = await fetch(`${base}/api/tags`, {
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
      }
      const json = await res.json();
      return classifyCatalog(Array.isArray(json?.models) ? json.models : []);
    }

    if (providerType === 'anthropic') {
      const base = host.replace(/\/$/, '').replace(/\/v1$/, '');
      const res = await fetch(`${base}/v1/models`, {
        headers: {
          'x-api-key': apiKey || '',
          'anthropic-version': '2023-06-01',
        },
        signal,
      });
      if (!res.ok) return [];
      const json = await res.json();
      const list = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : [];
      return classifyCatalog(list);
    }

    const trimmed = host.replace(/\/$/, '');
    const base = trimmed.endsWith('/v1') ? trimmed : `${trimmed}/v1`;
    const res = await fetch(`${base}/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    const json = await res.json();
    const list = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : [];
    return classifyCatalog(list);
  }


  ipcMain.handle('chat:check', async (_event, payload) => {
    const { apiHost, apiKey, providerType, timeoutMs } = payload || {};
    if (!apiHost) throw new Error('请填写 API Host');
    const needsKey = providerType !== 'ollama';
    if (needsKey && !apiKey) throw new Error('请填写 API Key');

    assertHttpUrl(apiHost);

    const controller = new AbortController();
    const timeout = typeof timeoutMs === 'number' ? timeoutMs : 15000;
    const timer = setTimeout(() => controller.abort(), timeout);
    const start = Date.now();

    try {
      const catalog = await fetchModelCatalog(apiHost, apiKey, providerType, controller.signal);
      return { ok: true, latencyMs: Date.now() - start, models: catalog.length };
    } catch (e) {
      if (e?.name === 'AbortError' || controller.signal.aborted) {
        throw new Error(`检测超时（${timeout / 1000}s）`);
      }
      const status = e?.statusCode != null ? `HTTP ${e.statusCode}` : '';
      const url = typeof e?.url === 'string' ? e.url : '';
      const body =
        typeof e?.responseBody === 'string'
          ? e.responseBody.slice(0, 200)
          : '';
      const detail = [status, url, body || e?.message || e]
        .filter(Boolean)
        .join(' · ');
      throw new Error(`连接失败：${detail}`);
    } finally {
      clearTimeout(timer);
    }
  });

  ipcMain.handle('chat:list_models', async (_event, payload) => {
    const { apiHost, apiBaseUrl, apiKey, providerType } = payload || {};
    const host = apiHost || apiBaseUrl;
    if (!host) throw new Error('apiHost required');
    assertHttpUrl(host);
    return fetchModelCatalog(host, apiKey, providerType);
  });

  registerFileHandlers(ipcMain);
  registerKnowledgeHandlers(ipcMain);
  registerUpdateHandlers(ipcMain, {
    getParentWindow: () => (chatWindow && !chatWindow.isDestroyed() ? chatWindow : null),
  });
  registerScreenshotHandlers(ipcMain, {
    getWindows: getScreenshotWindows,
    captureToChat: sendChatPrefill,
    onScreenshotCopyText: notifyScreenshotCopyBubble,
  });
};
// ── Menu helpers ──────────────────────────────────────────────────────────────

const toggleMainWindow = () => {
  const visible = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible();
  modelHiddenByUser = Boolean(visible);
  writeModelHiddenToDisk(modelHiddenByUser);
  if (visible) {
    mainWindow.hide();
    syncMainWindowVisibility(false);
  } else {
    showMainWindow();
  }
};

// Toggle the chat window bound to the global chat shortcut (Cmd+R).
// The Live2D main window stays untouched (always visible unless hidden via menu).
const togglePresence = () => {
  if (chatWindow && !chatWindow.isDestroyed() && chatWindow.isVisible() && (!isWindows || !chatWindow.isMinimized())) {
    dismissChatWindow(chatWindow);
  } else {
    createChatWindow({
      anchor: 'cursor',
      refPoint: screen.getCursorScreenPoint(),
    });
  }
};

// Rebuild both app menu and tray menu with the correct toggle label.
// Electron MenuItem.label changes don't refresh the displayed menu on macOS,
// so we must rebuild the entire menu each time.
const refreshMenus = (visible = mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) => {
  const toggleLabel = visible ? '隐藏模型' : '显示模型';
  const openWindowItem = {
    label: '打开窗口',
    ...(!isWindows && { accelerator: 'CommandOrControl+R' }),
    // The global shortcut is registered separately; this is its native menu hint.
    registerAccelerator: false,
    click: () => createChatWindow(),
  };

  // On Windows Chromium handles editing in text fields. Keep native accelerators
  // from intercepting SSH control bytes, tab rename and terminal shortcuts.
  const rendererShortcut = isWindows ? { registerAccelerator: false } : {};
  const appMenu = Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { ...openWindowItem },
        { label: '设置', click: () => createChatWindow({ view: 'settings' }) },
        ...screenshotMenuItems(),
        { type: 'separator' },
        { label: toggleLabel, click: toggleMainWindow },
        { type: 'separator' },
        { role: 'quit', label: '退出' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销', ...rendererShortcut },
        { role: 'redo', label: '重做', ...rendererShortcut },
        { type: 'separator' },
        { role: 'cut', label: '剪切', ...rendererShortcut },
        { role: 'copy', label: '复制', ...rendererShortcut },
        { role: 'paste', label: '粘贴', ...rendererShortcut },
        { role: 'selectAll', label: '全选', ...rendererShortcut },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载', ...rendererShortcut },
        { role: 'forceReload', label: '强制重新加载', ...rendererShortcut },
        { type: 'separator' },
        { role: 'toggleDevTools', label: '切换开发者工具', ...rendererShortcut },
      ],
    },
    {
      label: '窗口',
      submenu: [
        {
          label: '关闭窗口',
          click: () => {
            const win = BrowserWindow.getFocusedWindow();
            if (win) win.close();
          },
        },
        { role: 'minimize', label: '最小化' },
      ],
    },
  ]);
  Menu.setApplicationMenu(appMenu);

  // Tray context menu
  if (tray && !tray.isDestroyed()) {
    const contextMenu = Menu.buildFromTemplate([
      { ...openWindowItem },
      { label: '设置', click: () => createChatWindow({ view: 'settings' }) },
      ...screenshotMenuItems(),
      { label: toggleLabel, click: toggleMainWindow },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    ]);
    tray.setContextMenu(contextMenu);
  }
};

// ── Tray ──────────────────────────────────────────────────────────────────────

const setupTray = () => {
  try {
    const icon = getTrayIcon();
    if (icon.isEmpty() && process.platform !== 'darwin') {
      console.error('[tray] icon is empty');
      return null;
    }
    const existing = tray && !tray.isDestroyed();
    if (existing) {
      tray.setImage(icon);
    } else {
      tray = process.platform === 'darwin'
        ? new Tray(icon, TRAY_GUID)
        : new Tray(icon);
    }
    tray.setToolTip('DesktopFairy');
    if (process.platform === 'darwin') {
      // Retain a visible fallback if an asset is missing, without widening a valid icon.
      tray.setTitle(icon.isEmpty() ? '🧚‍♀️' : '');
    }
    if (!existing) tray.on('click', () => {
      if (isWindows) return createChatWindow();
      if (!mainWindow || mainWindow.isDestroyed()) return;
      // 「隐藏/显示模型」仅由菜单项控制；托盘点击不擅自显示 app 窗口，
      // 避免用户「打开菜单就自动弹出模型」。窗口可见时仅聚焦置顶。
      if (mainWindow.isVisible()) mainWindow.focus();
    });
    refreshMenus();
    return tray;
  } catch (err) {
    console.error('[tray] failed to create:', err);
    return null;
  }
};

// ── Tray ──────────────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  try {
    migrateSettingsSecrets(SETTINGS_PATH());
    const startup = require('./startupSettings.cjs').initializeStartupSettings(
      SETTINGS_PATH(), CHAT_TOPICS_INDEX_PATH(), { readSettings, redactSettings },
    );
    startupMigrationError = startup.migrationError;
    settingsSnapshot.setSnapshot(startup.settings);
  } catch (error) {
    startupMigrationError = error;
  }

  if (isDev) {
    app.on('child-process-gone', (_event, { type, reason, exitCode, serviceName }) => {
      if (reason !== 'clean-exit') console.error('[renderer:child]', { type, reason, exitCode, serviceName });
    });
  }
  if (isDev && process.env.ELECTRON_HOT_RELOAD !== '0') {
    let reloadTimer = null;
    fs.watch(__dirname, { recursive: true }, (_evt, file) => {
      if (!file || !file.endsWith('.cjs')) return;
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        // Under `npm run dev` concurrently --kill-others, relaunch+exit kills
        // vite too (relaunched child escapes the tree). Only relaunch when
        // running standalone (direct `electron .`).
        const supervised = process.env.npm_lifecycle_event != null;
        if (supervised) {
          console.log(
            `[hot-reload] ${file} changed — main-process change; restart \`make dev\` to pick it up`,
          );
          return;
        }
        console.log(`[hot-reload] ${file} changed, restarting…`);
        app.relaunch();
        app.exit(0);
      }, 300);
    });
  }
  registerLive2DProtocol({ modelsDir: MODELS_DIR, getSettings: settingsSnapshot.getSnapshot });
  // Tray must be registered before hiding Dock, or macOS may omit the status item.
  setupTray();
  hideMacDock();
  if (isWindows) app.on('second-instance', () => createChatWindow());

  app.on('web-contents-created', (_event, contents) => {
    attachWindowOpenHandler(contents);
    // Lock down every webview attachment (Electron security checklist #8):
    // strip node/preload, require the browser partition, deny anything else.
    contents.on('will-attach-webview', (event, webPreferences, params) => {
      delete webPreferences.preload;
      webPreferences.nodeIntegration = false;
      webPreferences.contextIsolation = true;
      if (params.partition !== 'persist:browser') {
        event.preventDefault();
      }
    });
    contents.on('context-menu', (_event, params) => {
      if (!isDev) return;
      const menu = Menu.buildFromTemplate([
        {
          label: '检查元素',
          click: () => {
            contents.inspectElement(params.x, params.y);
            if (!contents.isDevToolsOpened()) {
              contents.openDevTools({ mode: getDevToolsMode() });
            }
          },
        },
        {
          label: '切换开发者工具',
          click: () => {
            if (contents.isDevToolsOpened()) contents.closeDevTools();
            else contents.openDevTools({ mode: getDevToolsMode() });
          },
        },
      ]);
      menu.popup({ window: BrowserWindow.fromWebContents(contents) ?? undefined });
    });
  });

  if (process.platform === 'darwin') {
    setTimeout(() => {
      setupTray();
      hideMacDock();
    }, 800);
    screen.on('display-added', scheduleTrayRefresh);
    screen.on('display-removed', scheduleTrayRefresh);
    screen.on('display-metrics-changed', scheduleTrayRefresh);
  }
  if (isWindows) {
    app.once('will-quit', windowsDisplays.watchDisplays(
      screen, () => ({ chat: chatWindow, model: mainWindow }), tipWindow.hideTip,
    ));
  }
  if (!modelHiddenByUser || (!isWindows && process.platform !== 'darwin')) createMainWindow();
  setupIPC();
  const workspace = createChatWindow();
  if (mainWindow && !modelHiddenByUser) {
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const pos = resolveStartupModelPosition(workArea, mainWindow.getBounds(), workspace.getBounds().width);
    if (isWindows) windowsDisplays.moveWindow(mainWindow, pos.x, pos.y, true);
    else mainWindow.setPosition(pos.x, pos.y);
  }
  if (startupMigrationError) {
    console.error('[startup] settings migration failed:', startupMigrationError.code || startupMigrationError.name);
    const locked = isWindows && startupMigrationError.code === 'WINDOWS_CREDENTIALS_LOCKED';
    void dialog.showMessageBox({
      type: 'warning',
      title: 'DesktopFairy 启动恢复',
      message: locked ? 'Windows 凭据读取失败' : '设置或会话数据迁移未完成',
      detail: locked
        ? `${startupMigrationError.message}\n会话访问已暂停。如果设置来自另一台电脑，请从本机备份恢复。\n数据目录：${app.getPath('userData')}`
        : `应用已启动，原数据文件不会被自动覆盖。会话访问已暂停，设置保存会在迁移成功后恢复。\n\n请检查数据文件，或从备份恢复后重启应用。\n数据目录：${app.getPath('userData')}`,
      buttons: ['打开数据目录', '稍后处理'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    }).then(({ response }) => {
      if (response === 0) return shell.openPath(app.getPath('userData'));
    }).catch(() => console.error('[startup] could not show migration recovery prompt'));
  }
  void installBuiltinSkills().catch((err) => {
    console.error('[builtin-skills] install failed:', err);
  });
  refreshMenus();

  const startupSettings = resolveStartupSettings();
  applySelectionSettings(startupSettings);
  currentShortcut = startupSettings.selectionShortcut || currentShortcut;
  applyChatShortcutSettings(startupSettings);
  currentChatShortcut = startupSettings.chatShortcut || currentChatShortcut;

  // Packaged apps may grant Accessibility shortly after first launch — retry.
  if (!isDev && !isWindows) {
    setTimeout(() => {
      selectionService.reinitAfterAccessibilityGrant(resolveStartupSettings(), selectionDeps());
    }, 1500);
  }

  if (process.platform === 'darwin') {
    const maybeRestartSelection = () => {
      const settings = resolveStartupSettings();
      if (!settings.selectionEnabled) return;
      const status = selectionService.getAccessibilityStatus();
      if (!status.trusted || status.hookStarted) return;
      selectionService.reinitAfterAccessibilityGrant(settings, selectionDeps());
    };

    app.on('accessibility-support-changed', (_event, enabled) => {
      if (enabled) maybeRestartSelection();
    });

    app.on('did-become-active', () => {
      maybeRestartSelection();
    });

    // Accessory (LSUIElement) apps may not receive did-become-active reliably.
    if (app.isPackaged) {
      setInterval(() => {
        maybeRestartSelection();
      }, 4000);
    }
  }

  // Dock icon click → re-show main window (keep accessory / no Dock icon)
  app.on('activate', () => {
    hideMacDock();
    if (!modelHiddenByUser) showMainWindow();
  });
});

// On macOS, don't quit when all windows are closed (stay in tray)
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', (event) => {
  if (!require('./sftpEditorService.cjs').confirmQuit()) return event.preventDefault();
  isQuitting = true;
  killAllSessions();
  killAllSshSessions();
  clearAllToolAborts();
  abortAllAiStreams();
  disposeAllMcpClients();
  void require('./ai/piMcp.cjs').closeAllTopicMcp();
  selectionService.stopAll();
  chatShortcutService.stopChatShortcut();
  globalShortcut.unregisterAll();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.removeAllListeners('close');
    mainWindow.close();
  }
  if (chatWindow && !chatWindow.isDestroyed()) {
    chatWindow.removeAllListeners('close');
    chatWindow.close();
  }
  if (tray) {
    destroyTray();
  }
});
