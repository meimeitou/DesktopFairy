const fs = require('node:fs');
const path = require('node:path');
const { pageScript } = require('./browserPage.cjs');
const DOM_WORLD = 'DesktopFairy browser tools';
const AS_VALUE = { returnByValue: true };
const AS_NODES = {
  serializationOptions: { serialization: 'deep', maxDepth: 2, additionalParameters: { maxNodeDepth: 0, includeShadowTree: 'none' } },
};
const axLabel = (node) => String(node?.name?.value ?? '').trim().replace(/\s+/g, ' ').slice(0, 240);
const axRole = (node) => String(node?.role?.value ?? '').slice(0, 64);

function selectedFrames(tree, permittedLoaders) {
  const selected = [];
  const stack = [tree];
  while (stack.length) {
    const { frame, childFrames = [] } = stack.pop();
    if (permittedLoaders.has(frame.loaderId)) selected.push(frame.id);
    stack.push(...childFrames);
  }
  return selected;
}

const EDIT_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';
const MODIFIERS = new Set(['Alt', 'Control', 'Meta', 'Shift']);
const SPECIAL_KEYS = new Set(['Enter', 'Tab', 'Escape', 'Space', 'Backspace', 'Delete', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
let puppeteerInput;
let puppeteerElement;
// Electron replaces window.prompt with an unsupported stub. Suspend this fixed
// compatibility function at its debugger statement until the agent answers.
const promptShim = 'if(!Object.prototype.hasOwnProperty.call(window,"__dfOriginalPrompt")) window.__dfOriginalPrompt=window.prompt; window.prompt = function __desktopFairyPrompt(message="", defaultValue="") { let answer = null; debugger; return answer; };';
let inputQueue = Promise.resolve();

// Only fixed protocol commands are exposed. Never accept JavaScript from the model.
class BrowserCdp {
  static input(work) {
    const result = inputQueue.then(work);
    inputQueue = result.catch(() => {});
    return result;
  }
  constructor(wc, onDialog = () => {}) {
    this.wc = wc;
    this.dialog = null;
    this.waiters = new Set();
    this.onDialog = onDialog;
    this.contexts = new Set();
  }
  async ready() {
    if (!this.initializing) this.initializing = (async () => {
      if (this.wc.debugger.isAttached()) throw new Error('debugger_busy: 请关闭此网页的 DevTools 后重试');
      this.wc.debugger.attach('1.3');
      this.ownsDebugger = true;
      this.handleMessage = (_event, method, params) => { void (async () => {
        if (method === 'Runtime.executionContextsCleared' ||
            method === 'Runtime.executionContextDestroyed' && params.executionContextId === this.domContext) {
          this.domContext = null;
        }
        if (method === 'Runtime.executionContextCreated' && params.context?.auxData?.isDefault) {
          this.contexts.add(params.context.id);
          await this.send('Runtime.evaluate', { expression: promptShim, contextId: params.context.id }).catch(() => {});
          return;
        }
        if (method === 'Debugger.paused') {
          const frame = params.callFrames?.[0];
          if (frame?.functionName !== '__desktopFairyPrompt') { await this.send('Debugger.resume').catch(() => {}); return; }
          const info = await this.send('Debugger.evaluateOnCallFrame', { callFrameId: frame.callFrameId, expression: '({message:String(message).slice(0,5000),defaultPrompt:String(defaultValue).slice(0,5000)})', returnByValue: true });
          this.promptFrame = frame.callFrameId;
          this.dialog = { type: 'prompt', ...info.result.value };
          this.onDialog(this.dialog);
          for (const resolve of this.waiters) resolve(this.dialog);
          this.waiters.clear();
          return;
        }
        if (method === 'Page.javascriptDialogOpening') {
          this.dialog = { type: params.type, message: params.message, defaultPrompt: params.defaultPrompt || '' };
          this.onDialog(this.dialog);
          for (const resolve of this.waiters) resolve(this.dialog);
          this.waiters.clear();
        } else if (method === 'Page.javascriptDialogClosed') { this.dialog = null; this.onDialog(null); }
      })().catch((error) => { this.protocolError = error.message; void this.send('Debugger.resume').catch(() => {}); }); };
      this.handleDetach = () => {
        this.initializing = null;
        this.domContext = null;
        this.ownsDebugger = false;
        this.wc.debugger.removeListener('message', this.handleMessage);
        this.wc.debugger.removeListener('detach', this.handleDetach);
      };
      this.wc.debugger.on('message', this.handleMessage);
      this.wc.debugger.on('detach', this.handleDetach);
      await this.send('Page.enable');
      await this.send('Runtime.enable');
      await this.send('Debugger.enable');
      this.promptScript = (await this.send('Page.addScriptToEvaluateOnNewDocument', { source: promptShim })).identifier;
      await this.send('Runtime.evaluate', { expression: promptShim });
    })();
    return this.initializing;
  }
  async dispose() {
    if (!this.ownsDebugger || !this.wc.debugger.isAttached()) return;
    if (this.dialog) await this.answer(false).catch(() => {});
    if (this.promptScript) await this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.promptScript }).catch(() => {});
    const expression = 'if(window.prompt?.name==="__desktopFairyPrompt"){window.prompt=window.__dfOriginalPrompt;delete window.__dfOriginalPrompt}';
    for (const contextId of this.contexts) await this.send('Runtime.evaluate', { expression, contextId }).catch(() => {});
    await this.send('Runtime.evaluate', { expression }).catch(() => {});
    if (this.wc.debugger.isAttached()) this.wc.debugger.detach();
  }
  send(method, args = {}) { return this.wc.debugger.sendCommand(method, args); }
  async ensureDomWorld() {
    if (!this.domContext) {
      const { frameTree } = await this.send('Page.getFrameTree');
      const { executionContextId } = await this.send('Page.createIsolatedWorld', {
        frameId: frameTree.frame.id, worldName: DOM_WORLD,
      });
      this.domContext = executionContextId;
    }
    return this.domContext;
  }
  async evaluateDom(command, contextId, options, selectOptions) {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', {
      expression: pageScript(command, selectOptions), contextId, awaitPromise: true, ...options,
    });
    if (exceptionDetails) throw new Error('browser_dom_unavailable');
    return result;
  }
  async readPage(command, userGesture) {
    const context = await this.ensureDomWorld();
    if (command.kind === 'snapshot' && !command.snapshotId) return this.snapshot(command, context);
    if (command.kind === 'wait' && (command.locator?.role || command.locator?.name)) return this.waitForSemantics(command, context);
    return (await this.evaluateDom(command, context, { ...AS_VALUE, userGesture })).value;
  }
  async snapshot(command, context) {
    const draft = await this.evaluateDom({ ...command, collectNodes: true }, context, AS_NODES);
    const elements = this.readSerializedArray(draft);
    const nodes = await this.collectSemantics(elements);
    const semantics = {};
    for (const [index, element] of elements.entries()) {
      const node = nodes.get(element.value?.backendNodeId);
      if (node) semantics[index + 1] = { label: axLabel(node), role: axRole(node) };
    }
    return (await this.evaluateDom({
      ...command, snapshotId: command.newSnapshotId, semantics,
    }, context, AS_VALUE)).value;
  }
  async waitForSemantics(command, context) {
    const draft = await this.evaluateDom({ ...command, collectNodes: true }, context, AS_NODES);
    const [fallback, ...rows] = this.readSerializedArray(draft);
    const candidates = rows.map(({ value }) => value);
    const nodes = await this.collectSemantics(candidates.map(([element]) => element));
    const { role, name } = command.locator;
    const found = fallback.value || candidates.some(([element, matched]) => {
      const node = nodes.get(element.value?.backendNodeId);
      if (!node) return matched.value;
      return (!role || role === axRole(node)) && (!name || name === axLabel(node));
    });
    return { matched: ['hidden', 'detached'].includes(command.state) ? !found : found };
  }
  async collectSemantics(elements) {
    // Only request trees for documents already visible to the isolated DOM walk.
    const loaders = new Set(elements.map(({ value }) => value?.loaderId).filter(Boolean));
    const nodes = new Map();
    if (loaders.size) {
      const { frameTree } = await this.send('Page.getFrameTree');
      for (const frameId of selectedFrames(frameTree, loaders)) {
        const response = await this.send('Accessibility.getFullAXTree', { frameId }).catch(() => null);
        for (const node of response?.nodes || []) {
          if (!node.ignored && node.backendDOMNodeId !== undefined) nodes.set(node.backendDOMNodeId, node);
        }
      }
    }
    return nodes;
  }
  readSerializedArray(result) {
    const value = result.deepSerializedValue;
    if (value?.type === 'array') return value.value || [];
    if (value?.type === 'object') {
      const fields = Object.fromEntries(value.value || []);
      if (fields.browserError?.value) {
        throw Object.assign(new Error(fields.browserError.value), { outcome: fields.outcome?.value || 'not_applied' });
      }
    }
    throw new Error('browser_dom_unavailable');
  }
  async assertElementSemantics(command) {
    const context = await this.ensureDomWorld();
    const identified = await this.evaluateDom({ ...command, action: 'identify' }, context, AS_NODES);
    const [element, label, role] = this.readSerializedArray(identified);
    if (!element) return;
    const backendNodeId = element.value?.backendNodeId;
    if (!backendNodeId) throw new Error('element_stale: 无法重新确认元素');
    const { nodes } = await this.send('Accessibility.getPartialAXTree', {
      backendNodeId, fetchRelatives: false,
    });
    const node = nodes.find((entry) => !entry.ignored && entry.backendDOMNodeId === backendNodeId);
    if (!node || label.value && axLabel(node) !== label.value || role.value && axRole(node) !== role.value) {
      throw new Error('element_stale: 元素的无障碍名称或角色已变化，请重新读取页面');
    }
  }
  async focus() {
    if (this.wc.hostWebContents) {
      await this.wc.hostWebContents.executeJavaScript(`{for(const el of document.querySelectorAll('webview')){try{if(el.getWebContentsId()===${this.wc.id}){globalThis.__dfBrowserPriorFocus={guest:el,previous:document.activeElement};el.focus();break}}catch{}}}`);
    }
    this.wc.focus();
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  }
  async restoreFocus() {
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
    if (this.wc.hostWebContents && !this.wc.hostWebContents.isDestroyed()) {
      await this.wc.hostWebContents.executeJavaScript('{const state=globalThis.__dfBrowserPriorFocus;delete globalThis.__dfBrowserPriorFocus;if(state?.guest===document.activeElement&&state.previous?.isConnected)state.previous.focus()}').catch(() => {});
    }
  }
  async observe(work, existingOperation) {
    await this.ready();
    if (this.dialog) return { dialog: this.dialog, operation: existingOperation || Promise.resolve({}) };
    let resolveDialog;
    const dialog = new Promise((resolve) => { resolveDialog = resolve; this.waiters.add(resolve); });
    const operation = Promise.resolve().then(work);
    try {
      const result = await Promise.race([operation.then((value) => ({ value })), dialog.then((value) => ({ dialog: value }))]);
      return { ...result, operation };
    } finally { this.waiters.delete(resolveDialog); }
  }
  async answer(accept, promptText = '') {
    await this.ready();
    if (!this.dialog) throw new Error('dialog_not_found');
    const current = this.dialog;
    const frame = current.type === 'prompt' ? this.promptFrame : null;
    if (frame) {
      await this.send('Debugger.evaluateOnCallFrame', { callFrameId: frame, expression: `answer = ${JSON.stringify(accept ? promptText : null)}` });
      await this.send('Debugger.resume');
      if (this.promptFrame === frame && (this.dialog === current || this.dialog?.type !== 'prompt')) this.promptFrame = null;
    } else {
      await this.send('Page.handleJavaScriptDialog', { accept, promptText });
    }
    // Closing one dialog may synchronously open the next. Never erase that new decision.
    if (this.dialog === current) { this.dialog = null; this.onDialog(null); }
  }

  static key(raw) {
    if (typeof raw !== 'string') throw new Error('unsupported_key');
    const parts = raw === '+' ? ['+'] : raw.endsWith('++') ? [...raw.slice(0, -2).split('+').filter(Boolean), '+'] : raw.split('+');
    const key = parts.pop();
    const modifiers = [...new Set(parts.map((part) => part === 'Ctrl' ? 'Control' : part))];
    if (modifiers.some((modifier) => !MODIFIERS.has(modifier))) throw new Error('unsupported_key: 无效组合键');
    if (!SPECIAL_KEYS.has(key) && !/^F(?:[1-9]|1[0-2])$/.test(key) && !/^[\x20-\x7e]$/.test(key)) {
      throw new Error('unsupported_key: 支持可打印 ASCII、导航键、F1-F12 和 Ctrl/Meta/Alt/Shift 组合');
    }
    return { key, modifiers };
  }
  async inputDevices() {
    // Puppeteer input devices can use Electron's guest-scoped CDP connection.
    // The package version is pinned because the device constructors are internal.
    puppeteerInput ??= import('puppeteer-core/internal/cdp/Input.js');
    const { CdpKeyboard, CdpMouse } = await puppeteerInput;
    if (!this.devices) {
      const client = { send: this.send.bind(this) };
      const keyboard = new CdpKeyboard(client);
      this.devices = { keyboard, mouse: new CdpMouse(client, keyboard) };
    }
    return this.devices;
  }
  async press(raw, canDispatch) {
    const { key, modifiers } = BrowserCdp.key(raw);
    await this.ready();
    const { keyboard } = await this.inputDevices();
    const editing = { a: 'selectAll', c: 'copy', x: 'cut', v: 'paste', z: modifiers.includes('Shift') ? 'redo' : 'undo', y: 'redo' };
    const command = modifiers.includes(EDIT_MODIFIER) ? editing[key.toLowerCase()] : undefined;
    if (!canDispatch()) throw new Error('aborted_before_input');
    const pressedModifiers = [];
    try {
      for (const modifier of modifiers) {
        pressedModifiers.push(modifier);
        await keyboard.down(modifier);
      }
      if (!canDispatch()) throw new Error('aborted_before_input');
      await keyboard.press(key, command ? { commands: [command] } : undefined);
    } finally {
      for (const modifier of pressedModifiers.reverse()) await keyboard.up(modifier).catch(() => {});
    }
  }
  async fill(value, canDispatch) {
    await this.press(EDIT_MODIFIER + '+a', canDispatch);
    const { keyboard } = await this.inputDevices();
    if (!canDispatch()) throw new Error('aborted_before_input');
    if (value) await keyboard.sendCharacter(value);
    else await keyboard.press('Delete');
  }
  async hover(point, canDispatch) {
    await this.ready();
    const { mouse } = await this.inputDevices();
    if (!canDispatch()) throw new Error('aborted_before_input');
    await mouse.move(point.x, point.y);
  }
  async pointer(action, readPoint, canDispatch) {
    const { mouse } = await this.inputDevices();
    const point = await readPoint();
    if (!canDispatch()) throw new Error('aborted_before_input');
    if (action === 'scroll' && !point.deltaX && !point.deltaY) return;
    await mouse.move(point.x, point.y);
    const { deltaX, deltaY } = await readPoint({ x: point.x, y: point.y });
    if (!canDispatch()) throw new Error('aborted_before_input');
    if (action === 'scroll') {
      if (deltaX || deltaY) await mouse.wheel({ deltaX, deltaY });
      return;
    }
    try { await mouse.down(); }
    finally { await mouse.up(); }
  }
  async select(command, canDispatch) {
    puppeteerElement ??= import('puppeteer-core/internal/api/ElementHandle.js');
    const { ElementHandle } = await puppeteerElement;
    const context = await this.ensureDomWorld();
    // Resolve the snapshot reference and run Puppeteer's select callback in
    // one evaluation in the existing guest-scoped isolated world.
    const realm = {};
    return ElementHandle.prototype.select.call({
      disposed: false,
      realm,
      frame: { isolatedRealm: () => realm },
      evaluate: async (selectOptions) => {
        if (!canDispatch()) throw new Error('aborted_before_input');
        const { value } = await this.evaluateDom(command, context, AS_VALUE, selectOptions);
        if (value?.browserError) throw Object.assign(new Error(value.browserError), { outcome: value.outcome || 'unknown' });
        return value;
      },
    }, command.value);
  }
  async upload(token, files, canDispatch) {
    await this.ready();
    for (const file of files) if (!path.isAbsolute(file) || !fs.statSync(file).isFile()) throw new Error('invalid_file: 必须提供存在的绝对文件路径');
    const expression = `(()=>{function find(root){for(const el of root.querySelectorAll('*')){if(el.getAttribute('data-df-upload')===${JSON.stringify(token)})return el;if(el.shadowRoot){const r=find(el.shadowRoot);if(r)return r}try{if(el.contentDocument){const r=find(el.contentDocument);if(r)return r}}catch{}}}return find(document)})()`;
    const result = await this.send('Runtime.evaluate', { expression });
    const objectId = result.result?.objectId;
    if (!objectId) throw new Error('element_not_found');
    try {
      if (!canDispatch()) throw new Error('aborted_before_input');
      await this.send('DOM.setFileInputFiles', { objectId, files });
    }
    finally {
      await this.send('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function(){this.removeAttribute("data-df-upload")}' }).catch(() => {});
      await this.send('Runtime.releaseObject', { objectId }).catch(() => {});
    }
  }
}
module.exports = { BrowserCdp };
