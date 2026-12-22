'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isUtf8 } = require('node:buffer');
const { allowedPath, assertRoot, MAX_NOTE_BYTES, noteVersion, readFile, resolveFile } = require('./vaultFiles.cjs');

function checkVersion(stat, version) {
  if (noteVersion(stat) !== version) throw new Error('笔记版本已变化，请重新 kb_read 后再操作');
}

function checkSize(content) {
  if (typeof content !== 'string') throw new Error('需要 Markdown 文本');
  if (Buffer.byteLength(content) > MAX_NOTE_BYTES) throw new Error('笔记超过 16 MB，请拆分后重试');
}

function createNote(vault, relative, content) {
  checkSize(content);
  let dir = assertRoot(vault);
  const parts = relative.split('/');
  const filename = parts.pop();
  for (const part of parts) {
    dir = path.join(dir, part);
    try { fs.mkdirSync(dir); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync(dir) !== dir) throw new Error('目录不可用或包含符号链接');
  }
  const file = path.join(dir, filename);
  // Exclusive creation also rejects dangling symlinks and case aliases.
  const fd = fs.openSync(file, 'wx');
  try {
    fs.writeFileSync(fd, content);
  } catch (error) {
    fs.unlinkSync(file);
    throw error;
  } finally { fs.closeSync(fd); }
}

function replacePassage(bytes, { oldText, newText }) {
  if (!isUtf8(bytes)) throw new Error('仅支持编辑 UTF-8 笔记');
  if (typeof oldText !== 'string' || typeof newText !== 'string') throw new Error('需要 oldText 和 newText');
  const raw = bytes.toString('utf8');
  const normalize = (text) => text.replace(/\r\n?/g, '\n');
  const text = normalize(raw), before = normalize(oldText), after = normalize(newText);
  const index = text.indexOf(before);
  if (index < 0) throw new Error('未找到原文，请重新 kb_read');
  if (before ? text.indexOf(before, index + 1) >= 0 : text.length > 0) {
    throw new Error('原文不唯一，请增加上下文');
  }
  if (before === after) throw new Error('内容没有变化');
  // kb_read normalizes line breaks. Preserve the original bytes outside the match,
  // including mixed line endings, and insert using the note's first newline style.
  const newline = raw.match(/\r\n?|\n/)?.[0] || '\n';
  let start = index, end = index + before.length;
  for (let i = 0; i < end; i++) {
    if (raw[i] === '\r' && raw[i + 1] === '\n') {
      if (i < start) start++;
      end++;
      i++;
    }
  }
  return raw.slice(0, start) + after.replaceAll('\n', newline) + raw.slice(end);
}

async function mutateFile(vault, operation, args, { protectedDir, trashItem }) {
  const relative = args.path;
  if (!allowedPath(relative, vault.excludes)) throw new Error('文件不在可操作的 Markdown 范围内');
  const file = path.join(assertRoot(vault), relative);
  const protectedPath = fs.realpathSync(protectedDir);
  if (file === protectedPath || file.startsWith(protectedPath + path.sep)) throw new Error('不能修改 DesktopFairy 的应用数据目录');
  if (operation === 'kb_create') {
    createNote(vault, relative, args.content);
    return;
  }
  if (operation === 'kb_delete') {
    checkVersion(fs.statSync(resolveFile(vault, relative)), args.version);
    await trashItem(file);
    return;
  }
  if (operation !== 'kb_edit') throw new Error('未知笔记操作');
  const { bytes, stat } = readFile(vault, relative, true);
  checkVersion(stat, args.version);
  const content = replacePassage(bytes, args);
  checkSize(content);
  const temp = path.join(path.dirname(file), '.df-' + randomUUID() + '.tmp');
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, content);
      fs.fchmodSync(fd, stat.mode & 0o777);
    } finally { fs.closeSync(fd); }
    checkVersion(fs.statSync(resolveFile(vault, relative)), args.version);
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

module.exports = { mutateFile };
