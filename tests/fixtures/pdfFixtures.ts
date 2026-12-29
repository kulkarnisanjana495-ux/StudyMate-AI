import { createCanvas } from '@napi-rs/canvas';

/** Small local PDF fixture with text, vector figures, raster figure and a later-page chart. */
export function makeDiagramFixturePdf(options: { custom?:{stream:string;width?:number;height?:number;rotation?:number;crop?:string;jpeg?:Buffer}[]; textPages?:string[]; imageOnlyRasterPage?: boolean; withoutDiagrams?: boolean } = {}): Uint8Array {
  const pageCount = options.custom?.length??4;
  const fontId = 3 + pageCount * 3;
  const objects: Array<string | Uint8Array> = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${Array.from({ length: pageCount }, (_, i) => `${3 + i * 3} 0 R`).join(' ')}] /Count ${pageCount} >>`,
  ];
  const imageCanvas = createCanvas(16, 16);
  const imageContext = imageCanvas.getContext('2d');
  imageContext.fillStyle = '#1769aa'; imageContext.fillRect(0, 0, 16, 16);
  imageContext.fillStyle = '#fbbf24'; imageContext.fillRect(4, 4, 8, 8);
  const jpeg = imageCanvas.toBuffer('image/jpeg', 80);
  const labels = options.textPages ?? (options.withoutDiagrams
    ? ['Overview notes', 'Network fundamentals', 'Storage notes', 'Process summary']
    : ['Overview notes', 'Figure 1.1 System architecture', 'Embedded raster diagram', 'Figure 2.1 Later-page flowchart']);
  for (let i = 0; i < pageCount; i += 1) {
    const pageId = 3 + i * 3;
    const contentId = pageId + 1;
    const imageId = pageId + 2;
    const custom=options.custom?.[i];
    const raster=custom?!!custom.jpeg:i===2&&!options.withoutDiagrams;
    const escaped = (i === 2 && options.imageOnlyRasterPage ? '' : labels[i]||'').replaceAll('(', '\\(').replaceAll(')', '\\)');
    const vector = !options.withoutDiagrams && i === 1
      ? '0.8 w 35 90 80 45 re S 175 90 80 45 re S 115 112 m 175 112 l S 168 118 m 175 112 l 168 106 l S'
      : !options.withoutDiagrams && i === 3
        ? '1 w 35 55 m 35 150 l 250 150 l S 45 70 m 95 105 l 145 90 l 200 132 l 245 125 l S'
        : '';
    const imageDraw = i === 2 && !options.withoutDiagrams ? 'q 64 0 0 64 118 68 cm /Im1 Do Q' : '';
    const stream = custom?.stream??`${escaped ? `BT /F1 ${options.textPages?'8 Tf 8 185 Td 11 TL':'14 Tf 24 175 Td'} (${escaped.split('\n').join(') Tj T* (')}) Tj ET` : ''}\n${vector}\n${imageDraw}`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${custom?.width||300} ${custom?.height||200}] /Rotate ${custom?.rotation||0} ${custom?.crop?'/CropBox ['+custom.crop+']':''} /Resources << /Font << /F1 ${fontId} 0 R >> ${raster ? `/XObject << /Im1 ${imageId} 0 R >>` : ''} >> /Contents ${contentId} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
    if (raster) {
      const bytes=custom?.jpeg||jpeg;
      const header = Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${custom?.jpeg?custom.width:16} /Height ${custom?.jpeg?custom.height:16} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.byteLength} >>\nstream\n`);
      const footer = Buffer.from('\nendstream');
      objects.push(new Uint8Array(Buffer.concat([header, bytes, footer])));
    } else objects.push('<< >>');
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [encoder.encode('%PDF-1.4\n')];
  const offsets = [0]; let byteOffset = parts[0].length;
  objects.forEach((body, index) => {
    offsets.push(byteOffset);
    const before = encoder.encode(`${index + 1} 0 obj\n`);
    const content = typeof body === 'string' ? encoder.encode(body) : body;
    const after = encoder.encode('\nendobj\n');
    parts.push(before, content, after); byteOffset += before.length + content.length + after.length;
  });
  const xrefOffset = byteOffset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  parts.push(encoder.encode(xref));
  return new Uint8Array(Buffer.concat(parts.map((part) => Buffer.from(part))));
}
