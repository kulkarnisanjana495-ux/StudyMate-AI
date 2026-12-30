import { inflateRawSync } from 'node:zlib';

const MAX_XML_ENTRY_SIZE = 16_000_000;
const MAX_ZIP_ENTRIES = 20_000;
const ZIP_END_SIGNATURE = 0x06054b50;
const ZIP_CENTRAL_SIGNATURE = 0x02014b50;
const ZIP_LOCAL_SIGNATURE = 0x04034b50;
const WRAPPER_ELEMENTS = new Set(['sdt', 'sdtcontent', 'customxml', 'ins', 'del', 'smarttag']);

const findEndOfCentralDirectory = (buffer) => {
  const earliest = Math.max(0, buffer.length - 22 - 0xffff);
  for (let offset = buffer.length - 22; offset >= earliest; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_END_SIGNATURE) return offset;
  }
  return -1;
};

const getZipEntries = (buffer) => {
  const endOffset = findEndOfCentralDirectory(buffer);
  if (endOffset < 0) throw new Error('DOCX_CORRUPTED');
  const entryCount = buffer.readUInt16LE(endOffset + 10);
  let cursor = buffer.readUInt32LE(endOffset + 16);
  if (entryCount > MAX_ZIP_ENTRIES) throw new Error('DOCX_TOO_LARGE');

  const entries = new Map();
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== ZIP_CENTRAL_SIGNATURE) {
      throw new Error('DOCX_CORRUPTED');
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const recordEnd = cursor + 46 + nameLength + extraLength + commentLength;
    if (recordEnd > buffer.length) throw new Error('DOCX_CORRUPTED');
    const name = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(cursor + 46, cursor + 46 + nameLength));
    entries.set(name, { method, compressedSize, uncompressedSize, localOffset });
    cursor = recordEnd;
  }
  return entries;
};

const readZipEntry = (buffer, entry) => {
  if (!entry || entry.localOffset + 30 > buffer.length
    || buffer.readUInt32LE(entry.localOffset) !== ZIP_LOCAL_SIGNATURE) throw new Error('DOCX_CORRUPTED');
  if (entry.uncompressedSize > MAX_XML_ENTRY_SIZE) throw new Error('DOCX_TOO_LARGE');
  const nameLength = buffer.readUInt16LE(entry.localOffset + 26);
  const extraLength = buffer.readUInt16LE(entry.localOffset + 28);
  const dataOffset = entry.localOffset + 30 + nameLength + extraLength;
  const dataEnd = dataOffset + entry.compressedSize;
  if (dataEnd > buffer.length) throw new Error('DOCX_CORRUPTED');
  const compressed = buffer.subarray(dataOffset, dataEnd);
  let result;
  if (entry.method === 0) result = compressed;
  else if (entry.method === 8) result = inflateRawSync(compressed, { maxOutputLength: MAX_XML_ENTRY_SIZE });
  else throw new Error('DOCX_UNSUPPORTED_COMPRESSION');
  if (result.length !== entry.uncompressedSize) throw new Error('DOCX_CORRUPTED');
  return new TextDecoder('utf-8', { fatal: true }).decode(result);
};

const decodeXmlEntities = (value) => value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, value) => {
  if (value === 'amp') return '&';
  if (value === 'lt') return '<';
  if (value === 'gt') return '>';
  if (value === 'quot') return '"';
  if (value === 'apos') return "'";
  const numeric = value[1].toLowerCase() === 'x'
    ? Number.parseInt(value.slice(2), 16)
    : Number.parseInt(value.slice(1), 10);
  return Number.isFinite(numeric) && numeric <= 0x10ffff ? String.fromCodePoint(numeric) : entity;
});

const localName = (qualifiedName) => qualifiedName.split(':').pop().toLowerCase();

const parseXmlTree = (xml) => {
  const root = { name: '', localName: '', attributes: {}, children: [] };
  const stack = [root];
  const tokens = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<([^>]+)>|([^<]+)/g;
  let match;
  while ((match = tokens.exec(xml))) {
    if (match[0].startsWith('<!--') || match[0].startsWith('<?')) continue;
    if (match[1] !== undefined) {
      stack[stack.length - 1].children.push({ text: match[1], children: [] });
      continue;
    }
    if (match[3] !== undefined) {
      const text = decodeXmlEntities(match[3]);
      if (text.trim() || stack[stack.length - 1].localName === 't') {
        stack[stack.length - 1].children.push({ text, children: [] });
      }
      continue;
    }

    const tag = match[2].trim();
    if (tag.startsWith('!')) continue;
    if (tag.startsWith('/')) {
      const closingName = localName(tag.slice(1).trim());
      if (stack.length < 2 || stack[stack.length - 1].localName !== closingName) throw new Error('DOCX_CORRUPTED');
      stack.pop();
      continue;
    }

    const selfClosing = tag.endsWith('/');
    const content = selfClosing ? tag.slice(0, -1).trim() : tag;
    const nameMatch = content.match(/^([^\s/]+)/);
    if (!nameMatch) throw new Error('DOCX_CORRUPTED');
    const attributes = {};
    const attributePattern = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let attributeMatch;
    while ((attributeMatch = attributePattern.exec(content.slice(nameMatch[0].length))) !== null) {
      attributes[localName(attributeMatch[1])] = decodeXmlEntities(attributeMatch[2] ?? attributeMatch[3] ?? '');
    }
    const node = {
      name: nameMatch[1],
      localName: localName(nameMatch[1]),
      attributes,
      children: [],
    };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) stack.push(node);
  }
  if (stack.length !== 1) throw new Error('DOCX_CORRUPTED');
  return root;
};

const getChildren = (node, target) => (node?.children || []).filter((child) => child.localName === target);

const descendants = (node, target) => {
  const matches = [];
  for (const child of node?.children || []) {
    if (child.localName === target) matches.push(child);
    matches.push(...descendants(child, target));
  }
  return matches;
};

const nodeText = (node) => {
  if (typeof node.text === 'string') return node.text;
  if (node.localName === 'tab') return ' ';
  if (node.localName === 'br' || node.localName === 'cr') return '\n';
  return (node.children || []).map(nodeText).join('');
};

const normalizeParagraph = (paragraph) => nodeText(paragraph)
  .replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '')
  .replace(/\s+/g, ' ')
  .trim();

const collectWrappedChildren = (node, name) => (node.children || []).flatMap((child) => {
  if (child.localName === name) return [child];
  return WRAPPER_ELEMENTS.has(child.localName) ? collectWrappedChildren(child, name) : [];
});

const cellText = (cell) => collectWrappedChildren(cell, 'p')
  .map(normalizeParagraph)
  .filter(Boolean)
  .join(' / ');

const tableRows = (table) => {
  const previousMergeValues = [];
  return collectWrappedChildren(table, 'tr').map((row) => {
    const values = [];
    for (const cell of collectWrappedChildren(row, 'tc')) {
      const index = values.length;
      const merge = descendants(cell, 'vmerge')[0];
      const continues = merge && (!merge.attributes.val || merge.attributes.val === 'continue');
      const gridSpan = Number(descendants(cell, 'gridspan')[0]?.attributes.val) || 1;
      const value = cellText(cell);
      const resolved = continues ? previousMergeValues[index] || value : value;
      if (!continues) previousMergeValues[index] = value;
      values.push(resolved, ...Array.from({ length: Math.max(0, gridSpan - 1) }, () => ''));
    }
    return values.join(' | ').trim();
  }).filter(Boolean);
};

const collectBodyBlocks = (container, lines) => {
  for (const child of container.children || []) {
    if (child.localName === 'p') {
      const text = normalizeParagraph(child);
      if (text) lines.push('=== PARAGRAPH ===', text);
    } else if (child.localName === 'tbl') {
      lines.push('=== TABLE ===', ...tableRows(child));
    } else if (WRAPPER_ELEMENTS.has(child.localName)) {
      collectBodyBlocks(child, lines);
    }
  }
};

export function extractDocxTextFromBuffer(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buffer.length < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) throw new Error('DOCUMENT_SIGNATURE_MISMATCH');
  const entries = getZipEntries(buffer);
  const contentTypesXml = readZipEntry(buffer, entries.get('[Content_Types].xml'));
  const documentXml = readZipEntry(buffer, entries.get('word/document.xml'));
  if (!contentTypesXml.includes('wordprocessingml.document.main+xml')) throw new Error('DOCX_CORRUPTED');
  const root = parseXmlTree(documentXml);
  const body = descendants(root, 'body')[0];
  if (!body) throw new Error('DOCX_CORRUPTED');
  const lines = [];
  collectBodyBlocks(body, lines);
  const text = lines.join('\n').trim();
  if (!text) throw new Error('DOCX_EMPTY');
  return text;
};

const pdfPageText = async (pdfjs, data) => {
  const loadingTask = pdfjs.getDocument({ data, isEvalSupported: false, useSystemFonts: true });
  let length = 0;
  const pages = [];
  try {
    const pdf = await loadingTask.promise;
    if (pdf.numPages > 60) throw new Error('DOCUMENT_TOO_MANY_PAGES');
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const rows = [];
      for (const item of content.items) {
        if (typeof item.str !== 'string' || !item.str.trim()) continue;
        const x = Number(item.transform?.[4]) || 0;
        const y = Number(item.transform?.[5]) || 0;
        let row = rows.find((candidate) => Math.abs(candidate.y - y) < 3);
        if (!row) {
          row = { y, items: [] };
          rows.push(row);
        }
        row.items.push({ x, width: item.width, text: item.str.trim() });
      }
      const lines = rows
        .sort((left, right) => right.y - left.y)
        .map((row) => {
          const items = row.items.sort((left, right) => left.x - right.x);
          let previousRight = null;
          return items.map((item) => {
            const separator = previousRight === null ? '' : item.x - previousRight > 10 ? ' | ' : item.x - previousRight < 0.5 ? '' : ' ';
            previousRight = item.x + (item.width || item.text.length * 4);
            return `${separator}${item.text}`;
          }).join('').trim();
        })
        .filter(Boolean);
      const text = lines.join('\n');
      if (!/[A-Za-z]{2}/.test(text)) throw new Error('PDF_NO_TEXT');
      length += text.length;
      if (length > 700_000) throw new Error('FILE_TOO_LARGE');
      pages.push(text);
      page.cleanup();
    }
  } finally {
    await loadingTask.destroy();
  }
  return pages.map((page, index) => `=== PAGE ${index + 1} ===\n${page}`).join('\n').trim();
};

export async function extractPdfTextFromBuffer(input) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (!buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new Error('DOCUMENT_SIGNATURE_MISMATCH');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfPageText(pdfjs, new Uint8Array(buffer));
}

export async function extractTimetableTextFromSavedDocument(fileData, mimeType) {
  const buffer = Buffer.from(await fileData.arrayBuffer());
  if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return extractDocxTextFromBuffer(buffer);
  }
  if (mimeType === 'application/pdf') return extractPdfTextFromBuffer(buffer);
  return '';
}
