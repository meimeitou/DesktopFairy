const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveBashTimeoutSec } = require('../bashTimeout.cjs');

const PI_LOCAL_TOOL_NAMES = ['read', 'write', 'edit', 'bash', 'grep', 'find', 'ls'];

function isWithin(directory, target) {
  const relative = path.relative(directory, target);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

// Resolve existing ancestors as well, so a symlink into app data cannot be
// used to create a new file there.
async function resolveWriteTarget(target) {
  try {
    return await fs.realpath(target);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const entry = await fs.lstat(target).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (entry?.isSymbolicLink()) throw new Error('不能写入目标不存在的符号链接');
  return path.join(await resolveWriteTarget(path.dirname(target)), path.basename(target));
}

function getLocalToolCwd() {
  return path.resolve(process.env.DF_AGENT_FS_BASE || os.homedir());
}

function localBashPath(sdk, platform = process.platform) {
  if (platform !== 'win32') return process.env.SHELL || '/bin/zsh';
  try {
    // Let Pi locate Git Bash. A clean Windows install can still use file tools.
    return sdk.getShellConfig().shell;
  } catch {
    return null;
  }
}

function createPiLocalTools(sdk, { protectedDir, envVars, context, localCwd } = {}) {
  if (context === 'host') return new Map();
  const cwd = localCwd || getLocalToolCwd();
  const dataDir = typeof protectedDir === 'function' ? protectedDir() : protectedDir;
  const protectedPath = dataDir ? path.resolve(dataDir) : null;
  async function assertWritable(target) {
    if (!protectedPath) return;
    if (isWithin(protectedPath, target) ||
        isWithin(await resolveWriteTarget(protectedPath), await resolveWriteTarget(target))) {
      throw new Error('不能修改 DesktopFairy 的应用数据目录');
    }
  }
  const writeFile = async (target, content, flag = 'w') => {
    await assertWritable(target);
    await fs.writeFile(target, content, { encoding: 'utf8', flag });
  };
  const mkdir = async (target) => {
    await assertWritable(target);
    await fs.mkdir(target, { recursive: true });
  };
  const writeTool = sdk.createWriteTool(cwd, { operations: { writeFile, mkdir } });
  const createFileTool = sdk.createWriteTool(cwd, { operations: {
    mkdir,
    writeFile: (target, content) => writeFile(target, content, 'wx'),
  } });
  const shellPath = localBashPath(sdk);
  const bash = shellPath && sdk.createBashTool(cwd, {
    shellPath,
    spawnHook: (options) => ({ ...options, env: { ...options.env, ...envVars } }),
  });
  return new Map([
    sdk.createReadTool(cwd),
    { ...writeTool, executeNewFile: createFileTool.execute },
    sdk.createEditTool(cwd, { operations: {
      writeFile,
      readFile: (target) => fs.readFile(target),
      access: async (target) => {
        await assertWritable(target);
        await fs.access(target, constants.R_OK | constants.W_OK);
      },
    } }),
    ...(bash ? [{ ...bash, execute: (id, args, signal) => bash.execute(id, {
      ...args, timeout: resolveBashTimeoutSec(args.timeout) || undefined,
    }, signal) }] : []),
    sdk.createGrepTool(cwd),
    sdk.createFindTool(cwd),
    sdk.createLsTool(cwd),
  ].map((tool) => [tool.name, tool]));
}

module.exports = { localBashPath, createPiLocalTools, getLocalToolCwd, isWithin, resolveWriteTarget, PI_LOCAL_TOOL_NAMES };
