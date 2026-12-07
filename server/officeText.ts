/**
 * Dependency-free text extraction for Office Open XML files (.docx, .xlsx) using node:zlib.
 * Tables are kept as rows: "cell | cell | cell" per line, so NIT quantity tables stay parseable.
 */
import zlib from 'node:zlib';

/** Minimal ZIP reader: returns the named entries (stored or deflated). */
export function readZipEntries(buf: Buffer, want: (name: string) => boolean): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  // End of central directory record (search backwards; comment can be up to 64 KB)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a ZIP file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (!want(name)) continue;
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(start, start + compSize);
    try {
      out.set(name, method === 0 ? Buffer.from(data) : method === 8 ? zlib.inflateRawSync(data) : Buffer.alloc(0));
    } catch {
      /* skip corrupt entry */
    }
  }
  return out;
}

const decodeXml = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&amp;/g, '&');

/** Word document → text; table cells joined with " | ", one table row per line. */
export function docxToText(buf: Buffer): string {
  const entries = readZipEntries(buf, (n) => n === 'word/document.xml');
  let xml = entries.get('word/document.xml')?.toString('utf8') ?? '';
  if (!xml) return '';
  // Inside a cell, paragraph breaks become spaces so a cell stays on one line
  xml = xml.replace(/<w:tc\b[\s\S]*?<\/w:tc>/g, (cell) => cell.replace(/<\/w:p>/g, ' '));
  xml = xml
    .replace(/<w:tab\/>/g, ' ')
    .replace(/<w:br[^>]*\/>/g, ' ')
    .replace(/<\/w:tc>/g, ' | ')
    .replace(/<\/w:tr>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeXml(xml)
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').replace(/\s*\|\s*$/, '').trim())
    .filter(Boolean)
    .join('\n');
}

/** Excel workbook → text (every sheet; cells joined with " | " per row). */
export function xlsxToText(buf: Buffer): string {
  const entries = readZipEntries(buf, (n) => n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const shared = [...(entries.get('xl/sharedStrings.xml')?.toString('utf8') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    decodeXml(m[1].replace(/<[^>]+>/g, ''))
  );
  const lines: string[] = [];
  for (const [name, data] of [...entries].filter(([n]) => n.startsWith('xl/worksheets/')).sort()) {
    lines.push(`# ${name.split('/').pop()}`);
    for (const row of data.toString('utf8').matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [...row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)].map(([, attrs, inner]) => {
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? '';
        return /t="s"/.test(attrs) ? shared[Number(v)] ?? '' : decodeXml(v);
      });
      const line = cells.map((c) => c.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | ');
      if (line) lines.push(line);
    }
  }
  return lines.join('\n');
}
