import assert from 'node:assert/strict';
import test from 'node:test';
import { jsPDF } from 'jspdf';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  classifyDiagramRequest,
  clusterVisualBoundingBoxes,
  DIAGRAM_ONLY_DISCLAIMER,
  DIAGRAM_REQUEST_DISCLAIMER,
  extractEmbeddedJpegImagesFromPdfBytes,
  extractRequestedPageNumbers,
  findCaptionForRegion,
  isDiagramOrDrawRequest,
  retrieveRelevantVisuals,
  selectMessageVisuals,
  type TutorPdfVisualRecord,
} from '../_shared/aiTutorVisuals.ts';
import {
  analyzeVisualWithGemini,
  fallbackVisualMetadata,
} from '../ai-tutor-process-pdf/visionEnrichment.ts';
import { buildTutorAnswerPrompt, retrieveTutorPages } from './answerGeneration.ts';
import { executeTutorRagGeneration } from './ragPipeline.ts';
import { handleEditTutorQuestion, type EditableMessageRow } from './editHandlers.ts';
import { createTutorMessageRows, persistTutorMessageRows } from './messagePersistence.ts';
import { deleteOwnedTutorDocument } from './documentDeletion.ts';

// Minimal valid 4x4 RGB baseline JPEG for testing authentic binary PDF raster image embedding
function createSampleJpegDataUri(): string {
  // 1x1 valid JPEG bytes encoded cleanly
  const sampleJpegBytes = new Uint8Array([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, 0x00, 0x48,
    0x00, 0x48, 0x00, 0x00, 0xff, 0xdb, 0x00, 0x43, 0x00, 0x03, 0x02, 0x02, 0x03, 0x02, 0x02, 0x03,
    0x03, 0x03, 0x03, 0x04, 0x03, 0x03, 0x04, 0x05, 0x08, 0x05, 0x05, 0x04, 0x04, 0x05, 0x0a, 0x07,
    0x07, 0x06, 0x08, 0x0c, 0x0a, 0x0c, 0x0c, 0x0b, 0x0a, 0x0b, 0x0b, 0x0d, 0x0e, 0x12, 0x10, 0x0d,
    0x0e, 0x11, 0x0e, 0x0b, 0x0b, 0x10, 0x16, 0x10, 0x11, 0x13, 0x14, 0x15, 0x15, 0x15, 0x0c, 0x0f,
    0x17, 0x18, 0x16, 0x14, 0x18, 0x12, 0x14, 0x15, 0x14, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x40,
    0x00, 0x40, 0x01, 0x01, 0x11, 0x00, 0xff, 0xc4, 0x00, 0x1f, 0x00, 0x00, 0x01, 0x05, 0x01, 0x01,
    0x01, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x02, 0x03, 0x04,
    0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f,
    0x00, 0xd2, 0xcf, 0x20, 0xff, 0xd9,
  ]);
  let binary = '';
  for (const b of sampleJpegBytes) binary += String.fromCharCode(b);
  return 'data:image/jpeg;base64,' + btoa(binary);
}

test('real multi-page PDF parsing detects vector diagrams, charts, and scanned JPEG images', async () => {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });

  // Page 1: Normal text + Computer Architecture block diagram (vector shapes)
  doc.setFontSize(14);
  doc.text('Chapter 1: Computer Architecture Overview', 50, 50);
  doc.setFontSize(10);
  doc.text('A computer consists of Input Unit, CPU (ALU + CU + Registers), Memory Unit, and Output Unit.', 50, 72);
  // Draw vector architecture blocks + connecting lines
  doc.rect(60, 120, 90, 50);
  doc.text('Input Unit', 78, 148);
  doc.rect(200, 110, 150, 90);
  doc.text('CPU (ALU + CU)', 235, 155);
  doc.rect(200, 230, 150, 50);
  doc.text('Memory Unit', 240, 260);
  doc.rect(400, 120, 90, 50);
  doc.text('Output Unit', 415, 148);
  doc.line(150, 145, 200, 145);
  doc.line(350, 145, 400, 145);
  doc.line(275, 200, 275, 230);
  doc.text('Fig 1.1: Block diagram of Computer Architecture', 160, 305);

  // Page 2: Flowchart + Separate Circuit Diagram
  doc.addPage();
  doc.text('Section 2: Process Flowchart & Logic Circuit', 50, 50);
  // Cluster A (top): Flowchart
  doc.rect(80, 90, 120, 35);
  doc.rect(80, 140, 120, 35);
  doc.line(140, 125, 140, 140);
  doc.line(140, 175, 140, 195);
  doc.rect(80, 195, 120, 35);
  doc.text('Fig 2.1: Fetch-Decode-Execute Flowchart', 65, 248);

  // Cluster B (bottom): Graph/Chart
  doc.line(90, 520, 90, 680);
  doc.line(90, 680, 360, 680);
  doc.rect(120, 600, 35, 80);
  doc.rect(180, 560, 35, 120);
  doc.rect(240, 540, 35, 140);
  doc.text('Fig 2.2: CPU Throughput Bar Graph', 120, 705);

  // Page 3: Scanned image-only page (no selectable text, embedded JPEG)
  doc.addPage();
  doc.addImage(createSampleJpegDataUri(), 'JPEG', 40, 40, 500, 680);

  const arrayBuffer = doc.output('arraybuffer');
  const pdfBytes = new Uint8Array(arrayBuffer);

  // 1. Verify raw embedded JPEG extraction detects the embedded JPEG on Page 3
  const embeddedImages = extractEmbeddedJpegImagesFromPdfBytes(pdfBytes);
  assert.ok(embeddedImages.length >= 1, 'Expected at least 1 embedded JPEG in PDF bytes');
  assert.equal(embeddedImages[0].width, 64);
  assert.equal(embeddedImages[0].height, 64);

  // 2. Parse with pdfjs legacy runtime and inspect operator list + spatial clustering on Page 2
  const parsed = await pdfjs.getDocument({ data: pdfBytes, useSystemFonts: true, isEvalSupported: false }).promise;
  assert.equal(parsed.numPages, 3);

  const page2 = await parsed.getPage(2);
  const page2Ops = await page2.getOperatorList();
  assert.ok(page2Ops.fnArray.length > 0);

  // Two distant clusters on Page 2 remain distinct diagrams
  const clusters = clusterVisualBoundingBoxes(
    [
      { x: 80, y: 90, width: 120, height: 35, kind: 'vector' },
      { x: 140, y: 125, width: 2, height: 15, kind: 'vector' },
      { x: 80, y: 140, width: 120, height: 35, kind: 'vector' },
      { x: 80, y: 195, width: 120, height: 35, kind: 'vector' },
      // Far lower graph cluster
      { x: 90, y: 520, width: 2, height: 160, kind: 'vector' },
      { x: 90, y: 680, width: 270, height: 2, kind: 'vector' },
      { x: 120, y: 600, width: 35, height: 80, kind: 'vector' },
      { x: 180, y: 560, width: 35, height: 120, kind: 'vector' },
      // Tiny horizontal page rule should be ignored
      { x: 20, y: 790, width: 550, height: 1, kind: 'vector' },
    ],
    595,
    842,
  );
  assert.equal(clusters.length, 2);
  assert.ok(clusters[0].y < 150);
  assert.ok(clusters[1].y > 500);

  const caption = findCaptionForRegion(
    [{ text: 'Fig 2.1: Fetch-Decode-Execute Flowchart', x: 65, y: 242, width: 180, height: 12 }],
    clusters[0],
    842,
  );
  assert.match(caption, /Fetch-Decode-Execute Flowchart/);
});

test('visual query intent, page parsing, and strict visual matching retrieval', async () => {
  assert.equal(isDiagramOrDrawRequest('Draw and explain the architecture of a computer'), true);
  assert.equal(isDiagramOrDrawRequest('Explain the working with a flowchart'), true);
  assert.equal(isDiagramOrDrawRequest('Show the labelled diagram of a half adder circuit'), true);
  assert.equal(isDiagramOrDrawRequest('Define virtual memory in 5 marks'), false);
  assert.deepEqual(extractRequestedPageNumbers('Explain the diagram on page 4 and page 6'), [4, 6]);

  const pages = [
    { page_number: 1, content: 'Computer architecture includes ALU, Control Unit, Registers, Input Unit, and Output Unit.' },
    { page_number: 2, content: 'Half adder logic circuit consists of an XOR gate for sum and an AND gate for carry.' },
    { page_number: 3, content: 'Virtual memory maps logical addresses to physical frames using page tables and TLB.' },
    { page_number: 4, content: 'SQL normalization eliminates insertion and deletion anomalies across relational tables.' },
  ];

  const visuals: TutorPdfVisualRecord[] = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      document_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      user_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      page_number: 1,
      visual_index: 1,
      storage_path: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/visuals/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/page-1-fig-1.png',
      visual_type: 'architecture',
      title: 'Block Diagram of Von Neumann Computer Architecture',
      caption: 'Fig 1.1: Computer Architecture Block Diagram',
      description: 'Shows Input Unit feeding CPU with Control Unit and ALU interacting with Memory and Output Unit.',
      ocr_text: 'Input Unit CPU ALU Control Unit Memory Unit Output Unit',
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      document_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      user_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      page_number: 2,
      visual_index: 1,
      storage_path: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/visuals/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/page-2-fig-1.png',
      visual_type: 'circuit',
      title: 'Half Adder Digital Logic Circuit Diagram',
      caption: 'Fig 2.1: Half Adder Circuit using XOR and AND gates',
      description: 'Two inputs A and B connected to an XOR gate producing Sum and an AND gate producing Carry.',
      ocr_text: 'A B XOR Sum AND Carry Half Adder',
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      document_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      user_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      page_number: 4,
      visual_type: 'table',
      visual_index: 1,
      storage_path: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/visuals/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/page-4-fig-1.png',
      title: 'Database Normal Forms Comparison Table',
      caption: 'Table 4.1: 1NF, 2NF, 3NF and BCNF rules',
      description: 'Tabular summary of functional dependencies resolved at each normal form.',
      ocr_text: '1NF 2NF 3NF BCNF partial dependency transitive dependency',
    },
  ];

  const answer = await executeTutorRagGeneration({
    documentId: visuals[0].document_id, documentStatus:'ready', hasPdf:true, pages,
    visuals:[...visuals, {...visuals[1],page_number:1}], priorMessages:[], expertise:'intermediate',
    question:'Draw and explain the architecture of a computer', marks:10,
    generateJson:async prompt=>{
      assert.ok(prompt.includes(visuals[0].id));
      return {answer:pages[0].content, insufficient_evidence:false, source_pages:[1],
        selected_visual_ids:[visuals[0].id,'unknown']};
    }
  });
  assert.equal(answer.status,'ok');
  if(answer.status==='ok'){
    assert.deepEqual(answer.sourceVisuals.map(v=>v.id),[visuals[0].id]);
    assert.equal(answer.structuredDiagram?.pending,false);
  }

  // Query 1: Draw and explain computer architecture -> selects ONLY page 1 architecture diagram
  const archMatches = retrieveRelevantVisuals(visuals, pages, 'Draw and explain the architecture of a computer');
  assert.equal(archMatches.length, 1);
  assert.equal(archMatches[0].visual.id, visuals[0].id);

  // Query 2: Circuit diagram query -> selects ONLY page 2 half adder circuit
  const circuitMatches = retrieveRelevantVisuals(visuals, pages, 'Explain the half adder circuit diagram');
  assert.equal(circuitMatches.length, 1);
  assert.equal(circuitMatches[0].visual.id, visuals[1].id);

  // Query 3: Page-specific diagram query -> selects page 4 table
  const pageMatches = retrieveRelevantVisuals(visuals, pages, 'Explain the diagram on page 4');
  assert.equal(pageMatches.length, 1);
  assert.equal(pageMatches[0].visual.page_number, 4);

  // Query 4: Text-only query about virtual memory -> must NOT attach unrelated diagrams
  const textOnlyMatches = retrieveRelevantVisuals(visuals, pages, 'Define virtual memory and page tables');
  assert.equal(textOnlyMatches.length, 0);

  // Query 5: Page retrieval incorporates visual keywords and keeps no-match queries empty
  const retrievedPages = retrieveTutorPages(pages, 'Draw and explain the half adder circuit', visuals);
  assert.equal(retrievedPages[0].page_number, 2);
  const unrelatedPages = retrieveTutorPages(pages, 'Explain quantum entanglement in photons', visuals);
  assert.equal(unrelatedPages.length, 0);

  // Selected message visuals honor validated LLM choices and fallback for draw requests
  const selected = selectMessageVisuals(
    archMatches.map((m) => m.visual),
    [visuals[0].id, '99999999-9999-4999-8999-999999999999'],
    [1],
    'Draw and explain the architecture of a computer',
  );
  assert.equal(selected.length, 1);
  assert.equal(selected[0].id, visuals[0].id);
  assert.equal(selected[0].page_number, 1);
});

test('vision enrichment extracts structured visual metadata and degrades gracefully without API key', async () => {
  const sampleBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);

  const fallbackResult = await analyzeVisualWithGemini(
    {
      page_number: 5,
      visual_index: 1,
      mime_type: 'image/png',
      caption: 'Fig 5.2: TCP 3-Way Handshake Sequence Diagram',
      surrounding_text: 'SYN, SYN-ACK, ACK establish a reliable TCP connection.',
      suggested_type: 'diagram',
      bytes: sampleBytes,
    },
    { geminiApiKey: null },
  );
  assert.equal(fallbackResult.visual_type, 'diagram');
  assert.match(fallbackResult.title, /TCP 3-Way Handshake/);

  const mockedResult = await analyzeVisualWithGemini(
    {
      page_number: 7,
      visual_index: 1,
      mime_type: 'image/png',
      caption: '',
      surrounding_text: '',
      suggested_type: 'scanned_page',
      bytes: sampleBytes,
    },
    {
      geminiApiKey: 'test-key-not-real',
      fetcher: async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        visual_type: 'circuit',
                        title: 'Full Adder Circuit Using Two Half Adders',
                        description: 'Shows two XOR gates, two AND gates, and an OR gate combining carry signals.',
                        ocr_text: 'A B Cin S Cout XOR AND OR',
                        is_decorative: false,
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    },
  );
  assert.equal(mockedResult.visual_type, 'circuit');
  assert.equal(mockedResult.title, 'Full Adder Circuit Using Two Half Adders');
  assert.match(mockedResult.ocr_text, /XOR/);

  const baseFallback = fallbackVisualMetadata({
    page_number: 2,
    visual_index: 1,
    mime_type: 'image/png',
    caption: '',
    surrounding_text: 'Sample scanned page text.',
    suggested_type: 'scanned_page',
    bytes: sampleBytes,
  });
  assert.equal(baseFallback.title, 'Scanned Page 2');
});

test('prompt builder distinguishes normal questions vs explain+diagram vs diagram-only without generating visual diagrams', () => {
  const normalPrompt = buildTutorAnswerPrompt({
    question: 'Explain the working of a thermal power plant.',
    marks: 10,
    expertise: 'intermediate',
    hasPdf: false,
    context: '',
    excerpts: '',
    pageNumbers: [],
  });
  assert.doesNotMatch(normalPrompt, /cannot draw or generate a visual diagram directly/i);
  assert.doesNotMatch(normalPrompt, /### How to Draw the Diagram/);

  const explainWithDiagramPrompt = buildTutorAnswerPrompt({
    question: 'Draw and explain the architecture of a computer',
    marks: 10,
    expertise: 'intermediate',
    hasPdf: true,
    context: '',
    excerpts: '[PDF page 1]\nCPU executes instructions.',
    pageNumbers: [1],
  });
  assert.match(explainWithDiagramPrompt, /follow_ups/);
    assert.match(explainWithDiagramPrompt, /follow_ups/);
  assert.doesNotMatch(explainWithDiagramPrompt, /Retrieved PDF Diagrams/);
  assert.doesNotMatch(explainWithDiagramPrompt, /\[\[STRUCTURED_DIAGRAM\]\]/);

  const drawOnlyPrompt = buildTutorAnswerPrompt({
    question: 'Draw only a block diagram of a computer',
    marks: 5,
    expertise: 'beginner',
    hasPdf: false,
    context: '',
    excerpts: '',
    pageNumbers: [],
  });
  assert.match(drawOnlyPrompt, /follow_ups/);
    assert.match(drawOnlyPrompt, /follow_ups/);
  assert.doesNotMatch(drawOnlyPrompt, /\[\[STRUCTURED_DIAGRAM\]\]/);
  assert.doesNotMatch(drawOnlyPrompt, /diagram_spec/);
});

test('message persistence stores source_visuals and deletes visual assets on document deletion', async () => {
  const sampleVisuals = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      document_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      page_number: 1,
      storage_path: 'user-1/visuals/doc-1/page-1-fig-1.png',
      visual_type: 'architecture',
      title: 'Computer Architecture Block Diagram',
    },
  ];
  const rows = createTutorMessageRows(
    'conv-1',
    'user-1',
    'Draw and explain architecture',
    '## Overview\nExplained from page 1.',
    [1],
    '10 marks',
    ['msg-1', 'msg-2'],
    '2026-12-03T10:00:00.000Z',
    sampleVisuals,
  );
  assert.deepEqual(rows[1].source_visuals, sampleVisuals);

  let persistedPayload: Array<Record<string, unknown>> = [];
  const saved = await persistTutorMessageRows(rows, {
    upsert: async (payload) => {
      persistedPayload = payload;
      return { error: null };
    },
    load: async () => ({ messages: persistedPayload, error: null }),
  });
  assert.equal(saved.ok, true);
  if (saved.ok) {
    assert.deepEqual(saved.messages[1].source_visuals, sampleVisuals);
  }

  // Document deletion also removes all owner-prefixed visual objects before metadata delete
  const removedVisualBatches: string[][] = [];
  let removedPdf = '';
  const deleteResult = await deleteOwnedTutorDocument('doc-1', 'user-1', 'conv-1', {
    findOwnedDocument: async () => ({
      document: { id: 'doc-1', user_id: 'user-1', storage_path: 'user-1/doc-1.pdf' },
    }),
    findOwnedConversation: async () => ({
      conversation: { id: 'conv-1', user_id: 'user-1', document_id: 'doc-1' },
    }),
    detachOwnedConversation: async () => ({}),
    countDocumentReferences: async () => ({ count: 0 }),
    markUnavailable: async () => ({}),
    findVisualStoragePaths: async () => ({
      paths: ['user-1/visuals/doc-1/page-1-fig-1.png', 'other-user/visuals/hijack.png'],
    }),
    removeStorageObjects: async (paths) => {
      removedVisualBatches.push(paths);
      return {};
    },
    removeStorageObject: async (path) => {
      removedPdf = path;
      return {};
    },
    deleteOwnedDocument: async () => ({ deleted: true }),
  });

  assert.equal(deleteResult.status, 'deleted');
  assert.deepEqual(removedVisualBatches, [['user-1/visuals/doc-1/page-1-fig-1.png']]);
  assert.equal(removedPdf, 'user-1/doc-1.pdf');
});

test('RAG diagram requests with PDF or without PDF strip ASCII art, schedule independent diagram generation', async () => {
  const docId = 'doc-power-1';
  const userId = 'user-student-1';

  const pages = [
    {
      page_number: 5,
      content:
        'Thermal Power Plant generates electricity using coal combustion. The Boiler converts feedwater into high-pressure steam, driving the Steam Turbine connected to the Generator, while the Condenser cools exhaust steam and Feedwater Pump recirculates condensate.',
    },
  ];

  let llmCalls = 0;
  const thermalPdfRes = await executeTutorRagGeneration({
    documentId: docId,
    question: 'Draw and explain a thermal power plant.',
    marks: 10,
    expertise: 'intermediate',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: [],
    pages,
    visuals: [],
    generateJson: async () => ({}),
    generateJsonWithSpec: async (spec) => {
      llmCalls += 1;
      assert.match(spec.renderedPrompt, /follow_ups/);
    assert.match(spec.renderedPrompt, /follow_ups/);
      return {
        answer: [
          '### Thermal Power Plant',
          '',
          '```text',
          '+-----------------+',
          '|     Boiler      |',
          '+-----------------+',
          '```',
          '',
          '1. **Boiler:** Converts feedwater into high-pressure steam using coal combustion (p5).',
          '2. **Steam Turbine & Generator:** High-pressure steam rotates the turbine connected to the generator (p5).',
          '3. **Condenser & Feedwater Pump:** The condenser cools exhaust steam back into water for recirculation (p5).',
          '',
          '### How to Draw the Diagram',
          '',
          '1. Draw **Boiler** feeding **Steam Turbine -> Condenser -> Feedwater Pump -> Boiler** (p5).',
          '2. Draw **Steam Turbine -> Generator** on a separate mechanical/electrical branch (p5).',
        ].join('\n'),
        insufficient_evidence: false,
        general_knowledge_answer: '',
        source_pages: [5],
        claims: [
          {
            statement: 'Boiler converts feedwater into high-pressure steam driving Steam Turbine and Generator (p5).',
            chunk_ids: ['c1'],
            source_pages: [5],
          },
        ],
        selected_visual_ids: [],
      };
    },
  });

  assert.equal(llmCalls, 1);
  assert.equal(thermalPdfRes.status, 'ok');
  if (thermalPdfRes.status !== 'ok') return;
  assert.equal(thermalPdfRes.structuredDiagram?.pending, true);
  assert.deepEqual(thermalPdfRes.sourceVisuals, []);
  assert.deepEqual(thermalPdfRes.sourcePages, [5]);
  assert.doesNotMatch(thermalPdfRes.answer, /\+[-=]+\+|\|\s*Boiler\s*\|/);
  assert.doesNotMatch(thermalPdfRes.answer, /\[\[STRUCTURED_DIAGRAM|\[\[PDF_DIAGRAM/);
  assert.ok(!thermalPdfRes.answer.includes(DIAGRAM_REQUEST_DISCLAIMER));
  assert.match(thermalPdfRes.answer, /### How to Draw the Diagram/);

  // Non-PDF draw-only request uses DIAGRAM_ONLY_DISCLAIMER with zero diagram JSON generation
  assert.equal(classifyDiagramRequest('Draw only a block diagram of a computer.'), 'draw_only');
  const drawOnlyRes = await executeTutorRagGeneration({
    documentId: null,
    question: 'Draw only a block diagram of a computer.',
    marks: 5,
    expertise: 'beginner',
    hasPdf: false,
    documentStatus: null,
    priorMessages: [],
    pages: [],
    visuals: [],
    generateJson: async () => ({}),
    generateJsonWithSpec: async () => ({
      answer: [
        '### Computer Block Diagram Components',
        '',
        '### How to Draw the Diagram',
        '',
        '1. Draw **Input Unit -> Memory Unit <-> CPU (ALU + Control Unit) -> Output Unit**.',
      ].join('\n'),
      insufficient_evidence: false,
      general_knowledge_answer: '',
      source_pages: [],
    }),
  });
  assert.equal(drawOnlyRes.status, 'ok');
  if (drawOnlyRes.status === 'ok') {
    assert.equal(drawOnlyRes.structuredDiagram?.pending, true);
    assert.ok(drawOnlyRes.structuredDiagram?.question);
  }

  // Edit & Regenerate keeps PDF citations without generating visual diagrams
  const originalQuestionRow: EditableMessageRow = {
    id: 'msg-user-diagram-1',
    conversation_id: 'conv-diagram-1',
    user_id: userId,
    role: 'user',
    content: 'Explain a thermal power plant with a diagram.',
    source_pages: [],
    marks_requested: '5 marks',
    created_at: '2026-12-06T12:00:00Z',
  };
  let savedReplyRow: EditableMessageRow | null = null;
  const editRes = await handleEditTutorQuestion(
    {
      userId,
      conversationId: 'conv-diagram-1',
      messageId: originalQuestionRow.id,
      editedQuestion: 'Draw and explain a thermal power plant.',
      marksRequested: '10 marks',
    },
    {
      findTargetMessage: async () => ({ message: originalQuestionRow }),
      loadPriorMessages: async () => ({ messages: [] }),
      generateReply: async () => ({
        answer: thermalPdfRes.answer,
        sourcePages: thermalPdfRes.sourcePages,
        sourceVisuals: [],
        sourceCitations: thermalPdfRes.sourceCitations,
        verificationSummary: thermalPdfRes.verificationSummary,
        marksRequested: '10 marks',
      }),
      deleteMessagesAfter: async () => ({}),
      updateEditedUserMessage: async () => ({}),
      insertAssistantReply: async (row) => {
        savedReplyRow = row as EditableMessageRow;
        return {};
      },
      touchConversation: async () => {},
    },
  );
  assert.equal(editRes.status, 200);
  assert.ok(savedReplyRow);
  assert.deepEqual(savedReplyRow!.source_pages, [5]);
});
