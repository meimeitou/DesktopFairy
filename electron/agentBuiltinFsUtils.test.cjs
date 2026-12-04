// vitest globals (globals: true) provide describe/it/expect in CJS tests
const utils = require('./agentBuiltinFsUtils.cjs');

describe('parseFindPattern', () => {
  it('no glob chars → the path itself', () => {
    expect(utils.parseFindPattern('src')).toEqual({ basePath: 'src', glob: '', hasGlob: false });
  });

  it('glob in first segment → base . with recursive prefix', () => {
    expect(utils.parseFindPattern('*.ts')).toEqual({ basePath: '.', glob: '**/*.ts', hasGlob: true });
  });

  it('explicit recursion preserved', () => {
    expect(utils.parseFindPattern('src/**/*.ts')).toEqual({ basePath: 'src', glob: '**/*.ts', hasGlob: true });
  });

  it('glob later in path splits at first glob segment', () => {
    expect(utils.parseFindPattern('src/*.ts')).toEqual({ basePath: 'src', glob: '*.ts', hasGlob: true });
  });

  it('deep path with mid glob', () => {
    expect(utils.parseFindPattern('a/b/*.md')).toEqual({ basePath: 'a/b', glob: '*.md', hasGlob: true });
  });
});
