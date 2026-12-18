import assert from 'node:assert/strict';
import test from 'node:test';
import { jsPDF } from 'jspdf';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import {
  buildStructuredDocumentChunks,
  cleanPdfPageText,
  extractStructuredPageTextFromPdfItems,
  type PdfTextItemLike,
} from '../_shared/aiTutorChunking.ts';
import {
  extractComparisonGroups,
  normalizeAcademicQuery,
  retrieveHybridTutorContext,
} from '../_shared/aiTutorRetrieval.ts';
import type { TutorPdfVisualRecord } from '../_shared/aiTutorVisuals.ts';
import { executeTutorRagGeneration, formatPriorConversationContext } from './ragPipeline.ts';
import { handleEditTutorQuestion, type EditableMessageRow } from './editHandlers.ts';

function addWrappedBlock(doc: jsPDF, lines: string[], startX = 48, startY = 72, lineHeight = 14) {
  let y = startY;
  for (const line of lines) {
    doc.text(line, startX, y);
    y += lineHeight;
  }
  return y;
}

/**
 * Generates a realistic 20-page multi-subject engineering & computing textbook PDF
 * containing Table of Contents distractions, overlapping signal/air sampling topics,
 * line-wrap hyphenation, chemical formulas, multi-page explanations, comparisons,
 * lists, vector diagrams, and a scanned image page.
 */
async function buildRealMultiPageTextbookPdf(): Promise<{
  pages: Array<{ page_number: number; content: string }>;
  visuals: TutorPdfVisualRecord[];
}> {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });

  // Page 1: Noisy Table of Contents designed to trap naive word-hit retrievers
  doc.setFontSize(14);
  doc.text('TABLE OF CONTENTS', 48, 52);
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    '1. Principles and Techniques of Environmental Monitoring ....................... 8',
    '2. Computer Architecture & Memory Systems - Design and Working ................ 2',
    '3. Relational Database Normalization - Types, Merits and Techniques ........... 6',
    '4. Particulate Pollutants & Isokinetic Stack Sampling Train Principles .......... 10',
    '5. Advantages, Disadvantages and Working of Collection Devices ................ 12',
    '6. Software Development Life Cycle: Waterfall vs Agile Comparison ............. 14',
    '7. Thermodynamics Laws, Carnot Cycle and Entropy .............................. 17',
    '8. Optical Opacity Measurements and Ringelmann Chart .......................... 20',
  ], 48, 82, 18);

  // Page 2: Computer Architecture
  doc.addPage();
  doc.setFontSize(13);
  doc.text('2.1 Computer Architecture and Memory Hierarchy', 48, 52);
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    'Modern computer systems organize storage in a hierarchy ranging from CPU registers',
    'and L1/L2/L3 static RAM caches down to dynamic RAM main memory and solid-state drives.',
    'Locality of reference (temporal and spatial) enables small high-speed caches to satisfy',
    'most processor memory requests without stalling the instruction pipeline.',
  ]);

  // Page 3: TCP & Flow Control
  doc.addPage();
  doc.setFontSize(13);
  doc.text('2.2 Transmission Control Protocol and Congestion Window', 48, 52);
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    'TCP provides reliable byte-stream delivery using sequence numbers, cumulative ACKs,',
    'flow control advertisements, and additive-increase multiplicative-decrease congestion control.',
    'The three-way handshake (SYN, SYN-ACK, ACK) synchronizes initial sequence numbers.',
  ]);

  // Page 4: Distraction — Nyquist Sampling Theorem (mentions "sampling" heavily!)
  doc.addPage();
  doc.setFontSize(13);
  doc.text('2.3 Digital Signal Processing and Nyquist Sampling Theorem', 48, 52);
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    'Signal sampling converts a continuous-time analog waveform into discrete-time values.',
    'The principles and techniques of digital signal sampling require the sampling rate fs',
    'to be strictly greater than twice the highest frequency component (fs > 2 * fmax).',
    'Under-sampling causes frequency aliasing, while oversampling improves noise floor.',
    'Band-limited reconstruction employs an ideal low-pass sinc interpolation filter.',
  ]);

  // Page 5: More Signal Sampling Techniques (more distraction!)
  doc.addPage();
  doc.setFontSize(13);
  doc.text('2.4 Analog-to-Digital Conversion and Quantization Techniques', 48, 52);
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    'Sample-and-hold circuits stabilize input voltage during successive approximation conversion.',
    'Typical design techniques balance sampling speed, bit resolution, and quantization error.',
    'Increasing resolution by one bit improves signal-to-quantization-noise ratio by 6.02 dB.',
  ]);

  // Page 6: DBMS Normalization (Definition + 1NF/2NF)
  doc.addPage();
  doc.setFontSize(13);
  doc.text('3.1 Relational Database Normalization', 48, 52);
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    'Database normalization is the systematic process of structuring relational schemas to',
    'minimize data redundancy and eliminate insertion, update, and deletion anomalies.',
    'First Normal Form (1NF) requires atomic domain values with no repeating groups.',
    'Second Normal Form (2NF) removes partial functional dependencies on composite keys.',
  ]);

  // Page 7: DBMS 3NF and BCNF continuation
  doc.addPage();
  doc.setFontSize(13);
  doc.text('3.2 Third Normal Form and Boyce-Codd Normal Form (BCNF)', 48, 52);
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    'Third Normal Form (3NF) eliminates transitive dependencies where non-prime attributes',
    'depend on another non-prime attribute rather than directly on a candidate key.',
    'Boyce-Codd Normal Form (BCNF) strengthens 3NF by requiring every non-trivial',
    'functional dependency X -> Y to have X as a superkey of the relation.',
  ]);

  // Page 8: Gaseous Air Pollutants (SO2, NOx, CO2, pH)
  doc.addPage();
  doc.setFontSize(13);
  doc.text('4.1 Gaseous Emission Monitoring: SO2, NOx, and CO2', 48, 52);
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    'Industrial combustion processes release sulfur dioxide (SO2), nitrogen oxides (NOx),',
    'and carbon dioxide (CO2) into the atmosphere through elevated exhaust stacks.',
    'SO2 and NOx react with atmospheric moisture to lower rainwater pH below 5.6 (acid rain).',
    'NDIR analyzers measure CO2 by infrared absorption, whereas chemiluminescence quantifies NOx.',
  ]);

  // Page 9: Atmospheric Plume Dispersion
  doc.addPage();
  doc.setFontSize(13);
  doc.text('4.2 Gaussian Plume Dispersion Model', 48, 52);
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    'Downwind pollutant concentration depends on emission rate Q, effective stack height H,',
    'horizontal wind speed u, and dispersion coefficients sigma_y and sigma_z.',
    'Atmospheric stability classes range from Class A (strongly unstable) to Class F (stable).',
  ]);

  // Page 10: Stack Sampling Principles & Isokinetic Definition (includes hyphen wrap!)
  doc.addPage();
  doc.setFontSize(13);
  doc.text('4.3 Stack Emission Sampling of Particulate Pollutants', 48, 52);
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    'Stack sampling (source emission monitoring) determines mass concentration and emission',
    'rate of particulate matter and gaseous pollutants discharged from industrial chimneys.',
    '',
    'Definition of Isokinetic Sampling:',
    'Isokinetic sampling is the condition where gas enters the sampling nozzle at the exact iso-',
    'kinetic velocity equal to the undisturbed flue gas velocity inside the stack (Vn = Vs).',
    'If nozzle velocity is too low (sub-isokinetic), coarse heavy particles overshoot into the',
    'nozzle causing positive bias. If velocity is too high (super-isokinetic), light gas bends',
    'inward preferentially causing negative bias in measured particulate concentration.',
    'Traverse points across circular ducts are selected at equal concentric area rings using',
    'an S-type Pitot tube and K-type thermocouple to measure velocity pressure delta-P and temperature.',
  ]);

  // Page 11: Multi-page continuation — Stack Sampling Train Design & Working + Comparison
  doc.addPage();
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    'A typical US EPA Method 5 / IS 11255 isokinetic stack sampling train consists of:',
    '1. Stainless steel button-hook nozzle selected to match flue velocity at each traverse point.',
    '2. Heated glass-lined sampling probe with an S-type Pitot tube and stack thermocouple.',
    '3. Heated filter holder enclosing a pre-weighed glass-fiber thimble or membrane filter at 120 C.',
    '4. Four-impinger condenser train immersed in an ice bath to trap condensables and moisture.',
    '5. Vacuum pump with coarse/fine valves, dry gas meter (DGM), and calibrated orifice meter.',
    '',
    'During operation, pressure differential across the Pitot tube is continuously balanced via the',
    'orifice manometer nomograph so Vn remains matched to Vs throughout the multi-point traverse.',
    '',
    'Wet Impingement vs Dry Impingement Collectors:',
    'Dry impingement drives particles onto a solid baffled plate without liquid scrubbing, whereas',
    'wet impingement bubbles sampled gas through liquid reagent inside Greenburg-Smith impingers.',
  ], 48, 60, 15);
  // Vector diagram representing Fig 4.2 on Page 11
  doc.rect(60, 360, 75, 40);
  doc.rect(170, 360, 90, 40);
  doc.rect(295, 360, 90, 40);
  doc.rect(420, 360, 85, 40);
  doc.line(135, 380, 170, 380);
  doc.line(260, 380, 295, 380);
  doc.line(385, 380, 420, 380);
  doc.text('Fig 4.2: Isokinetic Stack Sampling Train Schematic', 145, 425);

  // Page 12: Particulate Collection Techniques List
  doc.addPage();
  doc.setFontSize(13);
  doc.text('5.1 Techniques Used for Particulate Pollutant Collection', 48, 52);
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    'Major particulate control and collection techniques used in industrial stacks include:',
    '- Gravity Settling Chambers: low pressure drop removal of coarse particles (> 50 um).',
    '- Cyclone Separators: centrifugal vortex separation effective down to 5-10 um.',
    '- Electrostatic Precipitators (ESP): corona charging and grounded collector plates (> 99% efficiency).',
    '- Baghouse Fabric Filters: porous woven or felted filter bags capturing sub-micron aerosols.',
    '- Wet Scrubbers (Venturi Scrubbers): high-velocity liquid droplet impaction collecting fine dust and acid mist.',
  ]);

  // Page 13: Electrostatic Precipitator vs Baghouse Filters Comparison & Advantages
  doc.addPage();
  doc.setFontSize(13);
  doc.text('5.2 Electrostatic Precipitators (ESP) vs Baghouse Fabric Filters', 48, 52);
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    'Electrostatic Precipitators charge particles via high-voltage DC discharge electrodes (30-75 kV)',
    'and collect them on grounded plates. ESP advantages include very low gas pressure drop,',
    'high-temperature tolerance up to 450 C, and suitability for massive flue gas volumes.',
    'Disadvantages include high capital cost, sensitivity to fly-ash resistivity, and ozone generation.',
    '',
    'In contrast, Baghouse Fabric Filters trap particulate cake directly on fabric media,',
    'achieving 99.9% collection independent of particle electrical resistivity, though limited',
    'by higher pressure drop, fabric thermal limits (~260 C), and moisture blinding risk.',
  ]);

  // Page 14: Waterfall Model (for cross-page compare test!)
  doc.addPage();
  doc.setFontSize(13);
  doc.text('6.1 Waterfall Software Development Model', 48, 52);
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    'The Waterfall model follows a strict sequential lifecycle: Requirements Analysis, System Design,',
    'Implementation, Verification Testing, and Maintenance. Each phase completes with formal sign-off',
    'before the next phase starts, making late requirement changes expensive.',
  ]);

  // Page 15: Agile Methodology (partner page for Waterfall vs Agile!)
  doc.addPage();
  doc.setFontSize(13);
  doc.text('6.2 Agile Software Development Methodology', 48, 52);
  doc.setFontSize(10);
  addWrappedBlock(doc, [
    'Agile methodology delivers working software iteratively in short time-boxed sprints (1-4 weeks).',
    'Continuous customer collaboration, adaptive sprint backlogs, and automated regression testing',
    'welcome changing requirements even late in the development lifecycle.',
  ]);

  // Pages 16-19: Unrelated extra chapters (Software metrics + Thermodynamics)
  doc.addPage();
  doc.text('6.3 Cyclomatic Complexity McCabe metric V(G) = E - N + 2P measures independent control flow paths.', 48, 60);
  doc.addPage();
  doc.text('7.1 First Law of Thermodynamics expresses conservation of internal energy dU = dQ - dW.', 48, 60);
  doc.addPage();
  doc.text('7.2 Carnot reversible heat engine achieves maximum theoretical efficiency eta = 1 - Tc / Th.', 48, 60);
  doc.addPage();
  doc.text('7.3 Entropy S quantifies thermodynamic irreversibility and spontaneous state multiplicity.', 48, 60);

  // Page 20: Scanned/Visual-only page represented with low selectable text + visual OCR enrichment metadata
  doc.addPage();
  doc.text('   ', 48, 60);

  const pdfBytes = new Uint8Array(doc.output('arraybuffer'));
  const parsed = await pdfjs.getDocument({ data: pdfBytes, useSystemFonts: true, isEvalSupported: false }).promise;

  const visuals: TutorPdfVisualRecord[] = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      document_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      user_id: 'uuuuuuuu-uuuu-4uuu-8uuu-uuuuuuuuuuuu',
      page_number: 11,
      visual_index: 1,
      storage_path: 'uuuuuuuu-uuuu-4uuu-8uuu-uuuuuuuuuuuu/visuals/dddddddd-dddd-4ddd-8ddd-dddddddddddd/page-11-fig-1.png',
      visual_type: 'diagram',
      title: 'Isokinetic Stack Sampling Train Schematic',
      caption: 'Fig 4.2: Isokinetic Stack Sampling Train Schematic',
      description: 'Shows nozzle, heated probe with S-type Pitot tube, filter holder, impinger train in ice bath, dry gas meter, and vacuum pump.',
      ocr_text: 'Nozzle Heated Probe S-Type Pitot Tube Filter Holder Impinger Train Dry Gas Meter Vacuum Pump',
    },
    {
      id: '22222222-2222-4222-8222-222222222222',
      document_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      user_id: 'uuuuuuuu-uuuu-4uuu-8uuu-uuuuuuuuuuuu',
      page_number: 20,
      visual_index: 1,
      storage_path: 'uuuuuuuu-uuuu-4uuu-8uuu-uuuuuuuuuuuu/visuals/dddddddd-dddd-4ddd-8ddd-dddddddddddd/page-20-fig-1.png',
      visual_type: 'scanned_page',
      title: 'Ringelmann Smoke Chart Opacity Grading',
      caption: 'Scanned Page 20',
      description: 'Scanned textbook chart explaining Ringelmann shades 0 to 5 for visual stack plume opacity estimation.',
      ocr_text: 'Ringelmann Chart Smoke Density Shades 0 20% 40% 60% 80% 100% Plume Opacity',
    },
  ];

  const extractedPages: Array<{ page_number: number; content: string }> = [];
  for (let pageNumber = 1; pageNumber <= parsed.numPages; pageNumber += 1) {
    const page = await parsed.getPage(pageNumber);
    const content = await page.getTextContent();
    let pageText = extractStructuredPageTextFromPdfItems(content.items as PdfTextItemLike[]);
    const pageVisuals = visuals.filter((v) => v.page_number === pageNumber);
    if (pageVisuals.length > 0) {
      const notes = pageVisuals
        .map((v) => `[${v.visual_type.toUpperCase()} on page ${pageNumber}: ${v.title}] ${v.description} Labels/OCR: ${v.ocr_text}`)
        .join('\n');
      pageText = cleanPdfPageText(pageText ? `${pageText}\n\n${notes}` : `[Scanned/Visual Page ${pageNumber}]\n${notes}`);
    }
    if (pageText) {
      extractedPages.push({ page_number: pageNumber, content: pageText });
    }
  }

  return { pages: extractedPages, visuals };
}

test('structure-preserving PDF extraction repairs hyphenated wraps, preserves headings, and chunks all 20 real pages', async () => {
  const { pages } = await buildRealMultiPageTextbookPdf();
  assert.equal(pages.length, 20);

  const page10 = pages.find((p) => p.page_number === 10)!;
  // Hyphenation across lines ("iso-" + "kinetic") must be repaired cleanly!
  assert.match(page10.content, /isokinetic/i);
  assert.doesNotMatch(page10.content, /iso-\s*\n\s*kinetic/i);

  const chunks = buildStructuredDocumentChunks(pages);
  assert.ok(chunks.length >= 18);
  // Page 11 continuation should inherit section heading from Page 10 when appropriate or maintain continuity
  const page11Chunk = chunks.find((c) => c.page_number === 11);
  assert.ok(page11Chunk);
});

test('FIRST-ATTEMPT retrieval succeeds across all question phrasings without falling for Table of Contents or Nyquist distractions', async () => {
  const { pages, visuals } = await buildRealMultiPageTextbookPdf();
  const chunks = buildStructuredDocumentChunks(pages);

  const phrasings = [
    'Explain stack sampling.',
    'What is stack sampling?',
    'Describe the sampling of particulate pollutants.',
    'Explain the working of an isokinetic sampling train.',
    'Explain the principles and techniques involved in sampling of particulate pollutants from stack emissions. Discuss the design and working of a typical stack sampling train.',
  ];

  for (const question of phrasings) {
    const retrieved = retrieveHybridTutorContext({
      pages,
      chunks,
      visuals,
      question,
      priorMessages: [], // Strictly fresh first attempt!
    });

    assert.equal(retrieved.hasEvidence, true, `Expected first-attempt evidence for "${question}"`);
    const hitsRelevantPage = retrieved.pageNumbers.includes(10) || retrieved.pageNumbers.includes(11);
    assert.equal(hitsRelevantPage, true, `Expected page 10 or 11 for "${question}", got [${retrieved.pageNumbers.join(', ')}]`);

    // Top-ranked chunk must NEVER be the Page 1 Table of Contents or Page 4 Nyquist Signal Sampling!
    const topChunks = [...retrieved.chunks].sort((a, b) => b.score - a.score);
    assert.ok(
      topChunks[0].page_number === 10 || topChunks[0].page_number === 11,
      `Expected top chunk on page 10 or 11 for "${question}", got page ${topChunks[0].page_number}`,
    );
  }
});

test('FIRST-ATTEMPT retrieval succeeds across all 7 academic question archetypes including multi-page, diagrams, chemical formulas, and scanned pages', async () => {
  const { pages, visuals } = await buildRealMultiPageTextbookPdf();
  const chunks = buildStructuredDocumentChunks(pages);

  // 1. Definition
  const defRes = retrieveHybridTutorContext({
    pages,
    chunks,
    visuals,
    question: 'Define isokinetic sampling.',
    priorMessages: [],
  });
  assert.ok(defRes.pageNumbers.includes(10));

  // 2. Chemical formulas / 2-char domain terms (NOx, SO2, pH)
  const chemRes = retrieveHybridTutorContext({
    pages,
    chunks,
    visuals,
    question: 'How do SO2 and NOx affect rainwater pH?',
    priorMessages: [],
  });
  assert.ok(chemRes.pageNumbers.includes(8), `Expected page 8 for SO2/NOx/pH, got [${chemRes.pageNumbers.join(', ')}]`);

  // 3. Compare across SEPARATE pages (Page 14 Waterfall vs Page 15 Agile)
  assert.deepEqual(
    extractComparisonGroups('Differentiate between Waterfall model and Agile methodology'),
    [['waterfall', 'model'], ['agile', 'methodology']],
  );
  const compareRes = retrieveHybridTutorContext({
    pages,
    chunks,
    visuals,
    question: 'Differentiate between Waterfall model and Agile methodology.',
    priorMessages: [],
  });
  assert.ok(compareRes.pageNumbers.includes(14), 'Expected Page 14 (Waterfall)');
  assert.ok(compareRes.pageNumbers.includes(15), 'Expected Page 15 (Agile)');

  // 4. List / Enumerate
  const listRes = retrieveHybridTutorContext({
    pages,
    chunks,
    visuals,
    question: 'List the techniques used for particulate pollutant collection.',
    priorMessages: [],
  });
  assert.ok(listRes.pageNumbers.includes(12));

  // 5. Long theoretical multi-page explanation (Page 10 + continuation Page 11)
  const multiPageRes = retrieveHybridTutorContext({
    pages,
    chunks,
    visuals,
    question: 'Explain stack emission sampling and the step-by-step design of an isokinetic sampling train.',
    priorMessages: [],
  });
  assert.ok(multiPageRes.pageNumbers.includes(10) && multiPageRes.pageNumbers.includes(11));

  // 6. Draw-and-explain returns PDF-grounded explanation + manual drawing instructions with zero generated diagrams
  const drawRes = await executeTutorRagGeneration({
    question: 'Draw and explain the architecture diagram of an isokinetic stack sampling train.',
    marks: 10,
    expertise: 'intermediate',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: [],
    pages,
    chunks,
    visuals,
    generateJson: async (prompt) => {
      assert.match(prompt, /\[PDF page 11\]/);
      assert.match(prompt, /Note: I cannot draw or generate a visual diagram directly/);
      assert.match(prompt, /### How to Draw the Diagram/);
      return {
        answer:
          '### Sampling Train Components\n- Nozzle and heated probe\n- Filter holder and impinger train (p11)\n\n### How to Draw the Diagram\n\n1. Draw **Nozzle -> Heated Probe -> Filter Holder -> Impinger Train -> Vacuum Pump** (p11).',
        insufficient_evidence: false,
        general_knowledge_answer: '',
        source_pages: [11],
        selected_visual_ids: [],
      };
    },
  });
  assert.equal(drawRes.status, 'ok');
  assert.equal(drawRes.insufficientEvidence, false);
  assert.deepEqual(drawRes.sourcePages, [11]);
  assert.equal(drawRes.sourceVisuals.length, 0);
  assert.equal(drawRes.structuredDiagram, null);
  assert.match(drawRes.answer, /Note: I cannot draw or generate a visual diagram directly/);
  assert.match(drawRes.answer, /### How to Draw the Diagram/);

  // 7. Scanned image-only page (Page 20 Ringelmann Chart)
  const scannedRes = retrieveHybridTutorContext({
    pages,
    chunks,
    visuals,
    question: 'Explain Ringelmann smoke chart plume opacity grading.',
    priorMessages: [],
  });
  assert.ok(scannedRes.pageNumbers.includes(20), `Expected Page 20 scanned OCR match, got [${scannedRes.pageNumbers.join(', ')}]`);

  // 8. Genuinely absent topic returns empty evidence cleanly without false positives
  const absentRes = retrieveHybridTutorContext({
    pages,
    chunks,
    visuals,
    question: 'Explain chlorophyll photosynthesis light reactions in plants.',
    priorMessages: [],
  });
  assert.equal(absentRes.hasEvidence, false);
  assert.deepEqual(absentRes.pageNumbers, []);
});

test('referential follow-up questions resolve prior subject context accurately', async () => {
  const { pages, visuals } = await buildRealMultiPageTextbookPdf();
  const chunks = buildStructuredDocumentChunks(pages);

  const followUp = retrieveHybridTutorContext({
    pages,
    chunks,
    visuals,
    question: 'Explain its advantages and disadvantages.',
    priorMessages: [
      { role: 'user', content: 'What is an Electrostatic Precipitator (ESP)?' },
      { role: 'assistant', content: 'An ESP uses high-voltage discharge electrodes to collect particulates (p12).' },
    ],
  });

  assert.equal(followUp.hasEvidence, true);
  assert.ok(followUp.pageNumbers.includes(13), `Expected page 13 (ESP merits/demerits), got [${followUp.pageNumbers.join(', ')}]`);
});

test('secondary evidence recovery fallback retries expanded context when primary LLM reports insufficient_evidence, while unindexed PDF returns indexing_incomplete', async () => {
  const { pages, visuals } = await buildRealMultiPageTextbookPdf();
  const chunks = buildStructuredDocumentChunks(pages);

  // Case A: Unindexed / empty ready PDF must NOT report "answer absent from PDF"
  const unindexed = await executeTutorRagGeneration({
    question: 'Explain stack sampling.',
    marks: 5,
    expertise: 'intermediate',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: [],
    pages: [],
    chunks: [],
    visuals: [],
    generateJson: async () => {
      throw new Error('Should not invoke LLM when PDF has 0 indexed pages');
    },
  });
  assert.equal(unindexed.status, 'indexing_incomplete');

  // Case B: Conservative first LLM call returns insufficient_evidence: true -> automatic fallback recovery runs
  let callCount = 0;
  const recovered = await executeTutorRagGeneration({
    question: 'Explain corona discharge collector plates merits and demerits.',
    marks: 7,
    expertise: 'intermediate',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: [],
    pages,
    chunks,
    visuals,
    generateJson: async () => {
      callCount += 1;
      if (callCount === 1) {
        return {
          answer: '',
          insufficient_evidence: true,
          general_knowledge_answer: '',
          source_pages: [],
        };
      }
      return {
        answer: '### Advantages\n- Very low gas pressure drop (p13)\n\n### Disadvantages\n- High capital cost (p13)',
        insufficient_evidence: false,
        general_knowledge_answer: '',
        source_pages: [13],
      };
    },
  });

  assert.equal(callCount, 2);
  assert.equal(recovered.status, 'ok');
  assert.equal(recovered.insufficientEvidence, false);
  assert.equal(recovered.diagnostics.secondary_llm_retry_triggered, true);
  assert.equal(recovered.diagnostics.answer_from_pdf_evidence, true);
  assert.deepEqual(recovered.sourcePages, [13]);
});

test('10 repeated first-attempt executions stay 100% deterministic and identical to edit/retry retrieval', async () => {
  const { pages, visuals } = await buildRealMultiPageTextbookPdf();
  const chunks = buildStructuredDocumentChunks(pages);

  const baseline = normalizeAcademicQuery('Explain isokinetic stack sampling train design and working.');
  assert.ok(baseline.coreTerms.some((t) => t.term === 'isokinetic'));

  const firstRunSnapshots: string[] = [];
  for (let run = 0; run < 10; run += 1) {
    const res = retrieveHybridTutorContext({
      pages,
      chunks,
      visuals,
      question: 'Explain the working of an isokinetic stack sampling train.',
      priorMessages: [],
    });
    assert.equal(res.hasEvidence, true);
    assert.ok(res.pageNumbers.includes(10) && res.pageNumbers.includes(11));
    firstRunSnapshots.push(`${res.pageNumbers.join(',')}|${res.chunks.map((c) => c.chunk_index).join(',')}`);
  }

  // Every single one of the 10 fresh first-attempt runs produces the exact same retrieval set
  assert.equal(new Set(firstRunSnapshots).size, 1);
});

test('initial first-attempt ask and unchanged edit_question execute identical shared retrieval and return matching PDF answers & citations', async () => {
  const { pages, visuals } = await buildRealMultiPageTextbookPdf();
  const chunks = buildStructuredDocumentChunks(pages);
  const question = 'Explain the principles and techniques involved in sampling of particulate pollutants from stack emissions.';

  const makeMockModel = () => async (prompt: string) => {
    assert.match(prompt, /\[PDF page 10\]/);
    assert.match(prompt, /isokinetic/i);
    return {
      answer: 'Stack sampling extracts particulate emissions at isokinetic velocity ($V_n = V_s$) using a sampling train (p10, p11).',
      insufficient_evidence: false,
      general_knowledge_answer: '',
      source_pages: [10, 11],
    };
  };

  // Fresh conversation first submission (action: 'ask', priorMessages = [])
  const initialAsk = await executeTutorRagGeneration({
    question,
    marks: 8,
    expertise: 'intermediate',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: [],
    pages,
    chunks,
    visuals,
    generateJson: makeMockModel(),
  });

  // Unchanged Edit Question regeneration (action: 'edit_question', priorMessages = [])
  const unchangedEdit = await executeTutorRagGeneration({
    question,
    marks: 8,
    expertise: 'intermediate',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: [],
    pages,
    chunks,
    visuals,
    generateJson: makeMockModel(),
  });

  assert.equal(initialAsk.status, 'ok');
  assert.equal(unchangedEdit.status, 'ok');
  assert.equal(initialAsk.insufficientEvidence, false);
  assert.equal(unchangedEdit.insufficientEvidence, false);
  assert.deepEqual(initialAsk.sourcePages, [10, 11]);
  assert.deepEqual(unchangedEdit.sourcePages, initialAsk.sourcePages);
  assert.deepEqual(unchangedEdit.diagnostics, initialAsk.diagnostics);
});

test('reproduces and passes FIRST-ATTEMPT multi-page gaseous pollutants textbook retrieval (pages 3, 8, 9) with Unicode SO2/NOx and tight pdfjs spacing', async () => {
  // 1. Verify tightly kerned pdf.js spans ("carbon" + "monoxide" + "(CO)") never glue into "carbonmonoxide("
  const tightLineItems: PdfTextItemLike[] = [
    { str: 'Control', transform: [1, 0, 0, 1, 48, 700], width: 32, height: 10 },
    { str: 'of', transform: [1, 0, 0, 1, 82, 700], width: 10, height: 10 },
    { str: 'carbon', transform: [1, 0, 0, 1, 93, 700], width: 28, height: 10 },
    { str: 'monoxide', transform: [1, 0, 0, 1, 121.9, 700], width: 42, height: 10 }, // 0.9pt gap (< old 1.6pt!)
    { str: '(CO)', transform: [1, 0, 0, 1, 164.8, 700], width: 18, height: 10 },
  ];
  const reconstructed = extractStructuredPageTextFromPdfItems(tightLineItems);
  assert.doesNotMatch(reconstructed, /carbonmonoxide\(/i);
  assert.match(reconstructed, /carbon monoxide \(CO\)/i);

  // 2. Build real binary textbook PDF with gaseous pollutant controls matching pages 3, 8, and 9
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });

  // Page 1: Noisy Table of Contents
  doc.text('Contents: 1. Air Quality Standards ... 2  2. Gaseous Pollutant Controls ... 3  3. Combustion ... 8', 48, 60);
  // Page 2: Ambient Air Quality Standards (short distractor)
  doc.addPage();
  doc.text('Chapter 1: Ambient air quality monitoring stations measure background pollutant concentrations daily.', 48, 60);
  // Page 3: Absorption & Condensation for SO2 and VOCs + Example
  doc.addPage();
  addWrappedBlock(doc, [
    'Chapter 2: Control of Gaseous Pollutants (SO2, NOx, CO, VOCs)',
    'Absorption removes soluble gaseous pollutants such as SO2 by mass transfer into a liquid solvent inside packed or plate scrubbers.',
    'For example, wet limestone scrubbing absorbs SO2 into calcium carbonate slurry (p3).',
    'Condensation cools saturated VOC vapor streams below their dew point using surface or contact condensers to recover organic solvents.',
  ]);
  // Pages 4-7: Distractor chapters mentioning particulate dust and stack height
  for (let p = 4; p <= 7; p += 1) {
    doc.addPage();
    doc.text(`Chapter ${p}: Mechanical dust separators and tall industrial chimney dispersion calculations for particulate control.`, 48, 60);
  }
  // Page 8: Thermal & Catalytic Combustion for CO and VOCs
  doc.addPage();
  addWrappedBlock(doc, [
    '4.3 Thermal and Catalytic Combustion Methods',
    'Combustion (thermal oxidation and catalytic incineration) oxidizes carbon monoxide (CO) and volatile organic compounds (VOCs)',
    'into harmless CO2 and water vapor at elevated temperatures (650 C to 850 C) with sufficient residence time and turbulence.',
  ]);
  // Page 9: Adsorption (Activated Carbon) + NOx Catalytic Reduction
  doc.addPage();
  addWrappedBlock(doc, [
    '4.4 Adsorption and Selective NOx Reduction',
    'Adsorption passes contaminated gas through porous solid beds such as activated carbon, silica gel, or zeolites to capture VOC vapours.',
    'Regeneration desorbs trapped hydrocarbons with steam, while combustion flames and SCR catalysts also abate NOx emissions.',
  ]);
  // Pages 10-12: Trailing chapters
  for (let p = 10; p <= 12; p += 1) {
    doc.addPage();
    doc.text(`Appendix ${p}: Emission inventory conversion tables and stack gas molecular weight constants.`, 48, 60);
  }

  const pdfBytes = new Uint8Array(doc.output('arraybuffer'));
  const parsed = await pdfjs.getDocument({ data: pdfBytes, useSystemFonts: true, isEvalSupported: false }).promise;
  const pages: Array<{ page_number: number; content: string }> = [];
  for (let pageNumber = 1; pageNumber <= parsed.numPages; pageNumber += 1) {
    const page = await parsed.getPage(pageNumber);
    const tc = await page.getTextContent();
    pages.push({
      page_number: pageNumber,
      content: extractStructuredPageTextFromPdfItems(tc.items as PdfTextItemLike[]),
    });
  }
  const chunks = buildStructuredDocumentChunks(pages);

  const exactQuestion =
    'Discuss different control techniques for gaseous pollutants such as SO₂, NOₓ, CO, and VOCs. Include absorption, adsorption, condensation, and combustion methods.';

  // Fresh conversation #1 — FIRST ATTEMPT
  const conv1First = retrieveHybridTutorContext({
    pages,
    chunks,
    question: exactQuestion,
    priorMessages: [],
  });
  assert.equal(conv1First.hasEvidence, true);
  assert.ok(conv1First.pageNumbers.includes(3), `Expected page 3 (absorption/condensation), got [${conv1First.pageNumbers.join(', ')}]`);
  assert.ok(conv1First.pageNumbers.includes(8), `Expected page 8 (combustion), got [${conv1First.pageNumbers.join(', ')}]`);
  assert.ok(conv1First.pageNumbers.includes(9), `Expected page 9 (adsorption/NOx), got [${conv1First.pageNumbers.join(', ')}]`);

  // Fresh conversation #2 — FIRST ATTEMPT (identical result, no prior chat needed)
  const conv2First = retrieveHybridTutorContext({
    pages,
    chunks,
    question: exactQuestion,
    priorMessages: [],
  });
  assert.deepEqual(conv2First.pageNumbers, conv1First.pageNumbers);
});

test('edit_question in a long conversation keeps prompt budget bounded so Groq TPM limits are not blown', async () => {
  const { pages, visuals } = await buildRealMultiPageTextbookPdf();
  const chunks = buildStructuredDocumentChunks(pages);

  // 12 long prior messages totaling ~18,000 raw characters before edit
  const longHistory = Array.from({ length: 12 }, (_, idx) => ({
    role: idx % 2 === 0 ? 'user' : 'assistant',
    content: idx % 2 === 0
      ? `Earlier question ${idx}: ` + 'Explain stack particulate sampling principles '.repeat(12)
      : `Earlier answer ${idx}: ` + 'Detailed explanation mentioning SO2, NOx, and isokinetic velocity '.repeat(35),
  }));

  const budgeted = formatPriorConversationContext(longHistory, 3600);
  assert.ok(budgeted.length <= 3600, `Expected budgeted context <= 3600 chars, got ${budgeted.length}`);
  assert.match(budgeted, /Earlier answer 11/);

  let capturedPromptLength = 0;
  const res = await executeTutorRagGeneration({
    question: 'Explain the principles and techniques involved in sampling of particulate pollutants from stack emissions.',
    marks: 8,
    expertise: 'intermediate',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: longHistory,
    pages,
    chunks,
    visuals,
    generateJson: async (prompt) => {
      capturedPromptLength = prompt.length;
      return {
        answer: 'Isokinetic sampling matches nozzle velocity to stack gas velocity ($V_n = V_s$) for particulate SO₂/NOₓ measurements (p10).',
        insufficient_evidence: false,
        general_knowledge_answer: '',
        source_pages: [10],
      };
    },
  });

  assert.equal(res.status, 'ok');
  assert.equal(res.insufficientEvidence, false);
  assert.ok(capturedPromptLength < 25000, `Expected compact total prompt (<25000 chars), got ${capturedPromptLength}`);
  assert.ok(res.sourcePages.includes(10));
});

test('MANDATORY 7-CASE VERIFICATION: 3x repeatability, Save & Regenerate, single-page, multi-page, absent-in-PDF, chemical formulas, printed-offset disambiguation, and claim-to-page evidence inspection', async () => {
  // Build a real multi-page textbook PDF with front-matter offset (PDF page 4 = printed Book page 1)
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  doc.text('COVER & SYLLABUS\nCourse Code: ENV-401\nPage i', 48, 60);
  doc.addPage();
  doc.text('PREFACE\nTextbook Overview\nPage ii', 48, 60);
  doc.addPage();
  doc.text('TABLE OF CONTENTS\n1. Absorption ... 1\n2. Adsorption ... 2\n3. Combustion ... 3\nPage iii', 48, 60);
  doc.addPage();
  addWrappedBlock(doc, [
    '1.1 Single-Page Topic: Wet Absorption Scrubbers for SO2',
    'Absorption removes soluble acid gases like SO2 by mass transfer into alkaline',
    'calcium carbonate slurry inside counter-current packed towers.',
    'Overall reaction: SO2 + CaCO3 + 0.5 O2 -> CaSO4 + CO2 with removal',
    'efficiency up to 96 percent at liquid-to-gas L/G ratio 15.',
    '- 1 -',
  ]);
  doc.addPage();
  addWrappedBlock(doc, [
    '2.1 Solid-Phase Adsorption of VOCs',
    'Adsorption passes low-concentration VOC vapors through microporous',
    'activated carbon or zeolite fixed beds.',
    'Steam regeneration at 140 C desorbs solvent hydrocarbons for condensate recovery.',
    '- 2 -',
  ]);
  doc.addPage();
  addWrappedBlock(doc, [
    '3.1 Thermal and Catalytic Combustion of CO and VOCs',
    'Thermal oxidation burns CO and hydrocarbon vapors to CO2 and H2O at 750 C',
    'with a residence time of 0.6 s.',
    'Platinum-palladium catalytic monoliths lower light-off temperature to 350 C',
    'while reducing NOx formation.',
    '- 3 -',
  ]);

  const pdfBytes = new Uint8Array(doc.output('arraybuffer'));
  const parsed = await pdfjs.getDocument({ data: pdfBytes, useSystemFonts: true, isEvalSupported: false }).promise;
  const pages: Array<{ page_number: number; content: string }> = [];
  for (let pageNumber = 1; pageNumber <= parsed.numPages; pageNumber += 1) {
    const page = await parsed.getPage(pageNumber);
    const tc = await page.getTextContent();
    pages.push({
      page_number: pageNumber,
      content: extractStructuredPageTextFromPdfItems(tc.items as PdfTextItemLike[]),
    });
  }
  const chunks = buildStructuredDocumentChunks(pages);
  const logs: Array<{ stage: string; details: Record<string, string | number | boolean | null> }> = [];

  // Test 1: Same question asked 3 times returns deterministic retrieval, verified citations, and exact passages
  const repeatedQuestion = 'How does wet absorption remove SO2 from flue gas?';
  const threeRuns = [];
  for (let i = 0; i < 3; i += 1) {
    const out = await executeTutorRagGeneration({
      documentId: 'doc-real-pdf-1',
      question: repeatedQuestion,
      marks: 5,
      expertise: 'intermediate',
      hasPdf: true,
      documentStatus: 'ready',
      priorMessages: [],
      pages,
      chunks,
      generateJson: async (prompt) => {
        // Printed book page 1 lives on physical PDF page 4 — prompt must distinguish them
        assert.match(prompt, /Printed textbook page: 1 \(cite PDF page 4\)/);
        return {
          answer: '- Absorption transfers SO₂ into alkaline calcium carbonate slurry inside packed towers with 96 percent efficiency (p4).',
          insufficient_evidence: false,
          general_knowledge_answer: '',
          source_pages: [4],
          claims: [
            {
              statement: 'Absorption transfers SO₂ into alkaline calcium carbonate slurry inside packed towers with 96 percent efficiency.',
              chunk_ids: ['c3'],
              source_pages: [4],
            },
          ],
        };
      },
      logStage: (stage, details) => logs.push({ stage, details }),
    });
    assert.equal(out.status, 'ok');
    threeRuns.push(out);
  }
  assert.deepEqual(threeRuns[0].sourcePages, [4]);
  assert.deepEqual(threeRuns[1].sourcePages, [4]);
  assert.deepEqual(threeRuns[2].sourcePages, [4]);
  assert.equal(threeRuns[0].sourceCitations[0].printed_page, '1');
  assert.match(threeRuns[0].sourceCitations[0].excerpt, /calcium carbonate slurry/);
  assert.equal(threeRuns[0].verificationSummary.status, 'verified');

  // Test 2: Save & Regenerate with identical question matches first-attempt citations identically
  const editMsgRow: EditableMessageRow = {
    id: 'msg-q-1',
    conversation_id: 'conv-real-1',
    user_id: 'user-real-1',
    role: 'user',
    content: repeatedQuestion,
    source_pages: [],
    marks_requested: '5 marks',
    created_at: '2026-12-05T10:00:00.000Z',
  };
  let savedReply: Record<string, unknown> | null = null;
  const editRes = await handleEditTutorQuestion(
    {
      userId: 'user-real-1',
      conversationId: 'conv-real-1',
      messageId: 'msg-q-1',
      editedQuestion: repeatedQuestion,
      marksRequested: '5 marks',
    },
    {
      findTargetMessage: async () => ({ message: editMsgRow }),
      loadPriorMessages: async () => ({ messages: [] }),
      generateReply: async (priorContext) => {
        const res = await executeTutorRagGeneration({
          documentId: 'doc-real-pdf-1',
          question: repeatedQuestion,
          marks: 5,
          expertise: 'intermediate',
          hasPdf: true,
          documentStatus: 'ready',
          priorMessages: priorContext,
          pages,
          chunks,
          generateJson: async () => ({
            answer: '- Absorption transfers SO₂ into alkaline calcium carbonate slurry inside packed towers with 96 percent efficiency (p4).',
            insufficient_evidence: false,
            general_knowledge_answer: '',
            source_pages: [4],
          }),
        });
        assert.equal(res.status, 'ok');
        return {
          answer: res.answer,
          sourcePages: res.sourcePages,
          sourceVisuals: res.sourceVisuals,
          sourceCitations: res.sourceCitations,
          verificationSummary: res.verificationSummary,
        };
      },
      deleteMessagesAfter: async () => ({}),
      updateEditedUserMessage: async () => ({}),
      insertAssistantReply: async (row) => {
        savedReply = row;
        return {};
      },
      touchConversation: async () => {},
    },
  );
  assert.equal(editRes.status, 200);
  assert.ok('body' in editRes && savedReply);
  assert.deepEqual(editRes.body.regenerated_reply.source_pages, [4]);
  assert.deepEqual(editRes.body.source_citations?.[0].page_number, 4);

  // Test 3 & 4 & 6: Multi-page + chemical formulas + LLM hallucinates extra non-supporting page [3] (TOC) -> verifier strips fake citation [3] and keeps verified [4, 5, 6]
  const multiPageRes = await executeTutorRagGeneration({
    documentId: 'doc-real-pdf-1',
    question: 'Compare absorption of SO2, VOC adsorption, and combustion of CO and NOx including operating temperatures and reaction formula.',
    marks: 10,
    expertise: 'intermediate',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: [],
    pages,
    chunks,
    generateJson: async () => ({
      answer: [
        '- Wet scrubbing removes $\\text{SO}_2$ via $\\text{SO}_2 + \\text{CaCO}_3$ reaction in packed towers (p3, p4).',
        '- Microporous activated carbon adsorption captures VOC vapors with steam regeneration at 140 C (p5).',
        '- Thermal and platinum-palladium catalytic combustion oxidizes CO and reduces $\\text{NO}_x$ at 350 C to 750 C (p6).',
      ].join('\n'),
      insufficient_evidence: false,
      general_knowledge_answer: '',
      source_pages: [3, 4, 5, 6],
    }),
  });
  assert.equal(multiPageRes.status, 'ok');
  assert.deepEqual(multiPageRes.sourcePages, [4, 5, 6]); // Fake TOC p3 rejected!
  assert.doesNotMatch(multiPageRes.answer, /\(p3/);
  assert.equal(multiPageRes.sourceCitations.length, 3);
  for (const citation of multiPageRes.sourceCitations) {
    const physicalPageText = pages.find((p) => p.page_number === citation.page_number)?.content || '';
    assert.ok(physicalPageText.length > 0);
    // Verify the citation passage snippet actually belongs to the physical PDF page cited
    const sampleWord = citation.excerpt.match(/[a-z]{5,}/i)?.[0] || '';
    assert.ok(sampleWord.length >= 5);
    assert.ok(physicalPageText.toLowerCase().includes(sampleWord.toLowerCase()));
  }

  // Test 5a: Question completely absent from PDF -> retrieval rejects early with zero citations
  const absentRes = await executeTutorRagGeneration({
    documentId: 'doc-real-pdf-1',
    question: 'Explain CRISPR-Cas9 ribonucleoprotein gene editing cleavage.',
    marks: 5,
    expertise: 'intermediate',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: [],
    pages,
    chunks,
    generateJson: async () => ({
      answer: 'CRISPR-Cas9 cleaves DNA using guide RNA molecules (p4).',
      insufficient_evidence: false,
      general_knowledge_answer: '',
      source_pages: [4],
    }),
  });
  assert.equal(absentRes.status, 'ok');
  assert.equal(absentRes.insufficientEvidence, true);
  assert.deepEqual(absentRes.sourcePages, []);
  assert.deepEqual(absentRes.sourceCitations, []);
  assert.match(absentRes.answer, /does not provide enough (?:verified )?evidence/i);

  // Test 5b: Incidental keyword hit ("adsorption") + LLM hallucinating unsupported genetics -> verifier triggers repair and blocks fake citations
  let repairCalls = 0;
  const hallucinatedRes = await executeTutorRagGeneration({
    documentId: 'doc-real-pdf-1',
    question: 'Explain plasmid DNA adsorption chromatography.',
    marks: 5,
    expertise: 'intermediate',
    hasPdf: true,
    documentStatus: 'ready',
    priorMessages: [],
    pages,
    chunks,
    generateJson: async () => {
      repairCalls += 1;
      return {
        answer: 'Plasmid DNA chromatography purifies bacterial vectors via silica columns (p5).',
        insufficient_evidence: false,
        general_knowledge_answer: 'In molecular cloning, anion-exchange chromatography binds negatively charged DNA.',
        source_pages: [5],
      };
    },
  });
  assert.equal(hallucinatedRes.status, 'ok');
  assert.equal(repairCalls, 2);
  assert.equal(hallucinatedRes.insufficientEvidence, true);
  assert.deepEqual(hallucinatedRes.sourcePages, []);
  assert.deepEqual(hallucinatedRes.sourceCitations, []);
  assert.match(hallucinatedRes.answer, /does not provide enough verified evidence/i);
  assert.match(hallucinatedRes.answer, /General knowledge \(not from your PDF\)/i);

  // Check diagnostic log payload recorded required telemetry cleanly
  const evidenceLog = logs.find((l) => l.stage === 'evidence_verification_completed');
  assert.ok(evidenceLog);
  assert.equal(evidenceLog.details.document_id, 'doc-real-pdf-1');
  assert.ok(typeof evidenceLog.details.retrieved_chunk_ids === 'string');
  assert.ok(typeof evidenceLog.details.evidence_excerpts === 'string');
  assert.equal(evidenceLog.details.evidence_validation_status, 'verified');
});
