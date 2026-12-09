const fs = require('fs');
const { migrateTerminalFiles } = require('./terminalAssistantMigration.cjs');
const { backfillBuiltinAgents } = require('./settingsBackfill.cjs');

function initializeStartupSettings(settingsFile, topicsFile, {
  readSettings = (file) => JSON.parse(fs.readFileSync(file, 'utf8')),
  redactSettings,
} = {}) {
  let migrationError = null;
  try { migrateTerminalFiles(settingsFile, topicsFile, redactSettings); } catch (error) { migrationError = error; }
  let disk = {};
  try { disk = readSettings(settingsFile); } catch (error) {
    if (error.code !== 'ENOENT') migrationError ||= error;
  }
  return { settings: backfillBuiltinAgents(disk || {}), migrationError };
}

/** Block topic reads as well: their legacy fallback may write a new empty index. */
function guardSessionIpc(ipcMain, getMigrationError) {
  return {
    handle(channel, handler) {
      ipcMain.handle(channel, (...args) => {
        if (getMigrationError()) throw new Error('配置迁移未完成，会话访问已暂停。请修复数据文件后重启应用。');
        return handler(...args);
      });
    },
  };
}

module.exports = { initializeStartupSettings, guardSessionIpc };
