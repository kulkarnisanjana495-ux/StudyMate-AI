import { storedDiagramRequested } from '../../supabase/functions/_shared/aiTutorVisuals.ts';
export interface MarksAllocationItem {
  point: string;
  marks: number;
}

export interface PdfAnswerPayload {
  supported: boolean;
  answer: string;
  coverage_points: string[];
  marks_allocation: MarksAllocationItem[];
  diagram_requested: boolean;
  diagram_available: boolean;
  diagram_page: number;
  figure_number: string;
  diagram_box?: string;
  additional_diagrams?: Array<{page:number;box:string}>;
}

export class InvalidPdfAnswerError extends Error {
  constructor(public readonly reason: string) {
    super(`PDF answer failed validation: ${reason}`);
    this.name = 'InvalidPdfAnswerError';
  }
}

export type PdfQuestionType =
  | 'difference'
  | 'advantages_disadvantages'
  | 'architecture'
  | 'working_principle'
  | 'algorithm'
  | 'mathematical'
  | 'diagram'
  | 'enumeration'
  | 'short_note'
  | 'example'
  | 'definition'
  | 'describe'
  | 'explain'
  | 'discuss'
  | 'derivation'
  | 'general';

export function detectPdfQuestionType(question: string): PdfQuestionType {
  const text = question.toLocaleLowerCase();
  if (/\b(?:differentiate|distinguish|difference\s+(?:between|of)|differences?\b.*\b(?:between|vs\.?|versus)\b|compare|comparison|versus|vs\.?)\b/i.test(text)) return 'difference';
  if (/\b(?:advantages?\s+(?:and|&)\s+disadvantages?|pros\s+(?:and|&)\s+cons|merits?\s+(?:and|&)\s+demerits?|benefits?\s+(?:and|&)\s+limitations?)\b/i.test(text)) return 'advantages_disadvantages';
  if (/\b(?:architecture|components?\s+of|organization\s+of|structure\s+of)\b/i.test(text)) return 'architecture';
  if (/\b(?:working\s+principle|how\s+(?:does|do|will|can)\b|working\s+of|process\s+of|work(?:s|ing)\s+flow)\b/i.test(text)) return 'working_principle';
  if (/\b(?:algorithm|pseudocode|pseudo-code|step-?by-?step|ordered\s+steps|write\s+(?:a\s+)?procedure)\b/i.test(text)) return 'algorithm';
  if (/\b(?:derive|derivation|prove|prove\s+that|calculat(?:e|ion)|mathematical|equation|formula|solve|find\s+the\s+value|integration|differentiation)\b/i.test(text)) return 'mathematical';
  if (/\b(?:diagram|draw|illustrat(?:e|ion)|flowchart|block\s+diagram|schematic|figure|neat\s+sketch)\b/i.test(text)) return 'diagram';
  if (/\b(?:list|enumerate|name|mention|state\s+(?:the\s+)?(?:types|points|features|uses))\b/i.test(text)) return 'enumeration';
  if (/\b(?:short\s+note|write\s+a\s+note|brief\s+note)\b/i.test(text)) return 'short_note';
  if (/\b(?:example|examples|illustrate\s+with|with\s+example)\b/i.test(text)) return 'example';
  if (/^\s*(?:define|definition\s+of|what\s+is|give\s+the\s+meaning)\b/i.test(text)) return 'definition';
  if (/^\s*(?:describe|what\s+are)\b/i.test(text)) return 'describe';
  if (/^\s*(?:discuss)\b/i.test(text)) return 'discuss';
  if (/^\s*(?:explain|how\s+is|why\s+is)\b/i.test(text)) return 'explain';
  return 'general';
}

type IncompleteListItemFailure = {
  lineIndex: number;
  validationRule: string;
};

export interface PdfListItemValidationDiagnostic {
  validationRule: string;
  offendingLineNumber: number;
  hasIndentedContinuation: boolean;
  linePosition: 'final' | 'intermediate';
  lineClassification: string;
}

function findIncompleteListItemFailure(
  lines: string[],
  danglingEnding: RegExp,
  unfinishedListNounPhrase: RegExp,
): IncompleteListItemFailure | null {
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const trimmedLine = lines[lineIndex].trim();
    if (/^(?:[-*+]|\d+[.)])\s*$/.test(trimmedLine)) {
      return { lineIndex, validationRule: 'empty_list_marker' };
    }
    const item = trimmedLine.match(/^(?:[-*+]|\d+[.)])\s+(.+)$/);
    if (!item) continue;
    const content = item[1].trim().replace(/(?:\*\*|__|~~|`)+\s*$/, '');
    const endsWithSentencePunctuation = /[.!?]$/.test(content);
    const contentWithoutPunctuation = content.replace(/[.!?;:]+["')\]]*\s*$/, '').trimEnd();
    if (!content) return { lineIndex, validationRule: 'empty_list_item_content' };
    if (/(?:\.{3,}|…+)\s*$/.test(content)) return { lineIndex, validationRule: 'ellipsis_in_list_item' };
    if (!/\b[A-Z]$/.test(contentWithoutPunctuation) && danglingEnding.test(contentWithoutPunctuation)) return { lineIndex, validationRule: 'dangling_list_item_ending' };
    if (!endsWithSentencePunctuation && unfinishedListNounPhrase.test(contentWithoutPunctuation) && !hasIndentedContinuation(lines, lineIndex)) {
      return { lineIndex, validationRule: 'unfinished_list_item_noun_phrase' };
    }
  }
  return null;
}

function findFinalListItemFailure(lines: string[], danglingEnding: RegExp): IncompleteListItemFailure | null {
  const lineIndex = lines.length - 1;
  const lastLine = lines[lineIndex]?.trim() || '';
  const finalContent = lastLine
    .replace(/^(?:\d+[.)]\s+|[-*+]\s+)/, '')
    .replace(/(?:\*\*|__|~~|`)+\s*$/, '')
    .replace(/[.!?]+["')\]]*\s*$/, '')
    .trimEnd();
  const isListItem = /^(?:\d+[.)]\s+|[-*+]\s+)\S/.test(lastLine);
  if (isListItem && danglingEnding.test(finalContent) && !/\b[A-Z]$/.test(finalContent)) {
    return { lineIndex, validationRule: 'final_list_item_dangling_ending' };
  }
  return null;
}

function hasIndentedContinuation(lines: string[], lineIndex: number): boolean {
  for (let index = lineIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim()) continue;
    return /^(?: {2,}|\t)\S/.test(line);
  }
  return false;
}

function lineClassification(line: string): string {
  const trimmedLine = line.trim();
  if (/^[-*+]\s*$/.test(trimmedLine)) return 'empty_unordered_list_marker';
  if (/^\d+[.)]\s*$/.test(trimmedLine)) return 'empty_ordered_list_marker';
  const isUnordered = /^[-*+]\s+/.test(trimmedLine);
  const isOrdered = /^\d+[.)]\s+/.test(trimmedLine);
  if (!isUnordered && !isOrdered) return 'other';
  const style = isUnordered ? 'unordered' : 'ordered';
  const suffix = /:\s*$/.test(trimmedLine) ? '_item_ending_with_colon' : '_item';
  return `${style}_list${suffix}`;
}

export function diagnoseIncompletePdfListItem(answer: string): PdfListItemValidationDiagnostic | null {
  const text = answer.trim();
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  const danglingEnding = /\b(?:and|or|which|where|with|as|of|the|a|an|to|because|from|by|in|for|on|into|through|after|before|when|while|is|are|was|were|be|been|being|has|have|had|can|could|will|would|should|must|may|might|contains?|includes?|uses?|supports?|describes?|represents?|defines?|depends?|requires?|provides?|consists?|relies?|stores?|organizes?|connects?|allows?|enables?)\s*$/i;
  const unfinishedListNounPhrase = /^(?:(?:each|every)\s+[\p{L}\p{N}-]+|(?:the|a|an|this|these|those|their|its)\s+(?:[\p{L}\p{N}-]+\s+){0,2}[\p{L}\p{N}-]+)$/iu;
  const failure = findIncompleteListItemFailure(lines, danglingEnding, unfinishedListNounPhrase)
    || findFinalListItemFailure(lines, danglingEnding);
  if (!failure) return null;

  const line = lines[failure.lineIndex];
  return {
    validationRule: failure.validationRule,
    offendingLineNumber: failure.lineIndex + 1,
    hasIndentedContinuation: hasIndentedContinuation(lines, failure.lineIndex),
    linePosition: failure.lineIndex === lines.length - 1 ? 'final' : 'intermediate',
    lineClassification: lineClassification(line),
  };
}

export function hasIncompletePdfAnswerMarkdown(answer: string): string | null {
  const text = answer.trim();
  if (!text) return 'empty_answer';
  // Ignore Markdown-looking characters inside complete fenced code blocks.
  const prose: string[] = [];
  let fence: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const marker = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) { fence = null; prose.push('CODE_BLOCK_COMPLETE.'); }
      continue;
    }
    if (marker) { fence = marker[1]; continue; }
    prose.push(line);
  }
  if (fence) return 'unclosed_code_markers';
  const outside = prose.join('\n').trim();
  if (/^(?:[-*+]|\d+[.)])\s+\*\*$/m.test(outside)) return 'incomplete_list_item';
  if ((outside.match(/\*\*/g) || []).length % 2 !== 0) return 'unclosed_bold_markers';
  if ((outside.match(/`/g) || []).length % 2 !== 0) return 'unclosed_code_markers';
  const lastLine = outside.split(/\r?\n/).at(-1)?.trim() || '';
  if (/^(?:[-*+]|\d+[.)]|#{1,6}|\||\|[-|:\s]+\|)\s*$/.test(lastLine)) return 'incomplete_list_or_heading';
  if (/^#{1,6}\s+\S.{0,80}$/.test(lastLine)) return 'unfinished_final_heading';
  if (diagnoseIncompletePdfListItem(outside)) return 'incomplete_list_item';
  if (/\.{3}$|…$/.test(lastLine)) return 'truncated_ending';
  const lines = outside.split(/\r?\n/);
  const tableLines = lines.filter(line => /^\s*\|/.test(line));
  const cells = (line: string) => line.trim().slice(1, -1).split(/(?<!\\)\|/);
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*\|/.test(lines[i])) continue;
    const rows: string[] = [];
    while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
    i--;
    if (rows.some(row => !/\|\s*$/.test(row))) return 'malformed_table_row';
    const columns = cells(rows[0]).length;
    if (rows.length < 3 || columns < 2 || !cells(rows[1]).every(cell => /^\s*:?-{3,}:?\s*$/.test(cell))) return 'incomplete_table';
    if (rows.some(row => cells(row).length !== columns)) return 'malformed_comparison_table';
  }
  const finalContent = lastLine.replace(/^(?:\d+[.)]\s+|[-*+]\s+)/, '').replace(/(?:\*\*|__|~~|`)+\s*$/, '').trimEnd();
  const danglingEnding = /\b(?:and|or|which|where|with|as|of|the|a|an|to|because|from|by|in|for|on|into|through|after|before|when|while|is|are|was|were|be|been|being|has|have|had|can|could|will|would|should|must|may|might)\s*$/i;
  const isListItem = /^(?:\d+[.)]\s+|[-*+]\s+)\S/.test(lastLine);
  const ending = finalContent.replace(/[.!?]+$/, '');
  if (!/\b[A-Z]$/.test(ending) && !/\b(?:used for|it can)[.!?]$/i.test(finalContent) && danglingEnding.test(ending)) return isListItem ? 'incomplete_list_item' : 'truncated_ending';
  const endsWithBalancedMarkdown = /(?:\*\*|__|~~|`)$/.test(text);
  const endsWithCompleteTableRow = tableLines.length > 0 && tableLines[tableLines.length - 1] === lastLine;
  const endsWithTerminalPunctuation = /[.!?"')\]}|]$/.test(outside) || endsWithBalancedMarkdown || endsWithCompleteTableRow;
  if (!endsWithTerminalPunctuation && (/\b(?:supports?|contains?|includes?|uses?|describes?|represents?|provides?|requires?|such as|following)$/i.test(ending) || /[:,;]$/.test(ending) || (!isListItem && ending.split(/\s+/).length<4))) return 'truncated_ending';
  return null;
}

export type TruncatedEndingReason = 'trailing_ellipsis' | 'dangling_final_line';

/** Development-only, content-free sub-classification of `incomplete_markdown_truncated_ending`.
 *
 * Returns `null` unless `hasIncompletePdfAnswerMarkdown` rejects the answer with
 * `incomplete_markdown_truncated_ending`. It never returns answer text, line content,
 * tokens, questions, or PDF content - only the safe sub-reason category.
 */
export function diagnoseTruncatedEndingReason(answer: string | undefined): TruncatedEndingReason | null {
  if (!answer?.trim()) return null;
  if (hasIncompletePdfAnswerMarkdown(answer) !== 'truncated_ending') return null;
  const text = answer.trim();
  if (/(?:\.{3,}|…+)\s*$/.test(text)) return 'trailing_ellipsis';
  return 'dangling_final_line';
}

function normalizeAnswerText(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[`*_~#>|]/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function modelConceptKey(label: string): string {
  const words = normalizeAnswerText(label.replace(/\bdata\b/gi, '').replace(/\bmodels?\b/gi, ''));
  if (/^(?:e r|er)$/.test(words) || (words.includes('entity') && words.includes('relationship'))) return 'entity relationship';
  if (words.includes('object')) return 'object model';
  return words;
}

export function extractPdfModelConcepts(question: string, evidence: string, marks: number): string[] {
  if (!/\bdata\s+models?\b/i.test(question)) return [];

  const headings: Array<{ label: string; key: string; index: number }> = [];
  const headingPattern = /\b((?:[A-Z][\p{L}\p{N}-]*)(?:\s+[A-Z][\p{L}\p{N}-]*){0,3}\s+(?:Data\s+)?Model)\s*[.:]/gu;
  for (const match of evidence.matchAll(headingPattern)) {
    const label = match[1].trim();
    const key = modelConceptKey(label);
    if (key) headings.push({ label, key, index: match.index ?? 0 });
  }

  const categoryDeclaration = /\bdata\s+models?\s+can\s+be\s+classified\s+into\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:different\s+)?categories?\b/i.exec(evidence);
  const categoryCountNames: Record<string, number> = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  };
  const declaredCategoryCount = categoryDeclaration
    ? Number(categoryDeclaration[1]) || categoryCountNames[categoryDeclaration[1].toLowerCase()]
    : undefined;
  const afterDeclaration = categoryDeclaration
    ? headings.filter((heading) => heading.index > categoryDeclaration.index)
    : headings;
  const mainCategories = afterDeclaration.slice(0, declaredCategoryCount || Math.min(4, afterDeclaration.length));
  const concepts = new Map(mainCategories.map(({ label, key }) => [key, label]));

  if (marks >= 10) for (const match of evidence.matchAll(/\b(network|hierarchical)\s+data\s+model\b/gi)) {
    const label = `${match[1]} data model`;
    const key = modelConceptKey(label);
    if (key) concepts.set(key, label);
  }

  const selected = Array.from(concepts.values());
  const evidenceSupported = selected.filter((concept) =>
    modelConceptHasExplanation(evidence, concept),
  );
  const directlyAsked = evidenceSupported.filter((concept) =>
    modelConceptAppears(question, concept),
  );
  return directlyAsked.length ? directlyAsked : evidenceSupported;
}

type ModelConceptMatchRule =
  | 'entity_relationship_alias'
  | 'object_model_alias'
  | 'semi_structured_alias'
  | 'relational_alias'
  | 'network_alias'
  | 'hierarchical_alias'
  | 'normalized_key_tokens';

function modelConceptMatchRule(text: string, label: string): ModelConceptMatchRule | null {
  const key = modelConceptKey(label);
  if (key === 'entity relationship') return /\b(?:entity[\s\p{Pd}]*relationship|e[\s\p{Pd}]?r)(?:\s+(?:data\s+)?(?:model|approach|type))?\b/iu.test(text)
    ? 'entity_relationship_alias'
    : null;
  if (key === 'object model') return /\bobject[\s\p{Pd}]+(?:based|oriented)(?:\s+(?:data\s+)?(?:model|approach|type))?\b|\bobject\s+model\b/iu.test(text)
    ? 'object_model_alias'
    : null;
  if (key === 'semi structured') return /\bsemi[\s\p{Pd}]?structured(?:\s+(?:data\s+)?(?:model|approach|type))?\b/iu.test(text)
    ? 'semi_structured_alias'
    : null;
  if (key === 'relational') return /\b(?:relational|relation[\s\p{Pd}]+based|table[\s\p{Pd}]+based)(?:\s+(?:data\s+)?(?:model|approach|type))?\b/iu.test(text)
    ? 'relational_alias'
    : null;
  if (key === 'network') return /\b(?:network|graph)(?:[\s\p{Pd}]+based)?(?:\s+(?:data\s+)?(?:model|approach|type))?\b/iu.test(text)
    ? 'network_alias'
    : null;
  if (key === 'hierarchical') return /\b(?:hierarch(?:y|ical)|tree(?:[\s\p{Pd}]+based)?|parent[\s\p{Pd}]+child)(?:\s+(?:data\s+)?(?:model|approach|type))?\b/iu.test(text)
    ? 'hierarchical_alias'
    : null;
  const words = key.split(/\s+/).filter(Boolean);
  const normalizedText = new Set(normalizeAnswerText(text).split(/\s+/));
  return words.length > 0 && words.every((word) => normalizedText.has(word))
    ? 'normalized_key_tokens'
    : null;
}

function modelConceptAppears(text: string, label: string): boolean {
  return modelConceptMatchRule(text, label) !== null;
}

function modelConceptHasExplanation(answer: string, label: string): boolean {
  const lines = answer.split(/\r?\n/);
  const ignored = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'by', 'data', 'for', 'from', 'in', 'into',
    'is', 'it', 'its', 'model', 'models', 'of', 'on', 'or', 'the', 'to', 'was', 'were', 'with',
    'based', 'oriented', 'relational', ...modelConceptKey(label).split(/\s+/),
  ]);
  for (let index = 0; index < lines.length; index += 1) {
    const wordCount = (value: string) => new Set(normalizeAnswerText(value).split(/\s+/)
      .filter((word) => word.length >= 3 && !ignored.has(word))).size;
    for (const segment of lines[index].split(/[.!?;]\s+/)) {
      let candidate = segment.trim();
      if (!modelConceptAppears(candidate, label)) continue;
      if (wordCount(candidate) < 2 && index + 1 < lines.length &&
        !/^\s*(?:[-*+]|\d+[.)]|#{1,6})\s/.test(lines[index + 1])) {
        candidate += ` ${lines[index + 1]}`;
      }
      if (wordCount(candidate) >= 2) return true;
    }
  }
  return false;
}

/** Check explicit requests against corresponding statements, even at low marks. */
function validateRequestedDetails(answer:string, question:string, evidence:string) {
  const sourceWords = new Set(normalizeAnswerText(evidence.replace(/PDF page \d+/gi,'')).split(/\s+/));
  const terms = (text:string)=>new Set(normalizeAnswerText(text).split(/\s+/).filter(word=>
    word.length>2 && !/^(?:the|and|for|this|that|with|from|what|how|are|was|why|where|explain|give|describe|show|pdf|answer|question|source|page|marks|text|about|using|which|list|write|can|does|their|into|there|have|its)$/.test(word)));
  const anchors=[...terms(question)].filter(term=>sourceWords.has(term));
  if(anchors.length>=2 && ![...terms(answer)].some(term=>sourceWords.has(term))) throw new InvalidPdfAnswerError('missing_evidence_overlap');
  if (/\balgorithm\b/i.test(question) && !/\b(code|program|implement|implementation|pseudocode)\b/i.test(question)
      && /\x60{3}(?:python|java|cpp|c\b|javascript|js\b)/i.test(answer)
      && !/\b(?:main\s*\(|def \w+\(|function \w+\()/.test(evidence)) throw new InvalidPdfAnswerError('unrequested_program');
  const math = (text:string) => text.toLowerCase()
    .replace(/\\(?:mathcal|mathrm|text|left|right|big|bigl|bigr)/g,'')
    .replace(/[\s\x60$*{}\\]/g,'').replace(/\u00b2/g,'^2').replace(/\u00b3/g,'^3');
  for (const aspect of ['time','space']) {
    if (!new RegExp('\\b'+aspect+'\\b','i').test(question)) continue;
    const statements=evidence.split(/[\n.;]/).filter(s=>new RegExp('\\b'+aspect+'\\b','i').test(s));
    const formulas=statements.flatMap(s=>math(s).match(/o\([a-z0-9^+/-]+\)/g)||[]);
    if(formulas.length && !formulas.some(f=>math(answer).includes(f))) throw new InvalidPdfAnswerError('missing_'+aspect+'_formula');
  }
  if (/\b(?:write|give|provide|implement|show)\b.*\b(?:program|source code)\b/i.test(question)
      && /\b(?:main\s*\(|def \w+\(|function \w+\()/.test(evidence)
      && !/^\s*(?:\x60{3}|~{3})/m.test(answer)) throw new InvalidPdfAnswerError('missing_program');
  if (/\balgorithm\b/i.test(question) && /\n\s*3[.)]\s/.test(evidence)
      && !/(?:\s(?:[-*+]|2[.)])\s|\x60{3}|step\s+2|second(?:ly)?[, :])/i.test(answer)) throw new InvalidPdfAnswerError('missing_algorithm_steps');
}

function validateEvidenceModelCoverage(answer: string, question: string, evidence: string, marks: number): void {
  const concepts = extractPdfModelConcepts(question, evidence, marks);
  const conceptMatches = concepts.map((concept) => ({
    conceptId: modelConceptKey(concept).replace(/\s+/g, '_'),
    matchedBy: modelConceptMatchRule(answer, concept),
  }));
  const mentionedConcepts = concepts.filter((_, index) => conceptMatches[index].matchedBy !== null);
  if (!('Deno' in globalThis) && typeof process !== 'undefined' && process.env.NODE_ENV === 'development' && concepts.length > 0) {
    console.info('[pdf-learning] PDF concept coverage diagnostic', {
      coverageMode: marks <= 2 ? 'at_least_one' : 'all',
      concepts: conceptMatches.map(({ conceptId, matchedBy }) => ({
        conceptId,
        matched: matchedBy !== null,
        ...(matchedBy ? { matchedBy } : { reason: 'no_supported_alias_match' }),
      })),
    });
  }
  if ((marks <= 2 && concepts.length > 0 && mentionedConcepts.length === 0) ||
    (marks > 2 && mentionedConcepts.length < concepts.length)) {
    throw new InvalidPdfAnswerError('required_pdf_concept_missing');
  }
  if (marks <= 2 && mentionedConcepts.length > 0 &&
    !mentionedConcepts.some((concept) => modelConceptHasExplanation(answer, concept))) {
    throw new InvalidPdfAnswerError('required_pdf_concept_explanation_missing');
  }
  if (marks <= 2 && concepts.length > 0 && !hasDataModelDefinition(answer)) {
    throw new InvalidPdfAnswerError('required_pdf_definition_missing');
  }
  if (marks >= 5 && concepts.some((concept) => !modelConceptHasExplanation(answer, concept))) {
    throw new InvalidPdfAnswerError('required_pdf_concept_explanation_missing');
  }
}

function hasDataModelDefinition(answer: string): boolean {
  return /\bdata\s+models?\b[\s\S]{0,100}\b(?:describ\w*|represent\w*|organiz\w*|structur\w*|defin\w*|specif\w*)\b[\s\S]{0,80}\bdata\b/i.test(answer) ||
    /\b(?:describ\w*|represent\w*|organiz\w*|structur\w*|defin\w*|specif\w*)\b[\s\S]{0,80}\bdata\s+models?\b/i.test(answer);
}

function coveragePointTokens(value: string): string[] {
  const stopWords = new Set(['a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'into', 'is', 'of', 'on', 'or', 'the', 'to', 'with']);
  return normalizeAnswerText(value).split(' ').filter((token) => !stopWords.has(token)).map((token) => {
    if (token.length > 5 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
    if (token.length > 5 && token.endsWith('ing')) {
      const stem = token.slice(0, -3);
      return stem.length > 2 && stem.at(-1) === stem.at(-2) ? stem.slice(0, -1) : stem;
    }
    if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2);
    if (token.length > 3 && token.endsWith('s')) return token.slice(0, -1);
    return token;
  });
}

function validateCoveragePoints(value: unknown, answer: string, supported: boolean): void {
  if (!supported || !Array.isArray(value)) return;
  const answerTokens = new Set(coveragePointTokens(answer));
  const seen = new Set<string>();
  for (const rawPoint of value) {
    if (typeof rawPoint !== 'string' || !rawPoint.trim() || rawPoint.trim().length > 100) continue;
    const tokens = Array.from(new Set(coveragePointTokens(rawPoint)));
    const pointKey = tokens.join(' ');
    if (!pointKey || seen.has(pointKey)) continue;
    seen.add(pointKey);
    const matches = tokens.filter((token) => answerTokens.has(token)).length;
    const requiredMatches = Math.max(1, Math.ceil(tokens.length * 0.5));
    if (matches < requiredMatches) throw new InvalidPdfAnswerError('coverage_point_missing_from_answer');
  }
}

function deriveAnswerComponents(answer: string): string[] {
  const lines = answer.replace(/(?:\x60{3}|~~~)[\s\S]*?(?:\x60{3}|~~~)/g,'').split(/\r?\n/);
  const unique = (values: string[]) => Array.from(new Map(values
    .map((value) => value.trim().replace(/[*_`~]/g, '').replace(/:$/, ''))
    .filter((value) => normalizeAnswerText(value))
    .map((value) => [normalizeAnswerText(value), value])).values());
  const headings = lines.flatMap((line,i) => {
    const match = line.trim().match(/^(?:#{1,6}\s+(.+)|(?:[-*+]\s+)?\*\*([^*]+)\*\*.*|([\p{L}][\p{L} \-]{1,45}):\s+.+)$/u);
    if(!match || (match[1] && /^#/.test(lines.slice(i+1).find(l=>l.trim()) || '#'))) return [];
    return [match[1] || match[2] || match[3]];
  });
  if (unique(headings).length>1) return unique(headings);

  const listItems = lines.flatMap((line) => {
    const match = line.trim().match(/^(?:[-*+]|\d+[.)])\s+(.+)$/);
    if (!match) return [];
    const item = match[1].trim();
    const label = item.split(/\s+(?:[-–—:]|because)\s+|[.!?]/, 1)[0].trim();
    return [label];
  });
  if (listItems.length) return unique(listItems);

  const tableRows = lines.filter((line) => /^\s*\|.*\|\s*$/.test(line) && !/^\s*\|?\s*:?-{3,}/.test(line))
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
  if (tableRows.length > 1) return unique(tableRows.slice(1).map((row) => row[0] || ''));
  const parts=lines.filter(line=>!/^#/.test(line.trim())).flatMap(line=>line.split(/(?<=[.!?])\s+(?=[A-Z])|;\s+|\s+(?=\d+[.)]\s+[A-Z])/)).map(s=>s.replace(/^\d+[.)]\s+/,'').trim()).filter(s=>s.length>4);
  const labels=unique(parts.map(s=>s.split(/:\s+/,1)[0].replace(/[.!?]$/,''))).slice(0,12);
  if(labels.length>1) return labels;
  return unique(headings).length ? unique(headings) : labels.length ? labels : ['Answer'];
}

function validateLegacyMarksAllocation(value: unknown, answer: string, marks: number, supported: boolean): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new InvalidPdfAnswerError('invalid_marks_allocation');
  const normalizedAnswer = normalizeAnswerText(answer);
  const seen = new Set<string>();
  let total = 0;
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new InvalidPdfAnswerError('invalid_marks_allocation_item');
    const row = item as Record<string, unknown>;
    if (Object.keys(row).length !== 2 || typeof row.point !== 'string' || !row.point.trim() || !Number.isSafeInteger(row.marks) || Number(row.marks) < 1) {
      throw new InvalidPdfAnswerError('invalid_marks_allocation_item');
    }
    const normalizedPoint = normalizeAnswerText(row.point);
    if (seen.has(normalizedPoint)) throw new InvalidPdfAnswerError('duplicate_marks_component');
    if (!normalizedAnswer.includes(normalizedPoint)) throw new InvalidPdfAnswerError('marks_component_missing_from_answer');
    seen.add(normalizedPoint);
    total += Number(row.marks);
  }
  if (!supported && value.length) throw new InvalidPdfAnswerError('unsupported_answer_must_not_allocate_marks');
  if (supported && value.length && total !== marks) throw new InvalidPdfAnswerError('marks_allocation_total_mismatch');
}

function deriveMarksAllocation(answer: string, coveragePoints: string[], marks: number, question='', evidence=''): MarksAllocationItem[] {
  if (!coveragePoints.length) return [];
  const normalizedAnswer = normalizeAnswerText(answer);
  const pointPositions = coveragePoints.map((point) => point === 'Answer' ? 0 : normalizedAnswer.indexOf(normalizeAnswerText(point)));
  if (pointPositions.some((position) => position < 0)) throw new InvalidPdfAnswerError('answer_component_missing_from_answer');

  const groupCount = Math.min(coveragePoints.length, marks);
  const groups = Array.from({ length: groupCount }, (_, index) => {
    const start = Math.floor(index * coveragePoints.length / groupCount);
    const end = Math.floor((index + 1) * coveragePoints.length / groupCount);
    return coveragePoints.slice(start, end);
  });
  const weights = groups.map((group, index) => {
    const startIndex = Math.floor(index * coveragePoints.length / groupCount);
    const endIndex = Math.floor((index + 1) * coveragePoints.length / groupCount);
    const start = pointPositions[startIndex];
    const nextPointIndex = Math.floor((index + 1) * coveragePoints.length / groupCount);
    const end = nextPointIndex < pointPositions.length ? pointPositions[nextPointIndex] : normalizedAnswer.length;
    const size=Math.max(1, normalizedAnswer.slice(start,end).split(/\s+/).filter(Boolean).length);
    const words=normalizeAnswerText(group.join(' ')).split(' ').filter(w=>w.length>3);
    const requested=words.some(w=>normalizeAnswerText(question).split(' ').includes(w));
    const grounded=words.some(w=>normalizeAnswerText(evidence).includes(w));
    return Math.sqrt(size)*(requested?1.4:1)*(grounded?1.15:1);
  });
  const remaining = marks - groups.length;
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const exactShares = weights.map((weight) => remaining * weight / totalWeight);
  const additions = exactShares.map(Math.floor);
  let marksLeft = remaining - additions.reduce((sum, allocation) => sum + allocation, 0);
  const remainderOrder = exactShares
    .map((share, index) => ({ index, fraction: share - additions[index] }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index);
  for (let index = 0; index < marksLeft; index += 1) additions[remainderOrder[index].index] += 1;

  return groups.map((group, index) => ({
    point: group.join(' / '),
    marks: additions[index] + 1,
  }));
}

function decodeProviderJson(text: string): unknown | undefined {
  const candidates = [text.trim().replace(/^\uFEFF/, '')];
  for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    if (match[1]) candidates.push(match[1].trim());
  }

  for (const candidate of candidates) {
    try { return JSON.parse(candidate); } catch { /* Try extracting one complete object. */ }
    for (let start = candidate.indexOf('{'); start >= 0; start = candidate.indexOf('{', start + 1)) {
      let depth = 0;
      let inString = false;
      let escaped = false;
      for (let index = start; index < candidate.length; index += 1) {
        const character = candidate[index];
        if (inString) {
          if (escaped) escaped = false;
          else if (character === '\\') escaped = true;
          else if (character === '"') inString = false;
          continue;
        }
        if (character === '"') inString = true;
        else if (character === '{') depth += 1;
        else if (character === '}') {
          depth -= 1;
          if (depth === 0) {
            const surroundingText = candidate.slice(0, start) + candidate.slice(index + 1);
            if (/[{}]/.test(surroundingText)) break;
            try { return JSON.parse(candidate.slice(start, index + 1)); } catch { break; }
          }
        }
      }
    }
  }
  return undefined;
}

export function diagnoseIncompletePdfAnswerMarkdown(text: string | undefined): PdfListItemValidationDiagnostic | null {
  if (!text?.trim()) return null;
  const decoded = decodeProviderJson(text);
  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) return null;
  const answer = (decoded as Record<string, unknown>).answer;
  return typeof answer === 'string' ? diagnoseIncompletePdfListItem(answer) : null;
}

export function parsePdfAnswer(
  text: string | undefined,
  marks: number,
  diagramRequested: boolean,
  candidatePages: number[],
  figureNumbersByPage: Record<string, string[]> = {},
  allowMissingMarksDistribution = false,
  evidenceContext?: { question: string; evidence: string },
): PdfAnswerPayload {
  if (!text?.trim()) throw new InvalidPdfAnswerError('empty_response');
  const decoded = decodeProviderJson(text);
  if (decoded === undefined) throw new InvalidPdfAnswerError('malformed_json');
  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) throw new InvalidPdfAnswerError('wrong_root_type');
  const value = decoded as Record<string, unknown>;
  // A text-only adapter can correctly recognize a student diagram request even
  // though the separate PDF renderer owns it. Do not accept any visual claims.
  if(!diagramRequested && evidenceContext && isDiagramRelatedQuestion(evidenceContext.question)
    && value.diagram_requested===true && value.diagram_available===false && value.diagram_page===0
    && !value.figure_number && !value.diagram_box && !value.additional_diagrams)value.diagram_requested=false;
  // Some JSON adapters fill an absent figure with a placeholder even when
  // explicitly reporting no diagram. Never strip a real figure identifier.
  if(evidenceContext && !diagramRequested && value.diagram_requested===false &&
      value.diagram_available===false && value.diagram_page===0 &&
      typeof value.figure_number==='string' && /^(?:0|none|n\/a|null|not applicable)$/i.test(value.figure_number.trim())){
    value.figure_number='';
  }
  // A text-only response cannot authorize a diagram. Fill omitted neutral
  // metadata only when the provider makes no visual claims.
  if(evidenceContext && !diagramRequested && !value.diagram_requested && !value.diagram_available &&
      !value.diagram_page && !value.figure_number && !value.diagram_box && !value.additional_diagrams){
    for(const [field,fallback] of Object.entries({diagram_requested:false,diagram_available:false,diagram_page:0,figure_number:''})){
      if(!Object.hasOwn(value,field))value[field]=fallback;
    }
  }
  const allowedFields = new Set(['supported', 'answer', 'coverage_points', 'marks_allocation', 'diagram_requested', 'diagram_available', 'diagram_page', 'figure_number', 'diagram_box','additional_diagrams']);
  const requiredFields = ['supported', 'answer', 'diagram_requested', 'diagram_available', 'diagram_page', 'figure_number'];
  if (Object.keys(value).some((key) => !allowedFields.has(key)) || Object.keys(value).length > allowedFields.size) {
    throw new InvalidPdfAnswerError('unexpected_fields');
  }
  const missingFields = requiredFields.filter((field) => !Object.hasOwn(value, field));
  if (missingFields.length) throw new InvalidPdfAnswerError(`missing_required_fields:${missingFields.join(',')}`);
  if (typeof value.supported !== 'boolean' || typeof value.answer !== 'string' || !value.answer.trim()) throw new InvalidPdfAnswerError('invalid_answer_fields');
  // Repair escaped newlines only in unambiguously double-encoded Markdown.
  if(!value.answer.includes('\n') && /\\n(?:\\n|#{1,6} |[-*] |\d+\. |\|)/.test(value.answer) && !value.answer.includes('\x60\x60\x60'))
    return parsePdfAnswer(JSON.stringify({...value,answer:value.answer.replace(/\\r?\\n|\\n/g,'\n')}),marks,diagramRequested,candidatePages,figureNumbersByPage,allowMissingMarksDistribution,evidenceContext);
  // Only remove a trailing, recognisable allocation table on grounded calls.
  // Preserve narrative content, then validate completeness and rebuild marks.
  if(evidenceContext && typeof value.answer==='string'){
    const cleaned=value.answer.replace(/\n+\*\*Marks Distribution\*\*[ \t]*\n+(?:\|[^\n]*\|[ \t]*\n?){3,}\s*$/i,'').trim();
    if(cleaned!==value.answer && cleaned)return parsePdfAnswer(JSON.stringify({...value,answer:cleaned}),marks,diagramRequested,candidatePages,figureNumbersByPage,allowMissingMarksDistribution,evidenceContext);
  }
  if (/\*\*Marks Distribution\*\*/i.test(value.answer)) throw new InvalidPdfAnswerError('provider_marks_distribution_not_allowed');
  const markdownIssue = hasIncompletePdfAnswerMarkdown(value.answer);
  if (markdownIssue) throw new InvalidPdfAnswerError(`incomplete_markdown_${markdownIssue}`);
  if (value.supported && evidenceContext) {
    validateRequestedDetails(value.answer,evidenceContext.question,evidenceContext.evidence);
    validateEvidenceModelCoverage(value.answer, evidenceContext.question, evidenceContext.evidence, marks);
  }
  if(evidenceContext) {
    // Generation never relies on model-assigned marks. Validate the server allocation below.
    delete value.marks_allocation;
  }
  validateLegacyMarksAllocation(value.marks_allocation, value.answer, marks, value.supported);
  const legacyCoveragePoints = Array.isArray(value.marks_allocation)
    ? value.marks_allocation.flatMap((item) => typeof item === 'object' && item !== null && !Array.isArray(item) &&
      typeof (item as Record<string, unknown>).point === 'string' ? [(item as Record<string, unknown>).point as string] : [])
    : undefined;
  validateCoveragePoints(value.coverage_points ?? legacyCoveragePoints, value.answer, value.supported);
  const coveragePoints = value.supported ? deriveAnswerComponents(value.answer) : [];
  const includeDiagram=value.supported && value.diagram_available===true && diagramRequested;
  const basis=includeDiagram ? value.answer+'\nOriginal PDF diagram' : value.answer;
  if(includeDiagram) coveragePoints.push('Original PDF diagram');
  const allocation = value.supported && (!allowMissingMarksDistribution || evidenceContext)
    ? deriveMarksAllocation(basis,coveragePoints,marks,evidenceContext?.question,evidenceContext?.evidence)
    : [];
  if(allocation.length && (allocation.some(a=>!a.point.trim() || !Number.isSafeInteger(a.marks) || a.marks<1) || allocation.reduce((sum,a)=>sum+a.marks,0)!==marks))
    throw new InvalidPdfAnswerError('invalid_server_marks');
  if (typeof value.diagram_requested !== 'boolean' || typeof value.diagram_available !== 'boolean' || !Number.isSafeInteger(value.diagram_page) || Number(value.diagram_page) < 0) throw new InvalidPdfAnswerError('invalid_diagram_fields');
  if (typeof value.figure_number !== 'string') throw new InvalidPdfAnswerError('invalid_figure_number');
  if (value.diagram_requested !== diagramRequested) throw new InvalidPdfAnswerError('diagram_request_mismatch');
  let figureNumber = value.figure_number.trim();
  if (value.diagram_available) {
    if (!diagramRequested || !candidatePages.includes(Number(value.diagram_page))) throw new InvalidPdfAnswerError('unverified_diagram_page');
    const printedFigureNumbers = figureNumbersByPage[String(value.diagram_page)] || [];
    if (figureNumber && printedFigureNumbers.length > 0 && !printedFigureNumbers.some((item) => item.toLocaleLowerCase() === figureNumber.toLocaleLowerCase())) figureNumber = '';
  } else {
    if (Number(value.diagram_page) !== 0) throw new InvalidPdfAnswerError('unexpected_diagram_page');
    if (figureNumber) throw new InvalidPdfAnswerError('unexpected_figure_number');
  }
  const extras: Array<{page:number;box:string}> = [];
  if(value.additional_diagrams !== undefined) {
    if(!Array.isArray(value.additional_diagrams)) throw new InvalidPdfAnswerError('invalid_diagrams');
    for(const entry of value.additional_diagrams) {
      const box = validateDiagramBox(entry?.box);
      if(!value.diagram_available || !candidatePages.includes(entry?.page) || !box)
        throw new InvalidPdfAnswerError('unverified_diagram_page');
      if(entry.page!==value.diagram_page && !extras.some(d=>d.page===entry.page)) extras.push({page:entry.page,box});
    }
  }
  return {
    ...(extras.length ? {additional_diagrams:extras}:{}),
    supported: value.supported,
    answer: value.answer.trim(),
    coverage_points: coveragePoints,
    marks_allocation: allocation,
    diagram_requested: value.diagram_requested,
    diagram_available: value.diagram_available,
    diagram_page: Number(value.diagram_page),
    figure_number: figureNumber,
    diagram_box: value.diagram_available ? validateDiagramBox(value.diagram_box) : undefined,
  };
}

export function formatPdfAnswer(payload: PdfAnswerPayload, marks: number): string {
  if (payload.marks_allocation.length && payload.marks_allocation.reduce((sum, item) => sum + item.marks, 0) !== marks) {
    throw new InvalidPdfAnswerError('marks_allocation_total_mismatch');
  }
  const sections = [payload.answer.trim()];
  if (payload.diagram_requested) {
    if (!payload.diagram_available) sections.push('No relevant diagram could be verified in the inspected PDF pages.');
    else if (payload.figure_number) sections.push(`**Refer to Figure ${payload.figure_number} on page ${payload.diagram_page} of the uploaded PDF.**`);
    else sections.push(`**Refer to the diagram on page ${payload.diagram_page} of the uploaded PDF.**`);
  }
  const effectiveAllocation = payload.marks_allocation.length
    ? payload.marks_allocation
    : (payload.supported && marks >= 1
        ? (() => {
            const basePoints = (payload.coverage_points && payload.coverage_points.length ? payload.coverage_points : ['Key concepts and explanation']).slice(0, Math.min(6, marks));
            const count = basePoints.length;
            const base = Math.floor(marks / count);
            let rem = marks - base * count;
            return basePoints.map((pt) => {
              const extra = rem > 0 ? 1 : 0;
              if (rem > 0) rem -= 1;
              return { point: pt, marks: base + extra };
            });
          })()
        : []);
  if (effectiveAllocation.length) {
    sections.push([
      '**Marks Distribution**',
      '| Answer component | Marks |',
      '|---|---:|',
      ...effectiveAllocation.map((item) => `| ${item.point.replace(/\|/g, '\\|')} | ${item.marks} |`),
      `| **Total** | **${marks}** |`,
      '',
      '_Indicative answer-structure allocation, not an official university marking scheme._',
    ].join('\n'));
  }
  return sections.join('\n\n');
}

export function splitPdfAnswerForDisplay(answer: string): { answer: string; marksDistribution: string } {
  const marker = '**Marks Distribution**';
  const disclaimer = '_Indicative answer-structure allocation, not an official university marking scheme._';
  const start = answer.lastIndexOf(marker);
  if (start < 0) return { answer, marksDistribution: '' };
  const disclaimerEnd = answer.indexOf(disclaimer, start);
  if (disclaimerEnd < 0) return { answer, marksDistribution: '' };
  const end = disclaimerEnd + disclaimer.length;
  const trailing = answer.slice(end).trim();
  return {
    answer: [answer.slice(0, start).trim(), trailing].filter(Boolean).join('\n\n'),
    marksDistribution: answer.slice(start, end).trim(),
  };
}

export function extractFigureNumbers(text: string): string[] {
  const numbers = new Set<string>();
  const figurePattern = /\b(?:figure|fig\.?)(?:\s*(?:no\.?|#))?\s+([a-z]?\d+(?:\.\d+)*(?:\s*\([a-z0-9]+\))?[a-z]?)\b/gi;
  for (const match of text.matchAll(figurePattern)) numbers.add(match[1].replace(/\s+/g, '').trim());
  return Array.from(numbers);
}

export function isDiagramRelatedQuestion(question: string): boolean {
  if(/\b(?:without|no|omit|skip)\s+(?:a\s+|the\s+|any\s+)?(?:diagram|drawing|illustration|figure|graph|image)s?\b|\btext[- ]only\b/i.test(question))return false;
  return storedDiagramRequested(question) || /\b(diagrams?|draw|illustrat(?:e|ion)|flow\s?chart|schematic|charts?|figures?|fig\.?\s*\d+(?:[.-]\d+)*|visual|plot|sketch|show\s+(?:(?:the|its|this)\s+)?(?:structure|architecture|graph)|structure\s+of\s+(?:the\s+)?circuit|(?:with|using)\s+(?:a\s+|the\s+)?graph)\b/i.test(question);
}

/** Normalized image coordinates: left, top, right, bottom (0–1000). */
export function validateDiagramBox(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^\d{1,4},\d{1,4},\d{1,4},\d{1,4}$/.test(value)) return undefined;
  const [l,t,r,b] = value.split(',').map(Number);
  return l >= 0 && t >= 0 && r <= 1000 && b <= 1000 && r-l >= 20 && b-t >= 20 ? value : undefined;
}
