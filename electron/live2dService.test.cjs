const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { registerLive2DProtocol } = require('./live2dService.cjs');

let directory;
beforeEach(() => { directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'desktopfairy-model-'))); });
afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

function file(relative) {
  const absolute = path.join(directory, relative);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, 'fixture');
  return absolute;
}

it('serves bundled and registered model assets, including legacy URLs, within their real directories', () => {
  const bundled = file('bundled/Hiyori/texture.png');
  const model = file('model space/avatar.model3.json');
  const texture = file('model space/assets/texture.png');
  const sibling = file('model space-private/notes.txt');
  const elsewhere = file('elsewhere/plain.txt');
  const escaped = path.join(path.dirname(model), 'escape.png');
  fs.symlinkSync(elsewhere, escaped);
  const url = (name) => 'dfmodel://local' + encodeURI(name);
  let settings = { customModels: [{ path: model }] };
  let handler;
  const fileProtocol = {
    registerFileProtocol(name, respond) {
      expect(name).toBe('dfmodel');
      handler = respond;
    },
  };
  registerLive2DProtocol({ modelsDir: path.join(directory, 'bundled'), getSettings: () => settings, fileProtocol });
  function request(requestUrl) {
    let response;
    handler({ url: requestUrl }, (value) => { response = value; });
    return response;
  }

  expect(request(url(bundled))).toEqual({ path: bundled });
  expect(request(url(texture))).toEqual({ path: texture });
  for (const resource of [sibling, elsewhere, escaped, path.dirname(model)]) {
    expect(request(url(resource))).toEqual({ error: -6 });
  }
  expect(request(url(path.dirname(model)) + '/%2e%2e%2felsewhere%2fplain.txt')).toEqual({ error: -6 });

  settings = { modelPath: url(model) };
  expect(request(url(texture))).toEqual({ path: texture });
  const originalDirectory = path.dirname(model);
  fs.renameSync(originalDirectory, originalDirectory + '-old');
  file('elsewhere/avatar.model3.json');
  fs.symlinkSync(path.dirname(elsewhere), originalDirectory);
  settings = { ...settings, customModels: [{ path: file('other/second.model3.json') }] };
  expect(request(url(path.join(originalDirectory, 'plain.txt')))).toEqual({ error: -6 });

  settings = { modelPath: '/models/Hiyori/Hiyori.model3.json', customModels: [] };
  expect(request(url(originalDirectory + '-old/assets/texture.png'))).toEqual({ error: -6 });
});
