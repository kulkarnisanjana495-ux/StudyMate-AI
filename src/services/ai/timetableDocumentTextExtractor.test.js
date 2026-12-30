import assert from 'node:assert/strict';
import { test } from 'vitest';
import { extractDocxTextFromBuffer, extractPdfTextFromBuffer } from './timetableDocumentTextExtractor.js';

const crc32 = (buffer) => {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const createStoredZip = (entries) => {
  const localRecords = [];
  const centralRecords = [];
  let offset = 0;

  for (const [fileName, content] of Object.entries(entries)) {
    const name = Buffer.from(fileName);
    const data = Buffer.from(content);
    const checksum = crc32(data);
    const local = Buffer.alloc(30 + name.length + data.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    data.copy(local, 30 + name.length);
    localRecords.push(local);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centralRecords.push(central);
    offset += local.length;
  }

  const centralDirectory = Buffer.concat(centralRecords);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centralRecords.length, 8);
  end.writeUInt16LE(centralRecords.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localRecords, centralDirectory, end]);
};

const createPdfWithPages = (pageLines) => {
  const bodies = [
    `<< /Type /Catalog /Pages 2 0 R >>`,
    `<< /Type /Pages /Kids [${pageLines.map((_line, index) => `${3 + index * 2} 0 R`).join(' ')}] /Count ${pageLines.length} >>`,
  ];
  for (let index = 0; index < pageLines.length; index += 1) {
    const pageObject = 3 + index * 2;
    const contentObject = 3 + pageLines.length * 2 + index;
    bodies.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${pageObject + 1} 0 R >> >> /Contents ${contentObject} 0 R >>`);
    bodies.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  }
  for (const [index, line] of pageLines.entries()) {
    const content = `BT /F1 14 Tf 50 700 Td (${line}) Tj ET`;
    bodies.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
  }

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let index = 0; index < bodies.length; index += 1) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${bodies[index]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${bodies.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index < offsets.length; index += 1) {
    pdf += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${bodies.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf);
};

test('extracts text from every page of a saved PDF', async () => {
  const text = await extractPdfTextFromBuffer(createPdfWithPages([
    '14-12-2026 | 10:30 AM - 12:00 PM | Finite Automata and Formal Languages',
    '15-12-2026 | 2:30 PM - 4:00 PM | Web Technologies',
  ]));
  assert.match(text, /=== PAGE 1 ===[\s\S]*Finite Automata and Formal Languages/);
  assert.match(text, /=== PAGE 2 ===[\s\S]*Web Technologies/);
});

test('extracts DOCX paragraphs and table rows while retaining cell boundaries', () => {
  const documentXml = `<?xml version="1.0"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:r><w:t>Computer Science &amp; Engineering</w:t></w:r></w:p>
        <w:tbl>
          <w:tr>
            <w:tc><w:p><w:r><w:t>Date / Time</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>10:30 AM - 12:00 PM</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:p><w:r><w:t>14-12-2026</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>Finite Automata &amp; Formal Languages</w:t></w:r></w:p></w:tc>
          </w:tr>
        </w:tbl>
      </w:body>
    </w:document>`;
  const archive = createStoredZip({
    '[Content_Types].xml': '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    'word/document.xml': documentXml,
  });

  assert.equal(
    extractDocxTextFromBuffer(archive),
    [
      '=== PARAGRAPH ===',
      'Computer Science & Engineering',
      '=== TABLE ===',
      'Date / Time | 10:30 AM - 12:00 PM',
      '14-12-2026 | Finite Automata & Formal Languages',
    ].join('\n'),
  );
});

test('decodes UTF-8 characters in DOCX XML without mojibake', () => {
  const archive = createStoredZip({
    '[Content_Types].xml': '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Éxamen – Álgebra 東京</w:t></w:r></w:p></w:body></w:document>',
  });

  assert.equal(extractDocxTextFromBuffer(archive), '=== PARAGRAPH ===\nÉxamen – Álgebra 東京');
});

test('rejects non-DOCX bytes instead of returning empty text', () => {
  assert.throws(() => extractDocxTextFromBuffer(Buffer.from('not a DOCX')), {
    message: 'DOCUMENT_SIGNATURE_MISMATCH',
  });
});

test('reads multiple sessions on one date and resets PDF columns between pages', async () => {
  const { jsPDF } = await import('jspdf');
  const { extractTimetableRowsFromText } = await import('./timetableRowParser.js');
  const pdf = new jsPDF();
  const row = (y, cells) => cells.forEach((cell, i) => pdf.text(cell, [10, 80, 160][i], y));
  row(15, ['Date', 'Subject', 'Time']);
  row(25, ['14/02/2028', 'Data Structures', '09:30 AM']);
  row(35, ['14/02/2028', 'Computer Networks', '14:30']);
  pdf.addPage();
  row(15, ['Subject', 'Date']);
  row(25, ['Linear Algebra', '16-Feb-2028']);
  const rows = extractTimetableRowsFromText(await extractPdfTextFromBuffer(pdf.output('arraybuffer')));
  assert.deepEqual(rows.map(r => [r.subject, r.date, r.examTime]), [
    ['Data Structures', '2028-02-14', '09:30 AM'],
    ['Computer Networks', '2028-02-14', '14:30'],
    ['Linear Algebra', '2028-02-16', undefined],
  ]);
});

test('rejects unreadable, locked and malformed PDF content', async () => {
  const { jsPDF } = await import('jspdf');
  const blank = new jsPDF();
  blank.addImage({ data: new Uint8ClampedArray([30, 30, 30, 255]), width: 1, height: 1 }, 'RGBA', 5, 5, 50, 50);
  await assert.rejects(extractPdfTextFromBuffer(blank.output('arraybuffer')), /PDF_NO_TEXT/);
  const locked = new jsPDF({ encryption: { userPassword: 'fixture' } });
  await assert.rejects(extractPdfTextFromBuffer(locked.output('arraybuffer')), { name: 'PasswordException' });
  await assert.rejects(extractPdfTextFromBuffer(Buffer.from('%PDF-1.7 broken')));
});
