import assert from 'node:assert/strict';
import test from 'node:test';
import { chunkPages, extractPdfPages, renderPdfPages } from '../server/pdfLearning/pdfProcessing';
import { makeDiagramFixturePdf } from './fixtures/pdfFixtures';
import { extractFigureNumbers } from '../server/pdfLearning/answerFormat';

function makeTextPdf(pageText: string[]): Uint8Array {
  const fontId = 3 + pageText.length * 2;
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pageText.map((_, index) => `${3 + index * 2} 0 R`).join(' ')}] /Count ${pageText.length} >>`,
  ];
  pageText.forEach((text, index) => {
    const pageId = 3 + index * 2;
    const contentId = pageId + 1;
    const escaped = text.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
    const stream = `BT /F1 12 Tf 40 150 Td (${escaped}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  });
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  let output = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(output));
    output += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(output);
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) output += `${String(offset).padStart(10, '0')} 00000 n \n`;
  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return new Uint8Array(Buffer.from(output, 'ascii'));
}

test('extracts selectable text with original page numbers and preserves empty pages', async () => {
  const extracted = await extractPdfPages(makeTextPdf(['first page evidence', '', 'third page citation']));
  assert.equal(extracted.totalPages, 3);
  assert.deepEqual(extracted.pages.map((page) => page.page_number), [1, 2, 3]);
  assert.match(extracted.pages[0].text, /first page evidence/);
  assert.equal(extracted.pages[1].text, '');
  assert.match(extracted.pages[2].text, /third page citation/);
});

test('does not create chunks for empty pages or combine different pages/documents', () => {
  const chunks = chunkPages([
    { page_number: 2, text: 'alpha '.repeat(500) },
    { page_number: 7, text: '' },
    { page_number: 9, text: 'unique page nine evidence' },
  ], 'doc-1', 'user-1');
  assert.ok(chunks.length > 2);
  assert.ok(chunks.every((chunk) => chunk.document_id === 'doc-1' && chunk.user_id === 'user-1'));
  assert.ok(chunks.filter((chunk) => chunk.page_number === 2).length > 1);
  assert.ok(chunks.some((chunk) => chunk.page_number === 9 && chunk.content.includes('unique page nine evidence')));
  assert.ok(chunks.every((chunk) => chunk.page_number !== 7));
});

test('reports that an image-only PDF has no extractable text', async () => {
  const extracted = await extractPdfPages(makeTextPdf(['', '']));
  assert.equal(extracted.pages.some((page) => page.text.length > 0), false);
});

test('renders selected later pages containing vector and embedded-raster diagrams', async () => {
  const fixture = makeDiagramFixturePdf();
  const extracted = await extractPdfPages(fixture);
  assert.equal(extracted.totalPages, 4);
  const rendered = await renderPdfPages(fixture, [2, 3, 4], 3);
  assert.deepEqual(rendered.map((page) => page.page_number), [2, 3, 4]);
  assert.ok(rendered.every((page) => page.mime_type === 'image/jpeg' && page.image_data.length > 1000));
  assert.notEqual(rendered[1].image_data, rendered[0].image_data);
  assert.notEqual(rendered[2].image_data, rendered[1].image_data);
});

test('extracts printed figure labels with their original page numbers', async () => {
  const extracted = await extractPdfPages(makeDiagramFixturePdf());
  assert.deepEqual(extracted.pages.map((page) => extractFigureNumbers(page.text)), [[], ['1.1'], [], ['2.1']]);
});

test('limits rendered page images to three and ignores invalid page numbers', async () => {
  const rendered = await renderPdfPages(makeDiagramFixturePdf(), [0, 2, 3, 4, 99], 10);
  assert.deepEqual(rendered.map((page) => page.page_number), [2, 3, 4]);
});

test('renders an embedded image on a page with no selectable text', async () => {
  const fixture = makeDiagramFixturePdf({ imageOnlyRasterPage: true });
  const extracted = await extractPdfPages(fixture);
  assert.equal(extracted.pages[2].text, '');
  const [imagePage] = await renderPdfPages(fixture, [3]);
  assert.equal(imagePage.page_number, 3);
  assert.ok(imagePage.image_data.length > 1000);
});

test('combines more than three visually relevant pages into a labeled, page-mapped contact sheet', async () => {
  const rendered = await renderPdfPages(makeDiagramFixturePdf(), [1, 2, 3, 4], 12);
  assert.equal(rendered.length, 1);
  assert.deepEqual(rendered[0].page_numbers, [1, 2, 3, 4]);
  assert.ok(rendered[0].image_data.length > 1000);
});

test('caption-only provider coordinates cannot cut the original vector diagram',async()=>{
  const {verifiedCrop}=await import('../server/pdfLearning/pdfProcessing.ts');
  const bounds=new Map<number,string>();
  await renderPdfPages(makeDiagramFixturePdf(),[1,2,3,4],12,bounds);
  const crop=verifiedCrop('173,23,288,52',bounds.get(2),true);
  const [l,t,r,b]=crop!.split(',').map(Number);
  assert.ok(l<=116 && t<=125 && r>=850 && b>=550);
  assert.equal(verifiedCrop('173,23,288,52',bounds.get(2),false),null);
});

test('page-order program, formula and comparison evidence survives extraction and chunking',async()=>{
  const pages=[
    'Linear scan\n1. Start at index zero.\n2. Compare each value.\n3. Stop when found.',
    'def square(n):\n    return n * n\nArea = length * width.',
    '| Method | Cost |\n|---|---|\n| Scan | O(n) |\n| Lookup | O(1) |',
    'Analysis\n'+Array.from({length:15},(_,i)=>'Observation '+i+' demonstrates how a single lookup avoids repeated work for this input.').join('\n')
  ];
  const extracted=await extractPdfPages(makeDiagramFixturePdf({withoutDiagrams:true,textPages:pages}));
  const chunks=chunkPages(extracted.pages,'doc','owner');
  assert.match(chunks[0].content,/1\. Start[\s\S]*3\. Stop/);
  assert.match(chunks[1].content,/def square\(n\):\n\s*return n \* n/);
  assert.match(chunks[1].content,/Area = length \* width/);
  assert.match(chunks[2].content,/Lookup \| O\(1\)/);
  const analysis=chunks.filter(c=>c.page_number===4);
  assert.ok(analysis.length>1);
  assert.match(analysis.at(-1)!.content,/Observation 14/);
  assert.ok(analysis[0].content.includes(analysis[1].content.slice(0,80)));
});
