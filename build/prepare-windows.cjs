// Keep macOS OCR mandatory in the original project. npm can silently drop it
// as an optional dependency when the host Node version exceeds its engines.
const fs = require('node:fs');
const path = require('node:path');

const excluded = ['@cherrystudio/mac-system-ocr', 'node-pty'];

function prepareWindows(destination) {
  const root = path.resolve(__dirname, '..');
  const output = path.resolve(destination);
  const sources = [
    'build', 'electron', 'public', 'resources', 'scripts', 'src', 'vendor',
    'eslint.config.js', 'index.html', 'tsconfig.json', 'tsconfig.app.json',
    'tsconfig.node.json', 'vite.config.ts', 'vitest.config.ts',
  ];
  if (sources.some(name => output.startsWith(path.join(root, name) + path.sep))) {
    throw new Error('请在源码目录之外创建 Windows 构建副本');
  }
  // Never replace an existing workspace or carry over native modules.
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.mkdirSync(output);
  for (const name of sources) {
    fs.cpSync(path.join(root, name), path.join(output, name), {
      recursive: true,
      filter: src => !['node_modules', '.DS_Store'].includes(path.basename(src)),
    });
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  for (const name of excluded) {
    delete pkg.dependencies[name];
    delete lock.packages[''].dependencies[name];
    const prefix = 'node_modules/' + name;
    for (const key of Object.keys(lock.packages)) {
      if (key === prefix || key.startsWith(prefix + '/')) delete lock.packages[key];
    }
  }
  fs.writeFileSync(path.join(output, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
  fs.writeFileSync(path.join(output, 'package-lock.json'), JSON.stringify(lock, null, 2) + '\n');
  console.log('Windows x64 build workspace:', output);
}

prepareWindows(process.argv[2] || 'release/windows-src');
