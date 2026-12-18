import {
  classifyDiagramRequest,
  DIAGRAM_ONLY_DISCLAIMER,
  DIAGRAM_REQUEST_DISCLAIMER,
  isDiagramOrDrawRequest,
  type DiagramRequestMode,
  type TutorPdfVisualRecord,
} from '../_shared/aiTutorVisuals.ts';
import {
  isNumericalAptitudeTopic,
  isSyllogismOrLogicTopic,
  type DirectMcqAnswerStyle,
} from '../_shared/aiTutorDirectMcq.ts';
import { retrieveHybridTutorContext } from '../_shared/aiTutorRetrieval.ts';

export type TutorSourcePage = { page_number: number; content: string };
export type TutorMarkValue = 2 | 5 | 7 | 10 | 15 | number;
export type TutorQuestionArchetype =
  | 'numerical'
  | 'compare'
  | 'list'
  | 'define'
  | 'advantages_disadvantages'
  | 'draw_explain'
  | 'process_working'
  | 'discuss'
  | 'explain';

export function detectTutorQuestionArchetype(question: string): TutorQuestionArchetype {
  const q = question.trim().toLowerCase();

  // 1. Numerical / calculation problem
  if (
    /\bnumerical\b/.test(q) ||
    (/\b(calculate|compute|solve|find the value|determine the|evaluate the)\b/.test(q) &&
      (/\d/.test(q) || /\b(formula|velocity|rate|current|voltage|resistance|concentration|efficiency|flow|mass|pressure|volume|temperature|force|energy|power|equation)\b/.test(q)))
  ) {
    return 'numerical';
  }

  // 2. Compare / differentiate
  if (/\b(differentiate|distinguish|compare|contrast|difference between|differences between)\b|\bvs\.?\b/.test(q)) {
    return 'compare';
  }

  // 3. Advantages and disadvantages
  if (/\b(advantages and disadvantages|merits and demerits|pros and cons|benefits and limitations)\b/.test(q)) {
    return 'advantages_disadvantages';
  }

  // 4. Draw and explain / diagram-centric question
  if (isDiagramOrDrawRequest(q) && /\b(draw|sketch|diagram|architecture|flowchart|circuit|schematic|uml)\b/.test(q)) {
    return 'draw_explain';
  }

  // 5. Working / process / apparatus design sequence
  if (
    /\b(working|describe the working|working principle|procedure|step[- ]by[- ]step|algorithm|mechanism|how does|design and working|sampling train|process of)\b/.test(q)
  ) {
    return 'process_working';
  }

  // 6. List / enumerate / state
  if (/^\s*(list|enumerate|state|name|mention|what are the)\b/.test(q) || /\b(list the|techniques used|types of|methods of)\b/.test(q)) {
    return 'list';
  }

  // 7. Short / direct definition
  if (/^\s*(define|what is meant by|what is|what are)\b/.test(q) && !/\b(in detail|working|design|advantages|discuss)\b/.test(q)) {
    return 'define';
  }

  // 8. Discuss / analyze / evaluate
  if (/\b(discuss|critically|evaluate|analyze|analyse|significance of)\b/.test(q)) {
    return 'discuss';
  }

  return 'explain';
}

function archetypeStructureGuidance(archetype: TutorQuestionArchetype, marks: number): string {
  switch (archetype) {
    case 'numerical':
      return [
        'Question type detected: Numerical problem.',
        'Use clean mathematical problem-solving sections on separate lines: **Given Data** (values with units), **Formula**, **Substitution and Calculation** (step-by-step), and **Final Answer** (highlighted with correct units).',
        'Do NOT add definitions, unrelated theory, examples, or a conclusion.',
      ].join(' ');

    case 'compare':
      return [
        'Question type detected: Comparison / Differentiation.',
        'Present a clear Markdown comparison table (`| Parameter | ... | ... |`) using meaningful technical parameters.',
        marks >= 5
          ? 'Add at most a brief 1–2 sentence clarification below the table only if an important distinction needs emphasis. Do NOT add a forced Definition, Example, or Conclusion.'
          : 'Do NOT add unnecessary introductory, example, or concluding paragraphs.',
      ].join(' ');

    case 'list':
      return [
        'Question type detected: List / Enumeration.',
        'Provide direct bullet points (`- `) or numbered points (`1.`, `2.`), each with a concise bold term and brief point where marks warrant it.',
        'Avoid unnecessary introductory paragraphs, examples, and concluding summaries.',
      ].join(' ');

    case 'define':
      return [
        'Question type detected: Definition.',
        marks <= 3
          ? 'Give a precise, examiner-ready definition in 1–2 sentences (plus 1 brief clarifying bullet only if needed). Do NOT add headings, examples, advantages, or a conclusion.'
          : 'Start with a precise definition under an appropriate opening or heading, followed only by essential clarifying points or key characteristics matching the mark weight. Include an example only if it genuinely helps understand the definition; do NOT add a forced Conclusion.',
      ].join(' ');

    case 'advantages_disadvantages':
      return [
        'Question type detected: Advantages and Disadvantages.',
        'Use separate headings (`### Advantages` and `### Disadvantages` or `### Limitations`) with concise, specific bullet points (`- `). Do NOT force an unrequested Example or Conclusion.',
      ].join(' ');

    case 'draw_explain':
      return [
        'Question type detected: Diagram / Drawing Explanation.',
        'Structure the answer cleanly: Topic heading (when appropriate) -> Clear disclaimer note -> Complete academic explanation (Introduction, Main Components & Functions, Working Principle & Ordered Sequence, Energy/Material/Data Transformations) -> ### How to Draw the Diagram (specific numbered step-by-step manual drawing instructions for an exam or notebook).',
        'CRITICAL: NEVER output ASCII/Unicode box art, text diagrams (`+---+`, `|`, `--->`, box-drawing glyphs), image placeholders, or structured diagram JSON tokens.',
      ].join(' ');

    case 'process_working':
      return [
        'Question type detected: Design / Process / Working.',
        'Choose exact sections matching what is asked (for example: **Components and Design** if apparatus/train design is asked, followed by numbered **Working Steps** `1.`, `2.`, `3.` in operational sequence and key governing principle where relevant). Do NOT force an unrequested Example or Conclusion.',
      ].join(' ');

    case 'discuss':
      return [
        'Question type detected: Discussion / Critical Examination.',
        'Organize the relevant dimensions of the topic into natural, subject-appropriate headings and concise bullet points (including trade-offs, limitations, or applications only when directly relevant to the topic). Include a brief closing takeaway ONLY if the discussion genuinely calls for one.',
      ].join(' ');

    case 'explain':
    default:
      return [
        'Question type detected: Topic Explanation.',
        'Choose natural, topic-specific headings and concise bullet points or numbered steps that directly answer what is asked—do NOT force a rigid Definition -> Purpose -> Example -> Advantages -> Conclusion template.',
        'Only include a definition, example, or advantages/applications if they directly serve this specific question. Do NOT add a Conclusion unless genuinely warranted.',
      ].join(' ');
  }
}

export function retrieveTutorPages(
  pages: TutorSourcePage[],
  prompt: string,
  visuals: TutorPdfVisualRecord[] = [],
): TutorSourcePage[] {
  const retrieved = retrieveHybridTutorContext({
    pages,
    question: prompt,
    visuals,
    maxTotalChars: 11000,
    maxPrimaryChunks: 10,
  });

  if (!retrieved.chunks.length) return [];

  // Group chunks by primary page_number ordered by highest relevance score so
  // callers expecting retrievedPages[0] to be the top page keep deterministic ranking.
  const byPage = new Map<number, { page_number: number; parts: string[]; topScore: number }>();
  for (const chunk of retrieved.chunks) {
    const existing = byPage.get(chunk.page_number);
    if (existing) {
      existing.parts.push(chunk.content);
      if (chunk.score > existing.topScore) existing.topScore = chunk.score;
    } else {
      byPage.set(chunk.page_number, {
        page_number: chunk.page_number,
        parts: [chunk.content],
        topScore: chunk.score,
      });
    }
  }

  return [...byPage.values()]
    .sort((a, b) => b.topScore - a.topScore || a.page_number - b.page_number)
    .map((entry) => ({
      page_number: entry.page_number,
      content: entry.parts.join('\n\n'),
    }));
}

export function tutorMarkGuidance(marks: TutorMarkValue): string {
  const markCount = Math.max(1, Math.floor(Number(marks) || 1));
  const exact = {
    2: 'For 2 marks, write a concise, direct, exam-ready answer (1–3 crisp sentences or 2 essential points). Omit unnecessary headings, examples, introductions, and conclusions.',
    5: 'For 5 marks, provide focused exam coverage of the exact concept, key points, or steps asked—organized cleanly without filler, unrequested examples, or forced conclusions.',
    7: 'For 7 marks, provide developed explanation with clear section headings, substantive technical points or step-by-step working, and relevant specifics tailored to the question without padding or forced conclusions.',
    8: 'For 8 marks, provide detailed, exam-oriented coverage using well-chosen sections and technical bullet points or sequential steps covering all parts of the question thoroughly without filler or repetitive conclusions.',
    10: 'For 10 marks, deliver thorough, structured exam coverage across the key principles, mechanisms/components, step-by-step working or comparisons where applicable, and domain nuances—without forcing irrelevant sections or boilerplate conclusions.',
    15: 'For 15 marks, deliver comprehensive, high-depth exam coverage with well-organized sections, complete technical detail, mechanisms/classifications/steps where relevant, and equations or diagrams only when they clarify the topic—avoid padding or repetitive conclusions.',
  } as Record<number, string>;
  if (exact[markCount]) return exact[markCount];

  let band: string;
  if (markCount <= 2) band = 'Keep it concise and direct with essential points only.';
  else if (markCount <= 5) band = 'Cover the core points clearly with focused, well-structured detail.';
  else if (markCount <= 8) band = 'Provide detailed, structured coverage addressing every part of the question.';
  else if (markCount <= 12) band = 'Provide thorough multi-section technical depth across all asked aspects.';
  else band = 'Provide comprehensive, rigorous exam-ready depth across all relevant aspects.';
  return `For a custom ${markCount}-mark answer, scale depth and coverage proportionally. ${band} Give each mark distinct exam value; prioritize what an examiner expects and do not pad by repeating information, forcing examples, or adding a boilerplate conclusion.`;
}

export function tutorFormattingGuidance(marks: TutorMarkValue): string {
  const markCount = Math.max(1, Math.floor(Number(marks) || 1));
  if (markCount <= 3) {
    return [
      'Formatting rules: Keep short answers concise, clear, and easy for college students to scan—do not add unnecessary headings or conclusions.',
      'Start directly with the answer on its own line, followed by 1–2 short Markdown bullet points (`- `) ending in a full stop (`.`) only when extra clarity helps.',
      'Never use semicolons (`;`) to join separate actions or facts inside one bullet point—use separate bullet points or nested sub-bullets (`  - `).',
      'Bold key technical terms (`**term**`), never entire paragraphs. Include **Example:** on its own line ONLY if requested or truly clarifying.',
      'For code, use fenced code blocks (` ```lang `). Preserve chemical formulas (e.g. SO₂, NOₓ, CO, CO₂, O₃, H₂SO₄), units, and original PDF page citations unchanged; use properly escaped LaTeX (`$...$` or `$$...$$`, doubling backslashes in JSON like `\\\\frac`, `\\\\sqrt`) for mathematical equations.',
    ].join(' ');
  }

  return [
    'Formatting & readability rules:',
    '1. Dynamic headings & subheadings: Choose clear Markdown headings (`##` / `###` or `**Heading**`) matching what the question asks. Do NOT force a fixed "Definition -> Purpose -> Explanation -> Example -> Advantages -> Conclusion" outline, and NEVER add a Conclusion heading unless asked or genuinely warranted.',
    '2. Clean Markdown layout: NEVER combine multiple numbered sections into one paragraph (never write "1. Definition: ... 2. Purpose: ..."). Put every heading on its own line followed by a blank line (`\\n\\n` inside JSON strings), keep paragraphs concise (2–4 sentences), and maintain an exam-ready college level.',
    '3. Strict bullet & nested sub-bullet rules (NO semicolons): Use Markdown bullet points (`- `) for distinct facts, methods, advantages, disadvantages, or recommendations, and end every complete explanatory bullet point with a full stop (`.`). NEVER separate multiple actions or ideas inside one bullet point using semicolons (`;`). When one main point contains multiple actions or details, format it as a bold label followed by indented nested sub-bullets (`- **Method:**\\n  - First action.\\n  - Second action.`) or clean separate sentences.',
    '4. Sequences, tables, code, formulas & emphasis: Use numbered lists (`1. `, `2. `) for sequential procedures and derivations; use a Markdown comparison table (`| Aspect | ... | ... |`) for compare/differentiate questions; use fenced code blocks (` ```lang `) for code. Bold only important technical terms (`**term**`), never entire paragraphs. Introduce any clarifying example on its own separate block starting with **Example:**. Preserve chemical formulas (SO₂, NOₓ, CO, CO₂, H₂SO₄), units, mathematical LaTeX (`$...$` / `$$...$$` double-escaped in JSON as `\\\\frac`, `\\\\sqrt`), and keep original PDF page citations unchanged such as `(p45)`.',
  ].join('\n');
}

function formatVisualCatalog(visuals: TutorPdfVisualRecord[], compact = false): string {
  if (!visuals.length) return '';
  return visuals
    .map((visual) => {
      const lines = compact
        ? [
            `[Diagram id=${visual.id} | PDF Page ${visual.page_number} | Type: ${visual.visual_type} | Title: ${visual.title}]`,
            visual.caption ? `Caption: ${visual.caption.slice(0, 140)}` : '',
          ].filter(Boolean)
        : [
            `[Diagram id=${visual.id} | PDF Page ${visual.page_number} | Type: ${visual.visual_type} | Title: ${visual.title}]`,
            visual.caption ? `Caption: ${visual.caption}` : '',
            visual.description ? `Visual Structure: ${visual.description}` : '',
            visual.ocr_text ? `Labels/Text inside diagram: ${visual.ocr_text}` : '',
          ].filter(Boolean);
      return lines.join('\n');
    })
    .join('\n\n');
}

export function tutorDifficultyGuidance(expertise: 'beginner' | 'intermediate' | 'expert'): string {
  if (expertise === 'beginner') {
    return 'Difficulty level: Beginner. Explain in clear, simple everyday language tailored for a first-time learner. Minimize technical jargon, define every necessary technical term in plain words immediately, use intuitive step-by-step explanations, and include a relatable real-world analogy or simple example while remaining accurate and grounded in any supplied PDF.';
  }
  if (expertise === 'expert') {
    return 'Difficulty level: Expert. Deliver a rigorous, advanced technical exposition tailored for graduate or specialist-level mastery. Emphasize formal domain terminology, underlying engineering/mathematical/systemic mechanisms, design trade-offs, edge cases, failure modes, and deep analytical connections, while remaining strictly grounded in any supplied PDF when attached.';
  }
  return 'Difficulty level: Intermediate. Deliver a balanced, standard university/exam-grade academic explanation. Use accurate domain terminology, explain core principles, mechanisms, and component relationships clearly, and organize step-by-step reasoning for strong conceptual and exam clarity.';
}

export function buildTutorPromptComponents(input: {
  question: string;
  marks?: TutorMarkValue | null;
  expertise: 'beginner' | 'intermediate' | 'expert';
  hasPdf: boolean;
  pageNumbers: number[];
  printedPageMap?: Record<number, string>;
  visuals?: TutorPdfVisualRecord[];
  diagramRequestMode?: DiagramRequestMode;
  isDrawOrDiagramRequest?: boolean;
}) {
  const matchedVisuals = input.visuals || [];
  const diagramMode: DiagramRequestMode =
    input.diagramRequestMode ??
    (input.isDrawOrDiagramRequest === false
      ? 'none'
      : input.isDrawOrDiagramRequest === true
        ? classifyDiagramRequest(input.question) === 'draw_only'
          ? 'draw_only'
          : 'explain_and_draw'
        : classifyDiagramRequest(input.question));
  const hasMarks =
    input.marks !== null &&
    input.marks !== undefined &&
    Number.isFinite(Number(input.marks)) &&
    Number(input.marks) >= 1;
  const markCount = hasMarks ? Math.max(1, Math.floor(Number(input.marks))) : 5;
  const archetype = detectTutorQuestionArchetype(input.question);

  const sourceInstructions = input.hasPdf
    ? 'You are an exam-focused, document-grounded academic tutor. Ground document claims primarily in the supplied PDF excerpts, preserve the source terminology, and do not invent facts or citations. Associate every factual point with the exact Chunk ID and PDF page number from its `[PDF page X]` header—never cite printed footer page numbers if they differ from `[PDF page X]`, and never cite a page unless that exact chunk text states that fact. Only set insufficient_evidence true and say so clearly when the supplied excerpts contain no relevant information for the core topic; if the PDF covers the core topic even concisely relative to the requested question, set insufficient_evidence false and build the answer directly from the supplied PDF excerpts with source_pages citations. Any reliable information from general knowledge must go only in general_knowledge_answer so it can be clearly labelled as outside the PDF; never silently substitute it for missing source information.'
    : 'You are an exam-focused academic study tutor answering from reliable subject knowledge. No PDF is attached to this conversation: do not refer to uploaded files, PDF retrieval, citations, or insufficient PDF evidence. Acknowledge uncertainty rather than inventing facts.';

  const metadataHeader = [
    tutorDifficultyGuidance(input.expertise),
    hasMarks
      ? `Requested answer length: ${markCount} marks. ${tutorMarkGuidance(markCount)}`
      : 'Answer depth: Provide a clear, complete, unrestricted conceptual explanation tailored strictly to the requested difficulty level without mentioning marks or exam-mark caps.',
    archetypeStructureGuidance(archetype, markCount),
    tutorFormattingGuidance(markCount),
  ].join('\n\n');

  const visualGuidance =
    diagramMode === 'draw_only'
      ? [
          `Manual Diagram-Only Guidance: The student requested ONLY a diagram/flowchart/block diagram. Include this exact note verbatim at the top: "${DIAGRAM_ONLY_DISCLAIMER}"`,
          'Do NOT draw or generate any visual diagram, ASCII/Unicode box art (`+---+`, `|`, `--->`), or JSON diagram tokens.',
          'Provide: (1) an accurate list of the exact components/entities, labels, and directional relationships/connections for this specific topic' +
            (input.hasPdf ? ' (grounded strictly in the supplied PDF excerpts)' : '') +
            ', followed by (2) `### How to Draw the Diagram` containing clear, topic-specific numbered instructions explaining: which shapes/blocks to draw, how to arrange them on the page, exact text labels inside each box, exact directional arrows and connection labels, which independent circuits/paths/branches stay separate, and any key annotations or neatness tips.',
        ].join(' ')
      : diagramMode === 'explain_and_draw'
        ? [
            `Manual Diagram Guidance: The student asked for an explanation with a diagram/flowchart/block diagram. Include this exact note verbatim near the top of the answer (right after the title heading if present): "${DIAGRAM_REQUEST_DISCLAIMER}"`,
            'Do NOT shorten or skip the written academic explanation — provide the FULL accurate written answer (introduction, main components and functions, working principle, ordered process sequence, important transformations, and key summary as warranted)' +
              (input.hasPdf ? ' grounded in the supplied PDF excerpts with page citations.' : '.'),
            'Then include a dedicated `### How to Draw the Diagram` section with practical, numbered step-by-step manual drawing instructions specifically tailored to this topic: (1) main components/blocks/nodes to draw, (2) spatial arrangement/layout on the page, (3) exact labels to write, (4) which components to connect and exact arrow directions, (5) which independent circuits, loops, or branches must remain separate, (6) essential annotations/decision branch labels, and (7) how to finish cleanly for an exam.',
            'CRITICAL: NEVER draw ASCII/Unicode box diagrams (`+---+`, `|`, `--->`, ```text diagrams), NEVER emit diagram image placeholders, and do NOT emit empty headings like `**Diagram:**` or `Illustrative Diagram`.',
          ].join(' ')
        : '';

  const answerContract = input.hasPdf
    ? 'Return JSON only with answer (string), insufficient_evidence (boolean), general_knowledge_answer (string), source_pages (integer array containing only supplied page numbers), claims (array of {"statement": string, "chunk_ids": string[], "source_pages": integer[]} linking each factual statement to the exact supporting Chunk IDs and PDF pages), and selected_visual_ids (always return []).'
    : 'Return JSON only with answer (string), insufficient_evidence set to false, general_knowledge_answer as an empty string, and source_pages as an empty integer array.';

  return {
    systemInstructions: sourceInstructions,
    metadataHeader,
    visualGuidance,
    pageCitationRule: input.hasPdf ? `Cite only supplied page numbers: ${input.pageNumbers.join(', ') || 'none'}.` : '',
    answerContract,
    printedPageMap: input.printedPageMap,
    visualCatalog: '',
    compactVisualCatalog: '',
  };
}

export function buildTutorAnswerPrompt(input: {
  question: string;
  marks?: TutorMarkValue | null;
  expertise: 'beginner' | 'intermediate' | 'expert';
  hasPdf: boolean;
  context: string;
  excerpts: string;
  pageNumbers: number[];
  visuals?: TutorPdfVisualRecord[];
  diagramRequestMode?: DiagramRequestMode;
  isDrawOrDiagramRequest?: boolean;
}): string {
  const parts = buildTutorPromptComponents(input);
  return [
    parts.systemInstructions,
    parts.metadataHeader,
    parts.visualGuidance,
    parts.pageCitationRule,
    input.context ? 'Conversation history for follow-up context:\n' + input.context : '',
    parts.answerContract,
    'Current student question: ' + input.question,
    input.hasPdf && input.excerpts ? 'Relevant PDF excerpts:\n' + input.excerpts : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function buildDirectMcqPromptComponents(input: {
  question: string;
  topic: string;
  count: number;
  answerStyle: DirectMcqAnswerStyle;
  expertise: 'beginner' | 'intermediate' | 'expert';
  examOriented?: boolean;
  previousMcqStems?: string[];
  validationFeedback?: string[];
  hasPdf: boolean;
  pageNumbers: number[];
  printedPageMap?: Record<number, string>;
  visuals?: TutorPdfVisualRecord[];
}) {
  const matchedVisuals = input.visuals || [];
  const combinedSubject = `${input.topic} ${input.question}`;
  const isSyllogismOrLogic = isSyllogismOrLogicTopic(combinedSubject);
  const isNumerical = isNumericalAptitudeTopic(combinedSubject);

  const examTone = input.examOriented
    ? 'Focus on high-yield, exam-oriented conceptual and application questions that university examiners frequently test.'
    : 'Ensure every question tests conceptual clarity accurately, with 4 plausible, unambiguous, meaningful options.';
  const difficultyGuide =
    input.expertise === 'beginner'
      ? 'Difficulty: beginner (foundational definitions, key principles, and crystal-clear beginner-friendly step-by-step explanations).'
      : input.expertise === 'expert'
        ? 'Difficulty: advanced (multi-concept analytical reasoning, edge cases, comparisons, and multi-step derivations).'
        : 'Difficulty: intermediate (core concepts, mechanisms, comparisons, and multi-step application scenarios).';

  const systemInstructions = input.hasPdf
    ? 'You are an exam-focused, document-grounded academic tutor creating multiple-choice questions for self-study directly from the supplied PDF excerpts. Base every question, option, correct_index, and explanation strictly on the supplied PDF excerpts and cite exact `[PDF page X]` numbers from the headers—never invent textbook facts or page numbers. Only set insufficient_evidence true if the PDF excerpts lack relevant material for the requested topic.'
    : 'You are an exam-focused academic study tutor creating multiple-choice questions for self-study from reliable subject knowledge. No PDF is attached: leave source_pages as [] for every question.';

  const syllogismRules = isSyllogismOrLogic
    ? [
        'Formal Syllogism & Deductive Reasoning Rules (MANDATORY):',
        '1. Treat every stated premise as strictly TRUE, even when it contradicts real-world knowledge (e.g., "All apples are chairs").',
        '2. Evaluate conclusions ONLY from the supplied premises; never introduce outside assumptions or real-world facts.',
        '3. Avoid converse fallacies ("All A are B" NEVER implies "All B are A", only "Some B are A") and undistributed-middle fallacies.',
        '4. Distinguish strictly between: "Definitely true" (holds in ALL valid Venn models), "Definitely false" (contradicts the premises in ALL valid models), and "Cannot be determined" (true in some valid models and false in others).',
        '5. Verify mathematically that options[correct_index] matches the final logical conclusion derived in explanation.',
      ].join('\n')
    : '';

  const explanationQualityRules = [
    'Consistent Step-by-Step Explanation Quality Rules (APPLIES TO EVERY QUESTION regardless of count or wording):',
    '- NEVER write one-line, circular, or stub explanations. Every MCQ MUST include a clear, step-by-step educational explanation (2-4 crisp sentences or steps) calibrated to question complexity so the student understands WHY the answer is right.',
    isSyllogismOrLogic
      ? '- For syllogisms/logical reasoning: explicitly show how the premises link together (set inclusion/exclusion/Venn logic), derive why the conclusion is Definitely true / Definitely false / Cannot be determined (or which conclusions follow), and note why invalid interpretations fail.'
      : isNumerical
        ? '- For numerical/quantitative aptitude or formula problems: show formula -> substitution -> step-by-step calculation -> final result cleanly.'
        : '- Explain the underlying concept/mechanism step by step, why the chosen option satisfies the condition, and briefly why key distractors are incorrect when helpful.',
    '- Refer to concepts and derived values directly (not vague "Option C is right" claims), and double-check that options[correct_index] matches the conclusion of explanation.',
  ].join('\n');

  const structureRules = [
    `Generate exactly ${input.count} distinct, non-duplicate multiple-choice questions${input.topic ? ` on: ${input.topic}` : ''}. Do NOT return fewer than ${input.count} items.`,
    'Do NOT prefix "question" strings with "Question 1." or "1.", and do NOT prefix "options" strings with "A)" or "A.". The formatter handles sequential Question 1..N and A)-D) labels.',
    'Keep each question focused cleanly with 4 unique, non-overlapping options (indices 0-3) and integer correct_index (0-3). Balance correct_index across 0, 1, 2, and 3 so answer patterns never repeat consecutively.',
    input.answerStyle === 'without_answers'
      ? 'Still populate correct_index and a complete step-by-step explanation in JSON for backend verification (the student view will hide answers cleanly).'
      : '',
  ]
    .filter(Boolean)
    .join('\n');

  const previousNote =
    input.previousMcqStems && input.previousMcqStems.length > 0
      ? `Avoid repeating or trivially rephrasing these previously asked questions:\n- ${input.previousMcqStems.join('\n- ')}`
      : '';

  const feedbackNote =
    input.validationFeedback && input.validationFeedback.length > 0
      ? `Fix these issues from the previous attempt:\n- ${input.validationFeedback.join('\n- ')}`
      : '';

  const metadataHeader = [
    structureRules,
    difficultyGuide,
    examTone,
    explanationQualityRules,
    syllogismRules,
    previousNote,
    feedbackNote,
  ]
    .filter(Boolean)
    .join('\n\n');

  const answerContract = input.hasPdf
    ? 'Return JSON only: {"questions":[{"question":string,"options":[string,string,string,string],"correct_index":integer,"explanation":string,"source_pages":[integer]}],"insufficient_evidence":boolean,"general_knowledge_answer":string,"source_pages":[integer],"selected_visual_ids":[]}'
    : 'Return JSON only: {"questions":[{"question":string,"options":[string,string,string,string],"correct_index":integer,"explanation":string,"source_pages":[]}],"insufficient_evidence":false,"general_knowledge_answer":"","source_pages":[]}';

  return {
    systemInstructions,
    metadataHeader,
    visualGuidance: '',
    pageCitationRule: input.hasPdf ? `Cite only supplied page numbers: ${input.pageNumbers.join(', ') || 'none'}.` : '',
    answerContract,
    printedPageMap: input.printedPageMap,
    visualCatalog: input.hasPdf ? formatVisualCatalog(matchedVisuals, true) : '',
    compactVisualCatalog: input.hasPdf ? formatVisualCatalog(matchedVisuals, true) : '',
  };
}

export function buildDirectMcqAnswerPrompt(input: {
  question: string;
  topic: string;
  count: number;
  answerStyle: DirectMcqAnswerStyle;
  expertise: 'beginner' | 'intermediate' | 'expert';
  examOriented?: boolean;
  previousMcqStems?: string[];
  validationFeedback?: string[];
  hasPdf: boolean;
  context: string;
  excerpts: string;
  pageNumbers: number[];
  printedPageMap?: Record<number, string>;
  visuals?: TutorPdfVisualRecord[];
}): string {
  const parts = buildDirectMcqPromptComponents(input);
  return [
    parts.systemInstructions,
    parts.metadataHeader,
    parts.pageCitationRule,
    input.context ? 'Conversation history:\n' + input.context : '',
    parts.answerContract,
    'Current student request: ' + input.question,
    input.hasPdf && input.excerpts ? 'Relevant PDF excerpts:\n' + input.excerpts : '',
    parts.visualCatalog ? 'Retrieved PDF Diagrams:\n' + parts.visualCatalog : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
