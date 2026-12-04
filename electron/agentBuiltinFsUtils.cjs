// ---------------------------------------------------------------------------
// SSH read, grep and glob settings
// ---------------------------------------------------------------------------
const MAX_READ_BYTES = 256 * 1024 * 1024; // in-memory guard only

const GREP_CONTEXT_LINES = 3;
const GREP_FILE_PAGE = 20;         // files per page
const GREP_TOTAL_CAP = 2000;

const GLOB_DEFAULT_LIMIT = 200;
const GLOB_MAX_LIMIT = 200;

// ---------------------------------------------------------------------------
// find-pattern parsing (pi path-utils parseFindPattern)
// ---------------------------------------------------------------------------

const GLOB_CHARS = /[*?[{]/;

/**
 * Split a find/grep path into { basePath, glob, hasGlob }:
 * - glob in the first segment => base '.' plus a recursive prefix unless present
 */
function parseFindPattern(entry) {
  const input = String(entry || '').trim();
  if (!input) return { basePath: '', glob: '', hasGlob: false };
  const normalized = input.replace(/\\/g, '/');
  const segments = normalized.split('/');
  const firstGlobIdx = segments.findIndex((s) => GLOB_CHARS.test(s));
  if (firstGlobIdx === -1) {
    return { basePath: input, glob: '', hasGlob: false };
  }
  if (firstGlobIdx === 0) {
    let glob = normalized;
    if (!glob.startsWith('**/')) glob = '**/' + glob;
    return { basePath: '.', glob, hasGlob: true };
  }
  const base = segments.slice(0, firstGlobIdx).join('/');
  const glob = segments.slice(firstGlobIdx).join('/');
  return { basePath: base, glob, hasGlob: true };
}

// ---------------------------------------------------------------------------
// Binary file detection (unchanged)
// ---------------------------------------------------------------------------

/** Pure buffer classification (first ≤4096 bytes) — shared by local and SFTP read. */
function classifyBufferAsBinary(buffer) {
  const view = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (view.length === 0) return false;

  let zeroBytes = 0;
  let evenZeros = 0;
  let oddZeros = 0;
  let nonPrintable = 0;

  for (let i = 0; i < view.length; i++) {
    const b = view[i];

    if (b === 0) {
      zeroBytes++;
      if (i % 2 === 0) evenZeros++;
      else oddZeros++;
      continue;
    }
    if (b === 9 || b === 10 || b === 13) continue;
    if (b >= 32 && b <= 126) continue;
    if (b >= 128) continue;
    nonPrintable++;
  }

  if (zeroBytes > 0) {
    const evenSlots = Math.ceil(view.length / 2);
    const oddSlots = Math.floor(view.length / 2);
    const evenZeroRatio = evenSlots > 0 ? evenZeros / evenSlots : 0;
    const oddZeroRatio = oddSlots > 0 ? oddZeros / oddSlots : 0;
    if (evenZeroRatio > 0.7 || oddZeroRatio > 0.7) return false;
    if (zeroBytes / view.length > 0.05) return true;
  }

  return nonPrintable / view.length > 0.3;
}

module.exports = {
  MAX_READ_BYTES,
  GREP_CONTEXT_LINES,
  GREP_FILE_PAGE,
  GREP_TOTAL_CAP,
  GLOB_DEFAULT_LIMIT,
  GLOB_MAX_LIMIT,
  classifyBufferAsBinary,
  parseFindPattern,
};
