const { legacyToolIdMap } = require('../agentBuiltinCatalogData.json');

const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const ZERO_USAGE = { ...ZERO_COST, totalTokens: 0, cost: { ...ZERO_COST, total: 0 } };

function textPart(text) {
  return { type: 'text', text: String(text ?? '') };
}

function toPiImage(image, mimeType = 'image/png') {
  if (image instanceof Uint8Array) return { type: 'image', mimeType, data: Buffer.from(image).toString('base64') };
  if (typeof image !== 'string' || !image.startsWith('data:')) throw new Error('Pi 后端目前只支持文本和内嵌图片附件');
  const comma = image.indexOf(',');
  if (comma < 0) throw new Error('Invalid image data URL');
  const header = image.slice(5, comma).split(';').map((part) => part.trim()).filter(Boolean);
  const encoded = header.some((part) => part.toLowerCase() === 'base64');
  const payload = image.slice(comma + 1);
  let bytes;
  try { bytes = Buffer.from(encoded ? payload : decodeURIComponent(payload), encoded ? 'base64' : 'utf8'); }
  catch { throw new Error('Invalid image data URL'); }
  if (!bytes.length) throw new Error('Invalid image data URL');
  return {
    type: 'image', mimeType: header.find((part) => part.toLowerCase() !== 'base64') || 'image/png',
    data: bytes.toString('base64'),
  };
}

function toPiUserContent(content) {
  if (!Array.isArray(content)) return [textPart(content)];
  const parts = [];
  for (const part of content) {
    if (part?.type === 'text' && typeof part.text === 'string' && part.text) parts.push(textPart(part.text));
    if (part?.type === 'image_url') {
      const url = part.image_url?.url ?? part.url;
      if (typeof url === 'string' && url) parts.push(toPiImage(url));
    }
    if (part?.type === 'image' && part.image != null) parts.push(toPiImage(part.image, part.mediaType));
  }
  return parts.length ? parts : [textPart('')];
}

function toolName(name) {
  return Object.hasOwn(legacyToolIdMap, name) ? legacyToolIdMap[name] : name || 'unknown';
}

function parseJson(value, onInvalid = value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); }
  catch { return onInvalid; }
}

function toPiMessages(messages, model) {
  const timestamp = Date.now();
  const result = [];
  for (const message of messages || []) {
    if (message?.role === 'user') {
      result.push({ role: 'user', content: toPiUserContent(message.content), timestamp });
    } else if (message?.role === 'assistant') {
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      const text = textPart(message.content);
      const content = text.text || !calls.length ? [text] : [];
      for (const call of calls) {
        const raw = call.function?.arguments ?? call.args ?? call.input;
        content.push({
          type: 'toolCall', id: call.id || call.toolCallId || 'unknown',
          name: toolName(call.function?.name || call.toolName),
          arguments: raw == null || raw === '' ? {} : parseJson(raw, { _raw: String(raw) }),
        });
      }
      result.push({
        role: 'assistant', content, timestamp, api: model.api, provider: model.provider, model: model.id,
        usage: ZERO_USAGE, stopReason: calls.length ? 'toolUse' : 'stop',
      });
    } else if (message?.role === 'tool') {
      const output = parseJson(message.content);
      const type = output?.type;
      const wrapped = ['text', 'json', 'error-text', 'error-json', 'execution-denied', 'content'].includes(type);
      const value = wrapped ? output.value ?? output : output;
      result.push({
        role: 'toolResult', toolCallId: message.tool_call_id || message.toolCallId || 'unknown',
        toolName: toolName(message.name || message.toolName), timestamp,
        content: [textPart(typeof value === 'string' ? value : JSON.stringify(value ?? null))],
        isError: (wrapped && (type.startsWith('error') || type === 'execution-denied')) || value?.ok === false,
      });
    }
  }
  return result;
}

module.exports = { ZERO_COST, toPiMessages, toPiUserContent };
