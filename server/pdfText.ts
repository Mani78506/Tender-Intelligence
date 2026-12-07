/**
 * Minimal, dependency-free PDF text extractor for digitally generated PDFs
 * (Word / Chrome / Tally / CA-software exports). Handles:
 *  - FlateDecode streams, object streams (ObjStm)
 *  - page → resources → font → ToUnicode CMap (bfchar / bfrange), incl. 2-byte Identity-H fonts
 *  - Tj, TJ, ', " text operators with line / word-gap heuristics
 * Scanned PDFs (images only) yield little or no text — callers should treat that as "needs OCR".
 */
import zlib from 'node:zlib';

type CMap = { map: Map<number, string>; bytes: 1 | 2 };

interface PdfObject {
  dict: string;
  stream?: Buffer;
}

function inflate(buf: Buffer): Buffer | null {
  for (const fn of [zlib.inflateSync, zlib.inflateRawSync]) {
    try {
      return fn(buf, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    } catch {
      /* try next */
    }
  }
  return null;
}

function decodeStream(dict: string, raw: Buffer): Buffer | null {
  if (/\/Filter\s*(\[\s*)?\/FlateDecode/.test(dict)) return inflate(raw);
  if (/\/Filter/.test(dict)) return null; // DCT/JBIG2/etc. = images, not text
  return raw;
}

/** Parse every indirect object, including those packed inside object streams. */
function parseObjects(buf: Buffer): Map<number, PdfObject> {
  const src = buf.toString('latin1');
  const objects = new Map<number, PdfObject>();
  const re = /(\d+)\s+\d+\s+obj\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const num = Number(m[1]);
    const start = m.index + m[0].length;
    const end = src.indexOf('endobj', start);
    if (end < 0) break;
    const body = src.slice(start, end);
    const sIdx = body.search(/stream\r?\n/);
    if (sIdx >= 0 && /^\s*<</.test(body)) {
      const dict = body.slice(0, sIdx);
      const nl = body[sIdx + 6] === '\r' ? 8 : 7;
      const dataStart = start + sIdx + nl;
      let dataEnd = src.lastIndexOf('endstream', end);
      const lenMatch = dict.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
      if (lenMatch && dataStart + Number(lenMatch[1]) <= dataEnd) dataEnd = dataStart + Number(lenMatch[1]);
      const decoded = decodeStream(dict, buf.subarray(dataStart, dataEnd));
      objects.set(num, { dict, stream: decoded ?? undefined });
    } else {
      objects.set(num, { dict: body });
    }
    re.lastIndex = end;
  }

  // Expand object streams
  for (const obj of [...objects.values()]) {
    if (!/\/Type\s*\/ObjStm/.test(obj.dict) || !obj.stream) continue;
    const n = Number(obj.dict.match(/\/N\s+(\d+)/)?.[1] ?? 0);
    const first = Number(obj.dict.match(/\/First\s+(\d+)/)?.[1] ?? 0);
    const text = obj.stream.toString('latin1');
    const header = text.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n; i++) {
      const num = header[i * 2];
      const off = first + header[i * 2 + 1];
      const next = i + 1 < n ? first + header[(i + 1) * 2 + 1] : text.length;
      if (!objects.has(num)) objects.set(num, { dict: text.slice(off, next) });
    }
  }
  return objects;
}

const ref = (s: string | undefined) => (s ? Number(s) : undefined);

/** Resolve a dict value that may be inline (<<…>>) or an indirect reference. */
function resolveDict(objects: Map<number, PdfObject>, dict: string, key: string): string {
  const inline = new RegExp(`/${key}\\s*<<`).exec(dict);
  if (inline) {
    // grab balanced << … >>
    let depth = 0;
    const start = inline.index + inline[0].length - 2;
    for (let i = start; i < dict.length - 1; i++) {
      if (dict[i] === '<' && dict[i + 1] === '<') { depth++; i++; }
      else if (dict[i] === '>' && dict[i + 1] === '>') { depth--; i++; if (depth === 0) return dict.slice(start, i + 1); }
    }
    return dict.slice(start);
  }
  const r = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(dict);
  return r ? objects.get(Number(r[1]))?.dict ?? '' : '';
}

function hexToBytes(hex: string): number[] {
  const clean = hex.replace(/[^0-9a-fA-F]/g, '');
  const padded = clean.length % 2 ? clean + '0' : clean;
  const out: number[] = [];
  for (let i = 0; i < padded.length; i += 2) out.push(parseInt(padded.slice(i, i + 2), 16));
  return out;
}

function utf16(hex: string): string {
  const b = hexToBytes(hex);
  let s = '';
  for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]);
  return s;
}

function parseCMap(text: string): CMap {
  const map = new Map<number, string>();
  let bytes: 1 | 2 = 1;
  const range = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(text);
  if (range && /<[0-9a-fA-F]{4}>/.test(range[1])) bytes = 2;
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const p of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      map.set(parseInt(p[1], 16), utf16(p[2]));
      if (p[1].length >= 4) bytes = 2;
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const p of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]+>|\[[^\]]*\])/g)) {
      const lo = parseInt(p[1], 16), hi = parseInt(p[2], 16);
      if (p[1].length >= 4) bytes = 2;
      if (p[3].startsWith('[')) {
        const items = [...p[3].matchAll(/<([0-9a-fA-F]+)>/g)].map((x) => utf16(x[1]));
        items.forEach((v, i) => map.set(lo + i, v));
      } else {
        const base = utf16(p[3].slice(1, -1));
        for (let c = lo; c <= hi && c - lo < 65536; c++) {
          map.set(c, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + (c - lo)));
        }
      }
    }
  }
  return { map, bytes };
}

function decodeBytes(bytes: number[], cmap: CMap | undefined): string {
  if (!cmap) return String.fromCharCode(...bytes);
  let s = '';
  if (cmap.bytes === 2) {
    for (let i = 0; i + 1 < bytes.length; i += 2) s += cmap.map.get((bytes[i] << 8) | bytes[i + 1]) ?? '';
  } else {
    for (const b of bytes) s += cmap.map.get(b) ?? String.fromCharCode(b);
  }
  return s;
}

function literalToBytes(str: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (c !== '\\') { out.push(c.charCodeAt(0) & 0xff); continue; }
    const n = str[++i];
    if (n === undefined) break;
    const esc: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
    if (n in esc) out.push(esc[n]);
    else if (/[0-7]/.test(n)) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(str[i + 1] ?? '')) oct += str[++i];
      out.push(parseInt(oct, 8) & 0xff);
    } else if (n === '\r' || n === '\n') { if (n === '\r' && str[i + 1] === '\n') i++; }
    else out.push(n.charCodeAt(0));
  }
  return out;
}

/** Tokenise a content stream and emit text. */
function contentToText(content: string, fonts: Map<string, CMap | undefined>): string {
  let out = '';
  let font: CMap | undefined;
  const stack: string[] = [];
  let i = 0;
  const len = content.length;
  const pushText = (s: string) => { out += s; };

  while (i < len) {
    const c = content[i];
    if (c === '(') {
      let depth = 1, j = i + 1, s = '';
      while (j < len && depth > 0) {
        const ch = content[j];
        if (ch === '\\') { s += ch + content[j + 1]; j += 2; continue; }
        if (ch === '(') depth++;
        else if (ch === ')') { depth--; if (depth === 0) break; }
        s += ch; j++;
      }
      stack.push('S' + decodeBytes(literalToBytes(s), font));
      i = j + 1;
    } else if (c === '<' && content[i + 1] !== '<') {
      const j = content.indexOf('>', i);
      stack.push('S' + decodeBytes(hexToBytes(content.slice(i + 1, j)), font));
      i = j + 1;
    } else if (c === '[') {
      stack.push('[');
      i++;
    } else if (c === ']') {
      // collapse array into one string, adding spaces for large negative kerning
      let s = '';
      const items: string[] = [];
      while (stack.length && stack[stack.length - 1] !== '[') items.unshift(stack.pop()!);
      stack.pop();
      for (const it of items) {
        if (it.startsWith('S')) s += it.slice(1);
        else if (Number(it) < -180) s += ' ';
      }
      stack.push('S' + s);
      i++;
    } else if (/\s/.test(c)) {
      i++;
    } else if (c === '%') {
      while (i < len && content[i] !== '\n' && content[i] !== '\r') i++;
    } else {
      let j = i;
      if (c === '/') j++;
      while (j < len && !/[\s()<>[\]/%]/.test(content[j])) j++;
      if (j === i) j++;
      const tok = content.slice(i, j);
      i = j;
      if (tok.startsWith('/') || /^[-+.\d]/.test(tok)) { stack.push(tok); continue; }
      switch (tok) {
        case 'Tf': {
          const name = stack[stack.length - 2];
          if (name?.startsWith('/')) font = fonts.get(name.slice(1));
          break;
        }
        case 'Tj':
        case 'TJ': {
          const top = stack[stack.length - 1];
          if (top?.startsWith('S')) pushText(top.slice(1));
          break;
        }
        case "'":
        case '"': {
          const top = stack[stack.length - 1];
          out += '\n';
          if (top?.startsWith('S')) pushText(top.slice(1));
          break;
        }
        case 'Td':
        case 'TD': {
          const ty = Number(stack[stack.length - 1]);
          const tx = Number(stack[stack.length - 2]);
          if (Math.abs(ty) > 0.5) out += '\n';
          // Same-line move is usually a kerning split inside a word (marked here, resolved after parsing)
          else if (tx > 1 && !out.endsWith(' ')) out += '\u0001';
          break;
        }
        case 'T*':
        case 'ET':
          out += '\n';
          break;
        case 'Tm':
          if (!out.endsWith('\n')) out += '\n';
          break;
        case 'BT':
          break;
      }
      stack.length = 0;
    }
  }
  return out;
}

export function extractPdfText(buf: Buffer): { text: string; pages: number } {
  const objects = parseObjects(buf);
  const cmapCache = new Map<number, CMap | undefined>();

  const fontCMap = (fontDict: string): CMap | undefined => {
    const r = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(fontDict);
    if (!r) return undefined;
    const num = Number(r[1]);
    if (!cmapCache.has(num)) {
      const stream = objects.get(num)?.stream;
      cmapCache.set(num, stream ? parseCMap(stream.toString('latin1')) : undefined);
    }
    return cmapCache.get(num);
  };

  const pageNums = [...objects.entries()].filter(([, o]) => /\/Type\s*\/Page(?!s)\b/.test(o.dict)).map(([n]) => n).sort((a, b) => a - b);
  const pageTexts: string[] = [];

  for (const pn of pageNums) {
    const page = objects.get(pn)!;
    // Resources may be inherited from the parent Pages node
    let resources = resolveDict(objects, page.dict, 'Resources');
    if (!resources) {
      const parent = ref(/\/Parent\s+(\d+)\s+\d+\s+R/.exec(page.dict)?.[1]);
      if (parent !== undefined) resources = resolveDict(objects, objects.get(parent)?.dict ?? '', 'Resources');
    }
    const fontRes = resolveDict(objects, resources, 'Font');
    const fonts = new Map<string, CMap | undefined>();
    for (const f of fontRes.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
      fonts.set(f[1], fontCMap(objects.get(Number(f[2]))?.dict ?? ''));
    }

    const contentsMatch = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(page.dict);
    if (!contentsMatch) continue;
    const refs = [...contentsMatch[1].matchAll(/(\d+)\s+\d+\s+R/g)].map((x) => Number(x[1]));
    let content = '';
    for (const r of refs) content += (objects.get(r)?.stream?.toString('latin1') ?? '') + '\n';
    pageTexts.push(contentToText(content, fonts));
  }

  const text = pageTexts
    .join('\n\n')
    .replace(/\u0000/g, '')
    // kerning split between letters/digits → join; elsewhere → space
    .replace(/([\p{L}\p{N}])\u0001(?=[\p{L}\p{N}])/gu, '$1')
    .replace(/\u0001/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { text, pages: pageNums.length };
}
