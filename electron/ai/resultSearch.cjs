const { Worker, parentPort, workerData } = require('node:worker_threads');
const Database = require('better-sqlite3');
const { estimateTokens, textPrefix } = require('./contextTokens.cjs');

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

function *resultWindows(text) {
  for (const paragraph of text.matchAll(/[^\n]+/g)) {
    const line = paragraph[0];
    for (let start = 0; start < line.length;) {
      const window = textPrefix(line.slice(start, start + 1200), 300);
      if (!window) break;
      yield { offset: paragraph.index + start, endOffset: paragraph.index + start + window.length, body: window.toLowerCase() };
      // Overlap long lines to keep matches across a chunk boundary.
      start += window.length > 240 && start + window.length < line.length ? window.length - 80 : window.length;
      if (/[\uDC00-\uDFFF]/.test(line[start] || '')) start++;
    }
  }
}

function rankResultPassages(text, query, maxTokens) {
  const phrase = query.trim().toLowerCase().slice(0, 512);
  if (!phrase || maxTokens < 24) return [];
  const words = Array.from(segmenter.segment(phrase))
    .filter(({ segment, isWordLike }) => isWordLike && (segment.length > 1 || /[^\x00-\x7f]/.test(segment)))
    .map(({ segment }) => segment);
  const terms = [...new Set([phrase, ...words])].slice(0, 33);
  const indexedTerms = terms.filter((term) => [...term].length >= 3 && !term.includes('\0'));
  const shortTerms = terms.filter((term) => !indexedTerms.includes(term));
  const db = new Database(':memory:');
  let candidates;
  try {
    db.exec("CREATE VIRTUAL TABLE windows USING fts5(body, offset UNINDEXED, endOffset UNINDEXED, tokenize='trigram case_sensitive 1')");
    const insert = db.prepare('INSERT INTO windows VALUES (@body, @offset, @endOffset)');
    db.transaction(() => {
      for (const row of resultWindows(text)) insert.run(row);
    })();
    candidates = indexedTerms.length ? db.prepare(
      'SELECT offset, endOffset, body FROM windows WHERE windows MATCH ? ORDER BY instr(body, ?) = 0, bm25(windows), rowid LIMIT 32',
    ).all(indexedTerms.map((term) => '"' + term.replaceAll('"', '""') + '"').join(' OR '), phrase) : [];
    // SQLite's trigram index starts at three code points. Keep short queries
    // such as Chinese words matching literal substrings too.
    if (shortTerms.length) {
      const predicates = shortTerms.map(() => 'instr(body, ?) > 0').join(' OR ');
      candidates.push(...db.prepare(
        `SELECT offset, endOffset, body FROM windows WHERE ${predicates} ORDER BY rowid LIMIT 32`,
      ).all(...shortTerms));
    }
  } finally {
    db.close();
  }

  const passages = [];
  let remaining = maxTokens;
  for (const { offset, endOffset, body } of candidates) {
    if (remaining < 24 || passages.length >= 5) break;
    if (passages.some((passage) => offset < passage.endOffset && endOffset > passage.offset)) continue;
    // Center small excerpts around a matching term.
    const phraseOffset = body.indexOf(phrase);
    const hits = terms.map((term) => body.indexOf(term)).filter((index) => index >= 0);
    const matchOffset = phraseOffset >= 0 ? phraseOffset : Math.min(...hits);
    const excerptOffset = Math.max(offset, offset + matchOffset - Math.min(160, Math.floor(remaining / 3)));
    const safeOffset = /[\uDC00-\uDFFF]/.test(text[excerptOffset] || '') ? excerptOffset - 1 : excerptOffset;
    const content = textPrefix(text.slice(safeOffset, endOffset + 200), Math.min(450, remaining));
    passages.push({ offset: safeOffset, endOffset: safeOffset + content.length, content });
    remaining -= estimateTokens(content);
  }
  return passages.sort((a, b) => a.offset - b.offset);
}

async function findResultPassages(text, query, maxTokens, signal) {
  signal?.throwIfAborted();
  if (text.length < 48 * 1024) return rankResultPassages(text, query, maxTokens);
  const worker = new Worker(__filename, { workerData: { task: 'rank-result-passages', text, query, maxTokens } });
  let onAbort;
  try {
    return await new Promise((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', (code) => reject(new Error('Result search exited early: ' + code)));
    });
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await worker.terminate();
  }
}

if (parentPort && workerData?.task === 'rank-result-passages') {
  const { text, query, maxTokens } = workerData;
  parentPort.postMessage(rankResultPassages(text, query, maxTokens));
}

module.exports = { findResultPassages };
