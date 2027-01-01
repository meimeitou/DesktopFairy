import { afterEach, expect, it, vi } from 'vitest';
import { TextureManager } from './TextureManager';

afterEach(() => vi.unstubAllGlobals());

it.each([
  [true, 'dfmodel://local/C:/Models/avatar.png', 'anonymous'],
  [true, 'file:///C:/app/dist/models/avatar.png', null],
  [false, 'dfmodel://local/Users/me/avatar.png', null],
] as const)('sets the image request mode before loading %s %s', (isWindows, url, expected) => {
  vi.stubGlobal('window', { electronAPI: { isWindows } });
  const request = vi.fn();
  vi.stubGlobal('Image', class {
    crossOrigin: string | null = null;
    set src(value: string) { request(value, this.crossOrigin); }
  });
  const manager = new TextureManager({} as WebGL2RenderingContext);
  manager.createTextureFromPngFile(url, true, vi.fn());
  expect(request).toHaveBeenCalledWith(url, expected);
});
