const path = require('node:path');
const { rebuild } = require('@electron/rebuild');
const { version: electronVersion } = require('electron/package.json');

rebuild({
  buildPath: path.resolve(__dirname, '..'),
  electronVersion,
  // ssh2 can use Node crypto without its optional CPU feature detector.
  ignoreModules: ['cpu-features'],
  disablePreGypCopy: true,
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
