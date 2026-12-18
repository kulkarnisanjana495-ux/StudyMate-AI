import React from 'react';
import katex from 'katex';
import { Link } from 'react-router-dom';
import { normalizeTutorAnswerFormatting } from './answerFormatting';
import { repairMangledLatexControlChars } from '../../../supabase/functions/_shared/aiTutorLatex.ts';
import { upgradeAsciiDiagramsToStructuredMarkdown } from '../../../supabase/functions/_shared/aiTutorVisuals.ts';

function prepareLatexForKatex(raw: string): string {
  let expr = repairMangledLatexControlChars(raw).trim();

  // Models/Markdown escapers sometimes escape underscores in LaTeX subscripts (e.g. "\text{NO}\_x").
  // Convert "\_" before subscript tokens into actual LaTeX "_" so KaTeX renders subscripts instead of literal "_".
  expr = expr.replace(/(^|[^\\])\\_(\{[^{}]+\}|[A-Za-z0-9])/g, '$1_$2');
  expr = expr.replace(/(^|[^\\])\\\*/g, '$1*');

  // Lightweight fallback support if a model emits mhchem \ce{...} (e.g. \ce{SO2}, \ce{NO_x}, \ce{CO2}, \ce{H2SO4})
  expr = expr.replace(/\\ce\{([^{}]+)\}/g, (_, chem: string) =>
    chem
      .trim()
      .replace(/->/g, '\\rightarrow ')
      .replace(/([A-Za-z]+)(\d+)/g, (_, elem: string, digits: string) => `\\mathrm{${elem}}_{${digits}}`)
      .replace(/(^|\s|\+)([A-Za-z]+)(?=[_\s+\\-]|$)/g, '$1\\mathrm{$2}'),
  );

  return expr;
}

function renderKatexMarkup(raw: string, displayMode: boolean): string | null {
  try {
    const normalized = prepareLatexForKatex(raw);
    if (!normalized) return null;
    return katex.renderToString(normalized, {
      displayMode,
      throwOnError: false,
      strict: false,
      output: 'htmlAndMathml',
    });
  } catch {
    return null;
  }
}

function inlineMarkdown(text: string, keyPrefix: string, depth = 0): React.ReactNode[] {
  const repaired = depth === 0 ? repairMangledLatexControlChars(text) : text;
  const pattern =
    /(\[[^\]]+?\]\([^)]+?\)|`+[^`]+?`+|\$\$[^$\n]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(?<!\\)\$(?!\d+(?:[.,]\d+)?(?:\s|$))(?:\\.|[^$\\\n])+?(?<!\s)\$|\*\*[^*]+?\*\*|__[^_]+?__|(?<!\\)\*(?!\s)[^*\n]+?(?<!\s)\*|(?<![A-Za-z0-9\\])_(?!\s)[^_\n]+?(?<!\s)_(?![A-Za-z0-9]))/g;
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = pattern.exec(repaired))) {
    if (match.index > cursor) nodes.push(repaired.slice(cursor, match.index));
    const token = match[0];
    if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (linkMatch) {
        const [, label, href] = linkMatch;
        if (href.startsWith('/')) {
          nodes.push(
            <Link
              key={`${keyPrefix}-${key++}`}
              to={href}
              className="font-semibold text-indigo-600 underline hover:text-indigo-800 dark:text-indigo-400 dark:hover:text-indigo-300"
            >
              {label}
            </Link>,
          );
        } else {
          nodes.push(
            <a
              key={`${keyPrefix}-${key++}`}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-indigo-600 underline hover:text-indigo-800 dark:text-indigo-400 dark:hover:text-indigo-300"
            >
              {label}
            </a>,
          );
        }
      } else {
        nodes.push(token);
      }
    } else if (token.startsWith('`')) {
      nodes.push(
        <code
          key={`${keyPrefix}-${key++}`}
          className="rounded bg-slate-200/70 px-1 py-0.5 font-mono text-[0.9em] dark:bg-slate-800"
        >
          {token.replace(/^`+|`+$/g, '')}
        </code>,
      );
    } else if (
      (token.startsWith('$$') && token.endsWith('$$')) ||
      (token.startsWith('\\[') && token.endsWith('\\]')) ||
      (token.startsWith('\\(') && token.endsWith('\\)')) ||
      (token.startsWith('$') && token.endsWith('$'))
    ) {
      const isDisplay =
        (token.startsWith('$$') && token.endsWith('$$')) ||
        (token.startsWith('\\[') && token.endsWith('\\]'));
      const inner = token.startsWith('$$') || token.startsWith('\\[') || token.startsWith('\\(')
        ? token.slice(2, -2)
        : token.slice(1, -1);
      const html = renderKatexMarkup(inner, isDisplay);
      if (html) {
        nodes.push(
          <span
            key={`${keyPrefix}-${key++}`}
            className={isDisplay ? 'my-2 block overflow-x-auto text-center' : 'mx-0.5 inline-block align-middle'}
            dangerouslySetInnerHTML={{ __html: html }}
          />,
        );
      } else {
        nodes.push(
          <code
            key={`${keyPrefix}-${key++}`}
            className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.9em] dark:bg-slate-800"
          >
            {inner}
          </code>,
        );
      }
    } else if (token.startsWith('**') || token.startsWith('__')) {
      const innerText = token.slice(2, -2).trim();
      const childKey = `${keyPrefix}-${key++}`;
      nodes.push(
        <strong key={childKey}>
          {depth < 2 ? inlineMarkdown(innerText, childKey, depth + 1) : innerText}
        </strong>,
      );
    } else {
      const innerText = token.slice(1, -1);
      const childKey = `${keyPrefix}-${key++}`;
      nodes.push(
        <em key={childKey}>
          {depth < 2 ? inlineMarkdown(innerText, childKey, depth + 1) : innerText}
        </em>,
      );
    }
    cursor = match.index + token.length;
  }
  if (cursor < repaired.length) nodes.push(repaired.slice(cursor));
  return nodes;
}

const UNORDERED_PATTERN = /^([ \t]*)[-*+]\s+(.*)$/;
const ORDERED_PATTERN = /^([ \t]*)(\d+)[.)]\s+(.*)$/;
const MCQ_OPTION_LINE_PATTERN = /^\s*[A-Da-d]\)\s+\S/;
const HORIZONTAL_RULE_PATTERN = /^\s*(?:[-*_]\s*){3,}$/;
const STANDALONE_BOLD_HEADING_PATTERN = /^\s*\*\*([^*\n]{2,90}?)\*\*:?\s*$/;
const TABLE_SEPARATOR_PATTERN = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;

function getListMatch(line: string): { indent: number; ordered: boolean; number: number; text: string } | null {
  const unordered = line.match(UNORDERED_PATTERN);
  if (unordered) {
    return { indent: unordered[1].replace(/\t/g, '  ').length, ordered: false, number: 1, text: unordered[2] };
  }
  const ordered = line.match(ORDERED_PATTERN);
  if (ordered) {
    return {
      indent: ordered[1].replace(/\t/g, '  ').length,
      ordered: true,
      number: Number.parseInt(ordered[2], 10) || 1,
      text: ordered[3],
    };
  }
  return null;
}

function getStandaloneBoldHeading(line: string): string | null {
  const match = line.match(STANDALONE_BOLD_HEADING_PATTERN);
  if (!match) return null;
  const headingText = match[1].trim();
  if (/^(?:Example|Explanation|Options):?$|^\d+\.\s*Question:?$/i.test(headingText)) return null;
  if (headingText.endsWith('.') && !/^\d+\.\s+/.test(headingText)) return null;
  return headingText.replace(/:$/, '');
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  const header = lines[index];
  const separator = lines[index + 1];
  return header.includes('|') && TABLE_SEPARATOR_PATTERN.test(separator);
}

function nextNonBlankLineIndex(lines: string[], startIndex: number): number {
  let cursor = startIndex;
  while (cursor < lines.length && !lines[cursor].trim()) {
    cursor += 1;
  }
  return cursor;
}

function parseListBlock(
  lines: string[],
  startIndex: number,
  keyPrefix: string,
  depth = 0,
): { node: React.ReactNode; nextIndex: number } {
  const firstMatch = getListMatch(lines[startIndex]);
  if (!firstMatch) return { node: null, nextIndex: startIndex + 1 };

  const baseIndent = firstMatch.indent;
  const ordered = firstMatch.ordered;
  const startNumber = ordered && firstMatch.number > 1 ? firstMatch.number : 1;
  const items: React.ReactNode[] = [];
  let index = startIndex;

  while (index < lines.length) {
    if (!lines[index].trim()) {
      const lookahead = nextNonBlankLineIndex(lines, index);
      const lookMatch = lookahead < lines.length ? getListMatch(lines[lookahead]) : null;
      if (lookMatch && lookMatch.indent === baseIndent && lookMatch.ordered === ordered) {
        index = lookahead;
      } else {
        break;
      }
    }

    const match = getListMatch(lines[index]);
    if (!match) break;
    if (match.indent < baseIndent) break;
    if (match.indent === baseIndent && match.ordered !== ordered) break;

    const itemIndex = items.length;
    const itemText = match.text;
    index += 1;

    const nestedBlocks: React.ReactNode[] = [];
    while (index < lines.length) {
      const lookahead = !lines[index].trim() ? nextNonBlankLineIndex(lines, index) : index;
      const nextMatch = lookahead < lines.length ? getListMatch(lines[lookahead]) : null;
      if (nextMatch && nextMatch.indent > baseIndent) {
        const nested = parseListBlock(lines, lookahead, `${keyPrefix}-li-${itemIndex}-sub-${nestedBlocks.length}`, depth + 1);
        nestedBlocks.push(nested.node);
        index = nested.nextIndex;
        continue;
      }
      break;
    }

    items.push(
      <li key={`${keyPrefix}-li-${itemIndex}`} className="pl-1 leading-relaxed">
        <span>{inlineMarkdown(itemText, `${keyPrefix}-li-${itemIndex}`)}</span>
        {nestedBlocks}
      </li>,
    );
  }

  const listClassName = ordered
    ? `${depth === 0 ? 'mb-3.5 mt-1' : 'mt-1.5'} list-decimal space-y-1.5 pl-7 marker:font-semibold marker:text-indigo-600 dark:marker:text-indigo-400`
    : `${depth === 0 ? 'mb-3.5 mt-1' : 'mt-1.5'} ${depth === 0 ? 'list-disc' : 'list-[circle]'} space-y-1.5 pl-6 marker:text-indigo-500 dark:marker:text-indigo-400`;

  const node = ordered ? (
    <ol key={keyPrefix} start={startNumber !== 1 ? startNumber : undefined} className={listClassName}>
      {items}
    </ol>
  ) : (
    <ul key={keyPrefix} className={listClassName}>
      {items}
    </ul>
  );

  return { node, nextIndex: index };
}

const MCQ_HEADER_LINE_PATTERN = /^\s*\*\*\s*(\d+)\.\s*Question\s*[:.]?\s*\*\*\s*$/i;
const MCQ_OPTIONS_HEADING_PATTERN = /^\s*(?:\*\*Options:\*\*|Options:)\s*$/i;
const MCQ_ANSWER_LINE_PATTERN = /^\s*(?:\*\*(?:Correct\s+)?Answer:\*\*|(?:Correct\s+)?Answer:)\s*(.+)$/i;
const MCQ_EXPLANATION_HEADING_PATTERN = /^\s*(?:\*\*Explanation:\*\*|Explanation:)\s*(.*)$/i;

function parseStructuredMcqBlock(
  lines: string[],
  startIndex: number,
  keyPrefix: string,
): { node: React.ReactNode; nextIndex: number } | null {
  const headerMatch = lines[startIndex]?.match(MCQ_HEADER_LINE_PATTERN);
  if (!headerMatch) return null;

  const questionNumber = headerMatch[1];
  let cursor = startIndex + 1;

  // 1. Collect question statement paragraphs until **Options:** or Option A)
  const statementChunks: string[] = [];
  let currentStmt = '';
  let foundOptionsBoundary = false;

  while (cursor < lines.length) {
    const line = lines[cursor];
    const trimmed = line.trim();
    if (HORIZONTAL_RULE_PATTERN.test(trimmed) || MCQ_HEADER_LINE_PATTERN.test(trimmed) || /^\s*#{1,6}\s+/.test(trimmed)) {
      break;
    }
    if (MCQ_OPTIONS_HEADING_PATTERN.test(trimmed) || /^[A-D]\)\s+\S/.test(trimmed)) {
      if (currentStmt) {
        statementChunks.push(currentStmt);
        currentStmt = '';
      }
      if (MCQ_OPTIONS_HEADING_PATTERN.test(trimmed)) {
        cursor += 1;
      }
      foundOptionsBoundary = true;
      break;
    }
    if (!trimmed) {
      if (currentStmt) {
        statementChunks.push(currentStmt);
        currentStmt = '';
      }
    } else {
      currentStmt = currentStmt ? `${currentStmt} ${trimmed}` : trimmed;
    }
    cursor += 1;
  }

  if (currentStmt) {
    statementChunks.push(currentStmt);
  }
  if (!foundOptionsBoundary || statementChunks.length === 0) return null;

  // 2. Collect separate A), B), C), D) option lines
  const options: Array<{ letter: string; text: string }> = [];
  while (cursor < lines.length) {
    const trimmed = lines[cursor].trim();
    if (!trimmed) {
      const nextNonBlank = nextNonBlankLineIndex(lines, cursor);
      const nextTrimmed = nextNonBlank < lines.length ? lines[nextNonBlank].trim() : '';
      if (/^[A-D]\)\s+\S/.test(nextTrimmed)) {
        cursor = nextNonBlank;
        continue;
      }
      break;
    }
    const optMatch = trimmed.match(/^([A-D])\)\s+(.+)$/);
    if (!optMatch) break;
    options.push({ letter: optMatch[1], text: optMatch[2].trim() });
    cursor += 1;
  }

  if (options.length < 2) return null;

  // 3. Collect optional **Answer:** and **Explanation:** blocks
  let answerText = '';
  const explanationChunks: string[] = [];
  let currentExpl = '';
  let readingExplanation = false;

  while (cursor < lines.length) {
    const trimmed = lines[cursor].trim();
    if (HORIZONTAL_RULE_PATTERN.test(trimmed) || MCQ_HEADER_LINE_PATTERN.test(trimmed) || /^\s*#{1,6}\s+/.test(trimmed)) {
      break;
    }
    if (!trimmed) {
      if (readingExplanation && currentExpl) {
        explanationChunks.push(currentExpl);
        currentExpl = '';
      }
      cursor += 1;
      continue;
    }
    if (!readingExplanation) {
      const answerMatch = trimmed.match(MCQ_ANSWER_LINE_PATTERN);
      if (answerMatch) {
        answerText = answerMatch[1].trim();
        cursor += 1;
        continue;
      }
      const explMatch = trimmed.match(MCQ_EXPLANATION_HEADING_PATTERN);
      if (explMatch) {
        readingExplanation = true;
        if (explMatch[1].trim()) {
          currentExpl = explMatch[1].trim();
        }
        cursor += 1;
        continue;
      }
      break;
    } else {
      currentExpl = currentExpl ? `${currentExpl} ${trimmed}` : trimmed;
      cursor += 1;
    }
  }
  if (currentExpl) explanationChunks.push(currentExpl);

  const node = (
    <section
      key={keyPrefix}
      data-testid={`mcq-block-${questionNumber}`}
      className="my-4 space-y-3"
    >
      <div className="font-bold text-slate-900 dark:text-white">
        <strong>{questionNumber}. Question</strong>
      </div>
      <div className="space-y-2 leading-relaxed text-slate-800 dark:text-slate-200">
        {statementChunks.map((chunk, sIdx) => (
          <p key={`${keyPrefix}-stmt-${sIdx}`} className="leading-relaxed">
            {inlineMarkdown(chunk, `${keyPrefix}-stmt-${sIdx}`)}
          </p>
        ))}
      </div>
      <div className="space-y-2 pt-1">
        <div className="font-semibold text-slate-900 dark:text-white">
          <strong>Options:</strong>
        </div>
        <div className="space-y-2">
          {options.map((opt) => (
            <div
              key={`${keyPrefix}-opt-${opt.letter}`}
              className="block leading-relaxed text-slate-800 dark:text-slate-200"
            >
              <span className="font-medium">{opt.letter})</span>{' '}
              {inlineMarkdown(opt.text, `${keyPrefix}-opt-${opt.letter}`)}
            </div>
          ))}
        </div>
      </div>
      {answerText && (
        <div className="pt-1 leading-relaxed text-slate-900 dark:text-white">
          <strong>Answer:</strong> {inlineMarkdown(answerText, `${keyPrefix}-ans`)}
        </div>
      )}
      {explanationChunks.length > 0 && (
        <div className="space-y-1.5 pt-1">
          <div className="font-semibold text-slate-900 dark:text-white">
            <strong>Explanation:</strong>
          </div>
          <div className="space-y-2 leading-relaxed text-slate-700 dark:text-slate-300">
            {explanationChunks.map((chunk, eIdx) => (
              <p key={`${keyPrefix}-exp-${eIdx}`} className="leading-relaxed">
                {inlineMarkdown(chunk, `${keyPrefix}-exp-${eIdx}`)}
              </p>
            ))}
          </div>
        </div>
      )}
    </section>
  );

  return { node, nextIndex: cursor };
}

interface ParagraphLine {
  text: string;
  hardBreakAfter: boolean;
}

function renderParagraphContent(lines: ParagraphLine[], keyPrefix: string): React.ReactNode[] {
  const segments: string[] = [];
  let current = '';

  for (let i = 0; i < lines.length; i += 1) {
    const entry = lines[i];
    const nextIsMcqOption = i + 1 < lines.length && MCQ_OPTION_LINE_PATTERN.test(lines[i + 1].text);
    const shouldBreak = entry.hardBreakAfter || nextIsMcqOption;
    current = current ? `${current} ${entry.text}` : entry.text;
    if (shouldBreak && i < lines.length - 1) {
      segments.push(current);
      current = '';
    }
  }
  if (current) segments.push(current);

  const nodes: React.ReactNode[] = [];
  segments.forEach((segment, idx) => {
    if (idx > 0) nodes.push(<br key={`${keyPrefix}-br-${idx}`} />);
    nodes.push(...inlineMarkdown(segment, `${keyPrefix}-seg-${idx}`));
  });
  return nodes;
}

export function AssistantMarkdown({
  content,
}: {
  content: string;
}) {
  const withoutLegacyDiagramTokens = normalizeTutorAnswerFormatting(content).replace(
    /\[\[(?:STRUCTURED_DIAGRAM|PDF_DIAGRAM)(?::[^\]]*)?\]\]/g,
    '',
  );
  const preparedMarkdown = upgradeAsciiDiagramsToStructuredMarkdown(withoutLegacyDiagramTokens);
  const lines = preparedMarkdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let paragraph: ParagraphLine[] = [];
  let index = 0;
  let key = 0;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const paragraphKey = key++;
    const joined = paragraph.map((item) => item.text).join(' ');
    const isExampleParagraph = /^\*\*Example:\*\*/i.test(joined) || /^Example:/i.test(joined);

    const isSingleMcqOption =
      paragraph.length === 1 && MCQ_OPTION_LINE_PATTERN.test(paragraph[0].text);

    if (isExampleParagraph) {
      blocks.push(
        <div
          key={`example-${paragraphKey}`}
          className="my-3.5 rounded-xl border border-indigo-200/80 border-l-4 border-l-indigo-500 bg-indigo-50/50 px-3.5 py-2.5 text-sm leading-relaxed text-slate-700 dark:border-indigo-900/60 dark:border-l-indigo-400 dark:bg-indigo-950/30 dark:text-slate-200"
        >
          {renderParagraphContent(paragraph, `ex-${paragraphKey}`)}
        </div>,
      );
    } else {
      blocks.push(
        <p
          key={`p-${paragraphKey}`}
          className={`${isSingleMcqOption ? 'mb-2' : 'mb-3'} leading-relaxed last:mb-0`}
        >
          {renderParagraphContent(paragraph, `p-${paragraphKey}`)}
        </p>,
      );
    }
    paragraph = [];
  };

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      flushParagraph();
      index += 1;
      continue;
    }

    const structuredMcq = parseStructuredMcqBlock(lines, index, `mcq-${key}`);
    if (structuredMcq) {
      flushParagraph();
      key += 1;
      blocks.push(structuredMcq.node);
      index = structuredMcq.nextIndex;
      continue;
    }

    const fence = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      flushParagraph();
      const marker = fence[1][0];
      const language = fence[2].trim();
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length && !new RegExp(`^\\s*${marker}{3,}\\s*$`).test(lines[index])) {
        codeLines.push(lines[index++]);
      }
      if (index < lines.length) index += 1;
      blocks.push(
        <div
          key={`code-wrap-${key++}`}
          className="my-3.5 overflow-hidden rounded-xl border border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-950"
        >
          {language && (
            <div className="border-b border-slate-200 bg-slate-100/80 px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-600 dark:border-slate-800 dark:bg-slate-900/80 dark:text-slate-400">
              {language}
            </div>
          )}
          <pre className="overflow-x-auto p-3 text-xs text-slate-700 dark:text-slate-100">
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>,
      );
      continue;
    }

    // Display math blocks: $$ ... $$ or \[ ... \]
    const displayMathOpen = line.match(/^\s*(\$\$|\\\[)(.*)$/);
    if (displayMathOpen) {
      flushParagraph();
      const isDollar = displayMathOpen[1] === '$$';
      const closePattern = isDollar ? /\$\$\s*$/ : /\\\]\s*$/;
      const firstBody = displayMathOpen[2];
      const mathLines: string[] = [];
      if (closePattern.test(firstBody)) {
        mathLines.push(firstBody.replace(closePattern, ''));
        index += 1;
      } else {
        if (firstBody.trim()) mathLines.push(firstBody);
        index += 1;
        while (index < lines.length && !closePattern.test(lines[index])) {
          mathLines.push(lines[index]);
          index += 1;
        }
        if (index < lines.length) {
          const closingLine = lines[index].replace(closePattern, '').trim();
          if (closingLine) mathLines.push(closingLine);
          index += 1;
        }
      }
      const rawMath = mathLines.join('\n').trim();
      const html = renderKatexMarkup(rawMath, true);
      if (html) {
        blocks.push(
          <div
            key={`math-${key++}`}
            className="my-3 overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-center dark:border-slate-800 dark:bg-slate-900/70"
            dangerouslySetInnerHTML={{ __html: html }}
          />,
        );
      } else {
        blocks.push(
          <pre
            key={`math-fallback-${key++}`}
            className="my-3 overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-center font-mono text-xs text-slate-800 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-200"
          >
            {rawMath}
          </pre>,
        );
      }
      continue;
    }

    if (isTableStart(lines, index)) {
      flushParagraph();
      const tableKey = key++;
      const headers = splitTableRow(lines[index]);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index].includes('|') && lines[index].trim()) {
        rows.push(splitTableRow(lines[index]));
        index += 1;
      }
      blocks.push(
        <div
          key={`table-${tableKey}`}
          className="my-3.5 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700"
        >
          <table className="min-w-full border-collapse text-left text-xs sm:text-sm">
            <thead className="bg-slate-100/90 text-slate-900 dark:bg-slate-800/80 dark:text-white">
              <tr>
                {headers.map((headerCell, cellIndex) => (
                  <th
                    key={`th-${tableKey}-${cellIndex}`}
                    className="border-b border-slate-200 px-3 py-2 font-bold dark:border-slate-700"
                  >
                    {inlineMarkdown(headerCell, `th-${tableKey}-${cellIndex}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white dark:divide-slate-800 dark:bg-slate-900/60">
              {rows.map((row, rowIndex) => (
                <tr key={`tr-${tableKey}-${rowIndex}`}>
                  {headers.map((_, cellIndex) => (
                    <td
                      key={`td-${tableKey}-${rowIndex}-${cellIndex}`}
                      className="px-3 py-2 align-top text-slate-700 dark:text-slate-300"
                    >
                      {inlineMarkdown(row[cellIndex] || '', `td-${tableKey}-${rowIndex}-${cellIndex}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    const heading = line.match(/^\s*(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      flushParagraph();
      const level = Math.min(heading[1].length, 4);
      const headingKey = key++;
      const className =
        level <= 2
          ? 'mb-2.5 mt-5 first:mt-0 border-b border-slate-200/80 pb-1.5 text-[15px] font-extrabold text-slate-900 dark:border-slate-700/80 dark:text-white'
          : 'mb-2 mt-4 first:mt-0 text-sm font-bold text-indigo-700 dark:text-indigo-300';
      blocks.push(
        React.createElement(
          `h${level}`,
          { key: `h-${headingKey}`, className },
          ...inlineMarkdown(heading[2], `h-${headingKey}`),
        ),
      );
      index += 1;
      continue;
    }

    const boldHeading = getStandaloneBoldHeading(line);
    if (boldHeading) {
      flushParagraph();
      const headingKey = key++;
      blocks.push(
        <h3
          key={`bh-${headingKey}`}
          className="mb-2 mt-4 first:mt-0 text-sm font-bold text-indigo-700 dark:text-indigo-300"
        >
          <strong>{inlineMarkdown(boldHeading, `bh-${headingKey}`)}</strong>
        </h3>,
      );
      index += 1;
      continue;
    }

    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      flushParagraph();
      const quoteKey = key++;
      const quoteLines: string[] = [];
      while (index < lines.length && /^\s*>\s?(.*)$/.test(lines[index])) {
        quoteLines.push(lines[index].replace(/^\s*>\s?/, '').trim());
        index += 1;
      }
      blocks.push(
        <blockquote
          key={`quote-${quoteKey}`}
          className="my-3 border-l-4 border-slate-300 pl-3.5 text-sm italic text-slate-600 dark:border-slate-700 dark:text-slate-300"
        >
          {inlineMarkdown(quoteLines.join(' '), `quote-${quoteKey}`)}
        </blockquote>,
      );
      continue;
    }

    if (HORIZONTAL_RULE_PATTERN.test(line)) {
      flushParagraph();
      blocks.push(
        <hr
          key={`hr-${key++}`}
          className="my-4 border-t border-slate-200 dark:border-slate-700/80"
        />,
      );
      index += 1;
      continue;
    }

    if (getListMatch(line)) {
      flushParagraph();
      const parsedList = parseListBlock(lines, index, `list-${key++}`);
      blocks.push(parsedList.node);
      index = parsedList.nextIndex;
      continue;
    }

    const trimmedLine = line.trim();
    const hasTrailingHardBreak = /(?: {2,}|\\)$/.test(line);
    const cleanedLine = line.endsWith('\\') && !line.endsWith('\\\\')
      ? trimmedLine.slice(0, -1).trimEnd()
      : trimmedLine;
    paragraph.push({
      text: cleanedLine,
      hardBreakAfter: hasTrailingHardBreak || MCQ_OPTION_LINE_PATTERN.test(cleanedLine),
    });
    index += 1;
  }
  flushParagraph();

  return <div className="space-y-0.5 break-words leading-relaxed">{blocks}</div>;
}
