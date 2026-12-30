import { inflateSync } from 'node:zlib';

/** Text drawn in a report PDF: pdf-lib writes hex strings inside deflated streams. */
export function pdfText(bytes) {
  const buf = Buffer.from(bytes);
  let out = '';
  let from = 0;
  for (;;) {
    const start = buf.indexOf('stream\n', from);
    if (start < 0) break;
    const end = buf.indexOf('endstream', start);
    if (end < 0) break;
    try {
      const inflated = inflateSync(buf.subarray(start + 7, end)).toString('latin1');
      for (const m of inflated.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) out += `${Buffer.from(m[1], 'hex').toString('latin1')}\n`;
    } catch {
      // not a deflated content stream
    }
    from = end + 9;
  }
  return out;
}

/** Every stream of the file, inflated where it is deflated: pdf-lib keeps the file's properties in one. */
function pdfStreams(bytes) {
  const buf = Buffer.from(bytes);
  let out = '';
  let from = 0;
  for (;;) {
    const start = buf.indexOf('stream\n', from);
    if (start < 0) break;
    const end = buf.indexOf('endstream', start);
    if (end < 0) break;
    try {
      out += `${inflateSync(buf.subarray(start + 7, end)).toString('latin1')}\n`;
    } catch {
      // not deflated: the raw bytes are searched as they are
    }
    from = end + 9;
  }
  return out;
}

/**
 * Everything a reader or a file manager can show: the drawn text and the file's own properties
 * (title, author, creator, producer), which are stored as plain text or as UTF-16 hex.
 */
export function pdfMentions(bytes, word) {
  const needle = word.toLowerCase();
  const hex16 = Buffer.from(word, 'utf16le').swap16().toString('hex').toLowerCase();
  const all = `${pdfText(bytes)}\n${Buffer.from(bytes).toString('latin1')}\n${pdfStreams(bytes)}`.toLowerCase();
  return all.includes(needle) || all.includes(hex16);
}
