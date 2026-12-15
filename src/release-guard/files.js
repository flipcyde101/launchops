import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function localPath(value) {
  if (typeof value !== 'string' || !value.trim() || /^[\\/]{2}/.test(value) ||
      /[:\x00-\x1f]/.test(value.replace(/^[a-zA-Z]:[\\/]/, ''))) {
    throw new Error('Expected a local path');
  }
  const file = path.resolve(value);
  const root = path.parse(file).root;
  if (/^[\\/]{2}/.test(root)) throw new Error('Network path');
  let current = root;
  for (const part of file.slice(root.length).split(path.sep)) {
    if (/^(?:con|prn|aux|nul|(?:com|lpt)\d)(?:\.|$)/i.test(part) || /[. ]$/.test(part)) {
      throw new Error('Ambiguous file name');
    }
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Link in path');
  }
  return file;
}

// Read one regular file through one handle. Keep large media out of memory.
function readLocal(file, consume, limit = Number.MAX_SAFE_INTEGER) {
  const resolved = localPath(file);
  const before = fs.lstatSync(resolved, { bigint: true });
  if (!before.isFile() || !before.size || before.size > limit) throw new Error('Invalid file');
  const fd = fs.openSync(resolved, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const chunk = Buffer.allocUnsafe(128 * 1024);
    let total = 0;
    for (;;) {
      const size = fs.readSync(fd, chunk);
      if (!size) break;
      total += size;
      if (total > before.size) throw new Error('File grew');
      consume(chunk.subarray(0, size));
    }
    const after = fs.lstatSync(resolved, { bigint: true });
    const handle = fs.fstatSync(fd, { bigint: true });
    if (BigInt(total) !== before.size || ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].some(key =>
      before[key] !== handle[key] || handle[key] !== after[key])) {
      throw new Error('File changed');
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function hashMedia(baseDir, relative) {
  if (!baseDir || path.win32.isAbsolute(relative) || /[:\\\x00-\x1f]/.test(relative) ||
      relative.split('/').some(part => !part || part === '..' || part === '.')) {
    throw new Error('Expected a relative media path');
  }
  const hash = createHash('sha256');
  readLocal(path.join(localPath(baseDir), relative), chunk => hash.update(chunk));
  return hash.digest('hex');
}

export function readDocument(file) {
  const chunks = [];
  readLocal(file, chunk => chunks.push(Buffer.from(chunk)), 4 * 1024 * 1024);
  const source = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  // JSON.parse silently keeps the last duplicate key. Count syntactic keys in
  // the already validated JSON, including differently escaped spellings.
  let keys = 0;
  const document = JSON.parse(source, (key, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) keys += Object.keys(value).length;
    return value;
  });
  for (const token of source.matchAll(/"(?:\\.|[^"\\])*"(\s*:)?/g)) {
    if (token[1]) keys--;
  }
  if (keys) throw new SyntaxError('Duplicate object key');
  return document;
}
