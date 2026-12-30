const findEndOfCentralDirectory = (view: DataView) => {
  const earliest = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let offset = view.byteLength - 22; offset >= earliest; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) return offset;
  }
  return -1;
};

const MAX_DOCUMENT_XML_SIZE = 16_000_000;

type ZipEntry = { method: number; compressedSize: number; uncompressedSize: number; localOffset: number };

const readZipEntryText = async (buffer: ArrayBuffer, view: DataView, entry: ZipEntry) => {
  if (view.getUint32(entry.localOffset, true) !== 0x04034b50) throw new Error('DOCX_CORRUPTED');
  if (entry.uncompressedSize > MAX_DOCUMENT_XML_SIZE) throw new Error('DOCX_TOO_LARGE');
  const localNameLength = view.getUint16(entry.localOffset + 26, true);
  const localExtraLength = view.getUint16(entry.localOffset + 28, true);
  const dataOffset = entry.localOffset + 30 + localNameLength + localExtraLength;
  const compressed = new Uint8Array(buffer, dataOffset, entry.compressedSize);
  if (entry.method === 0) return new TextDecoder('utf-8', { fatal: true }).decode(compressed);
  if (entry.method !== 8 || typeof DecompressionStream === 'undefined') throw new Error('DOCX_UNSUPPORTED_COMPRESSION');
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new TextDecoder('utf-8', { fatal: true }).decode(await new Response(stream).arrayBuffer());
};

const readDocumentXml = async (buffer: ArrayBuffer) => {
  const view = new DataView(buffer);
  const endOffset = findEndOfCentralDirectory(view);
  if (endOffset < 0) throw new Error('DOCX_CORRUPTED');
  const entryCount = view.getUint16(endOffset + 10, true);
  let cursor = view.getUint32(endOffset + 16, true);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let documentEntry: ZipEntry | null = null;
  let contentTypesEntry: ZipEntry | null = null;

  for (let index = 0; index < entryCount; index += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error('DOCX_CORRUPTED');
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = decoder.decode(new Uint8Array(buffer, cursor + 46, nameLength));
    const entry = { method, compressedSize, uncompressedSize, localOffset };
    if (name === 'word/document.xml') documentEntry = entry;
    if (name === '[Content_Types].xml') contentTypesEntry = entry;
    cursor += 46 + nameLength + extraLength + commentLength;
  }

  if (!contentTypesEntry || !documentEntry) throw new Error('DOCX_CORRUPTED');
  const [contentTypesXml, documentXml] = await Promise.all([
    readZipEntryText(buffer, view, contentTypesEntry),
    readZipEntryText(buffer, view, documentEntry),
  ]);
  const contentTypes = new DOMParser().parseFromString(contentTypesXml, 'application/xml');
  const hasWordDocumentType = Array.from(contentTypes.getElementsByTagNameNS('*', 'Override')).some((entry) => (
    entry.getAttribute('PartName') === '/word/document.xml'
    && entry.getAttribute('ContentType') === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
  ));
  if (contentTypes.querySelector('parsererror') || !hasWordDocumentType) throw new Error('DOCX_CORRUPTED');
  return documentXml;
};

const nodeText = (node: Element): string => {
  let value = '';
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const element = child as Element;
    if (element.localName === 't') value += element.textContent || '';
    else if (element.localName === 'tab') value += ' ';
    else if (element.localName === 'br' || element.localName === 'cr') value += '\n';
    else value += nodeText(element);
  }
  return value;
};

const paragraphText = (paragraph: Element) => nodeText(paragraph).replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, '').replace(/\s+/g, ' ').trim();

const cellBlocks = (container: Element): string[] => Array.from(container.children).flatMap((child) => {
  if (child.localName === 'p') return [paragraphText(child)];
  if (child.localName === 'tbl') return tableRows(child);
  return cellBlocks(child);
});

const cellText = (cell: Element) => cellBlocks(cell).filter(Boolean).join(' / ');

const tableRows = (table: Element) => {
  const rows: Element[] = [];
  const collectRows = (container: Element) => {
    for (const child of Array.from(container.children)) {
      if (child.localName === 'tr') rows.push(child);
      else if (['sdt', 'sdtContent', 'customXml', 'ins', 'del', 'smartTag'].includes(child.localName)) collectRows(child);
    }
  };
  collectRows(table);
  const verticalMergeValues: string[] = [];
  return rows.map((row) => {
    const cells: Element[] = [];
    const collectCells = (container: Element) => {
      for (const child of Array.from(container.children)) {
        if (child.localName === 'tc') cells.push(child);
        else if (['sdt', 'sdtContent', 'customXml', 'ins', 'del', 'smartTag'].includes(child.localName)) collectCells(child);
      }
    };
    collectCells(row);
    const values: string[] = [];
    for (const cell of cells) {
      const index = values.length;
      const merge = cell.getElementsByTagNameNS('*', 'vMerge').item(0);
      const continues = !!merge && (!merge.getAttributeNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'val') || merge.getAttributeNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'val') === 'continue');
      const gridSpan = cell.getElementsByTagNameNS('*', 'gridSpan').item(0);
      const span = Math.max(1, Number(gridSpan?.getAttributeNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'val')) || 1);
      const value = cellText(cell);
      const cellValue = continues ? verticalMergeValues[index] || value : value;
      if (!continues) verticalMergeValues[index] = value;
      values.push(cellValue, ...Array.from({ length: span - 1 }, () => ''));
    }
    return values.join(' | ').trim();
  }).filter(Boolean);
};

export async function extractTimetableTextFromDocx(file: File): Promise<string> {
  if (!file.name.toLowerCase().endsWith('.docx')) throw new Error('UNSUPPORTED_FILE');
  try {
    const xml = await readDocumentXml(await file.arrayBuffer());
    const document = new DOMParser().parseFromString(xml, 'application/xml');
    if (document.querySelector('parsererror')) throw new Error('DOCX_CORRUPTED');
    const body = document.getElementsByTagNameNS('*', 'body').item(0);
    if (!body) throw new Error('DOCX_CORRUPTED');
    const lines: string[] = [];
    const collectBodyBlocks = (container: Element) => {
      for (const child of Array.from(container.children)) {
        if (child.localName === 'p') {
          const text = paragraphText(child);
          if (text) lines.push('=== PARAGRAPH ===', text);
        } else if (child.localName === 'tbl') {
          lines.push('=== TABLE ===');
          lines.push(...tableRows(child));
        } else if (['sdt', 'sdtContent', 'customXml', 'ins', 'del', 'smartTag'].includes(child.localName)) {
          collectBodyBlocks(child);
        }
      }
    };
    collectBodyBlocks(body);
    const result = lines.join('\n').trim();
    if (!result) throw new Error('DOCX_EMPTY');
    return result;
  } catch (error) {
    if (error instanceof Error && ['DOCX_CORRUPTED', 'DOCX_EMPTY', 'DOCX_TOO_LARGE', 'DOCX_UNSUPPORTED_COMPRESSION'].includes(error.message)) throw error;
    throw new Error('DOCX_CORRUPTED');
  }
}
