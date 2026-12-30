import { repairMangledLatexControlChars } from '../../../supabase/functions/_shared/aiTutorLatex.ts';
import { unescapeMarkdownOutsideProtectedSpans } from '../../../supabase/functions/_shared/aiTutorMarkdownSanitizer.ts';

function protectInlineMath(text: string): { masked: string; restore: (value: string) => string } {
  const placeholders: string[] = [];
  const masked = text.replace(
    /`+[^`\n]+?`+|\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(?<!\\)\$(?!\s)(?:\\.|[^$\\\n])+?(?<!\s)\$/g,
    (match) => {
      const token = `\u0000MATH_${placeholders.length}\u0000`;
      placeholders.push(match);
      return token;
    },
  );
  return {
    masked,
    restore: (value: string) => value.replace(/\u0000MATH_(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)] ?? ''),
  };
}

function formatNumberedInlineSections(block: string): string {
  // Detect compressed multi-section text such as:
  // "1. Definition: ... (p45). 2. Purpose: ... (p45). 3. Sampling location and traverse: ..."
  const headerMatches = [
    ...block.matchAll(/(?:^|(?<=[.!?;:)\]]\s+|\n))\s*(?:\*\*)?(\d{1,2})\.\s+([A-Z][A-Za-z0-9/&,\- ]{1,65}?):(?:\*\*)?\s+/g),
  ];

  if (headerMatches.length >= 2) {
    const firstNum = Number.parseInt(headerMatches[0][1], 10);
    const secondNum = Number.parseInt(headerMatches[1][1], 10);
    if (firstNum === 1 && secondNum === 2) {
      let result = '';
      let cursor = 0;

      for (let i = 0; i < headerMatches.length; i += 1) {
        const match = headerMatches[i];
        const matchStart = match.index ?? 0;
        const fullLength = match[0].length;
        const prefixText = block.slice(cursor, matchStart).trim();
        if (prefixText) {
          result += (result ? '\n\n' : '') + prefixText;
        }
        const sectionNum = match[1];
        const sectionTitle = match[2].trim();
        result += `${result ? '\n\n' : ''}**${sectionNum}. ${sectionTitle}**\n\n`;
        cursor = matchStart + fullLength;
      }

      const trailing = block.slice(cursor).trim();
      if (trailing) {
        result += trailing;
      }
      return result;
    }
  }

  return block;
}

function formatInlineOrderedSteps(block: string): string {
  // Expand compressed inline numbered steps (e.g. "Procedure: 1. First step. 2. Second step. 3. Third step."
  // or a standalone line "1. First step. 2. Second step. 3. Third step.") into separate list lines.
  const hasStartStep = /(?:^|:\s+|[.!?]\s+)1\.\s+(?=[A-Z0-9])/.test(block);
  const hasSecondStep = /(?:[.!?);\]])\s+2\.\s+(?=[A-Z0-9])/.test(block);
  if (!hasStartStep || !hasSecondStep) return block;

  return block
    .replace(/(:\s+)(1\.\s+)/, ':\n\n$2')
    .replace(/([.!?);\]])\s+(\d{1,2}\.\s+(?=[A-Z0-9]))/g, '$1\n$2');
}

function formatInlineBoldSectionHeaders(block: string): string {
  // Split inline bold headings such as "**Definition:** Text... **Purpose:** Text..."
  return block.replace(
    /([.!?)\]]\s+)\*\*(\d{1,2}\.\s+[A-Z][^*\n]{1,65}|Definition|Purpose|Working Principle|Principle|Overview|Key Features|Components|Advantages|Disadvantages|Limitations|Applications|Procedure|Conclusion|Summary):?\*\*\s+/g,
    (_, before, title) => `${before.trimEnd()}\n\n**${title.replace(/:$/, '')}**\n\n`,
  );
}

function splitTopLevelSemicolons(text: string): string[] {
  const parts: string[] = [];
  let current = '';
  let parenDepth = 0;
  let bracketDepth = 0;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(') parenDepth += 1;
    else if (ch === ')' && parenDepth > 0) parenDepth -= 1;
    else if (ch === '[') bracketDepth += 1;
    else if (ch === ']' && bracketDepth > 0) bracketDepth -= 1;

    if (ch === ';' && parenDepth === 0 && bracketDepth === 0) {
      // Preserve HTML entities like &amp; or &#123; and URLs containing semicolons
      const beforeTail = current.slice(-10);
      const isHtmlEntity = /(?:^|[^A-Za-z0-9])&(?:#x?[0-9a-fA-F]{1,6}|[A-Za-z]{2,8})$/.test(beforeTail);
      const isInsideUrl = /https?:\/\/\S*$/i.test(current);
      if (!isHtmlEntity && !isInsideUrl) {
        if (current.trim()) parts.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }

  if (current.trim()) parts.push(current.trim());
  return parts;
}

function formatSplitBulletClause(clause: string): string {
  let trimmed = clause.trim();
  if (!trimmed) return '';
  if (/^[a-z]/.test(trimmed)) {
    trimmed = trimmed[0].toUpperCase() + trimmed.slice(1);
  }
  if (!/[.!?:]$/.test(trimmed)) {
    trimmed += '.';
  }
  return trimmed;
}

function splitSemicolonBulletLine(line: string): string[] {
  const bulletMatch = line.match(/^([ \t]*)([-*])[ \t]+(.+)$/);
  if (!bulletMatch || !bulletMatch[3].includes(';')) return [line];

  const indent = bulletMatch[1];
  const marker = bulletMatch[2];
  const body = bulletMatch[3].trim();

  // Check for labelled bullet leads: "**Topic** – detail; detail", "**Topic:** detail; detail", or "Topic: detail; detail"
  const boldDashLead = body.match(/^\*\*([^*]+?)\*\*\s*(?:[–—-]+|:)\s*(.+)$/);
  const boldColonInsideLead = !boldDashLead ? body.match(/^\*\*([^*]+?):\*\*\s+(.+)$/) : null;
  const plainColonLead = !boldDashLead && !boldColonInsideLead
    ? body.match(/^([A-Z][A-Za-z0-9 /&(),.-]{2,48}):\s+(.+)$/)
    : null;

  const leadMatch = boldDashLead || boldColonInsideLead || plainColonLead;
  if (leadMatch) {
    const rawLabel = leadMatch[1].replace(/:$/, '').trim();
    const restBody = leadMatch[2].trim();
    const clauses = splitTopLevelSemicolons(restBody);
    if (clauses.length >= 2) {
      const parentLine = `${indent}${marker} **${rawLabel}:**`;
      const childLines = clauses.map(
        (clause) => `${indent}  ${marker} ${formatSplitBulletClause(clause)}`,
      );
      return [parentLine, ...childLines];
    }
  }

  // Unlabelled multi-clause bullet with top-level semicolons -> split into clear peer bullets
  const clauses = splitTopLevelSemicolons(body);
  if (clauses.length >= 2 && clauses.every((clause) => clause.length >= 12)) {
    return clauses.map((clause) => `${indent}${marker} ${formatSplitBulletClause(clause)}`);
  }

  return [line];
}

function splitSemicolonBullets(block: string): string {
  return block
    .split('\n')
    .flatMap((line) => splitSemicolonBulletLine(line))
    .join('\n');
}

function formatInlineBullets(block: string): string {
  let updated = block;
  // Convert Unicode bullets ("• Item 1 • Item 2") onto separate Markdown bullet lines
  if (updated.includes('•')) {
    updated = updated
      .replace(/([^\n])\s+•\s+/g, '$1\n- ')
      .replace(/^•\s+/gm, '- ');
  }
  // Convert inline dash items following a colon or sentence boundary (": - First item - Second item")
  if (/[:.!?)]\s+-\s+[A-Z]/.test(updated)) {
    updated = updated
      .replace(/:\s+-\s+/g, ':\n\n- ')
      .replace(/([.!?)\]])\s+-\s+(?=[A-Z0-9])/g, '$1\n- ');
  }
  return splitSemicolonBullets(updated);
}

function isMcqContinuationLine(trimmedLine: string): boolean {
  if (!trimmedLine) return true;
  if (/^[A-Da-d][.)]\s+/.test(trimmedLine)) return true;
  if (/^\*\*(?:Correct\s+)?Answer\s*[:.]\*\*|^(?:Correct\s+)?Answer\s*:/i.test(trimmedLine)) return true;
  if (/^\*\*Explanation\s*[:.]\*\*|^Explanation\s*:/i.test(trimmedLine)) return true;
  if (/^(?:[-*_]\s*){3,}$/.test(trimmedLine)) return true;
  return false;
}

/**
 * Repairs repeated "1." / "Question 1." numbering across sequential items or MCQ blocks
 * in the same section so questions always number sequentially (1, 2, 3, ..., N).
 */
export function normalizeRepeatedQuestionNumbering(text: string): string {
  const lines = text.split('\n');

  // 1. Repair repeated "**1. Question**" / "**Question 1.**" / "Question 1." headers in the same section
  const questionHeaderPositions: Array<{
    index: number;
    style: 'num_first_bold' | 'bold' | 'plain';
    num: number;
    rest: string;
  }> = [];
  const flushHeaderGroup = () => {
    if (questionHeaderPositions.length >= 2 && questionHeaderPositions.every((q) => q.num === 1)) {
      questionHeaderPositions.forEach((q, idx) => {
        const suffix = q.rest ? ` ${q.rest}` : '';
        lines[q.index] =
          q.style === 'num_first_bold'
            ? `**${idx + 1}. Question**${suffix}`
            : q.style === 'bold'
              ? `**Question ${idx + 1}.**${suffix}`
              : `Question ${idx + 1}.${suffix}`;
      });
    }
    questionHeaderPositions.length = 0;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (/^#{1,6}\s+/.test(trimmed)) {
      flushHeaderGroup();
      continue;
    }
    const numFirstBoldQ = lines[i].match(/^\s*\*\*\s*(\d+)\.\s*Question\s*[:.]?\s*\*\*(?:\s+(.*))?$/i);
    if (numFirstBoldQ) {
      questionHeaderPositions.push({
        index: i,
        style: 'num_first_bold',
        num: Number.parseInt(numFirstBoldQ[1], 10),
        rest: (numFirstBoldQ[2] || '').trim(),
      });
      continue;
    }
    const boldQ = lines[i].match(/^\s*\*\*Question\s+(\d+)(\.?)\*\*(?:\s+(.*))?$/i);
    if (boldQ) {
      questionHeaderPositions.push({
        index: i,
        style: 'bold',
        num: Number.parseInt(boldQ[1], 10),
        rest: (boldQ[3] || '').trim(),
      });
      continue;
    }
    const plainQ = lines[i].match(/^\s*Question\s+(\d+)(\.?)(?:\s+(.*))?$/i);
    if (plainQ) {
      questionHeaderPositions.push({
        index: i,
        style: 'plain',
        num: Number.parseInt(plainQ[1], 10),
        rest: (plainQ[3] || '').trim(),
      });
    }
  }
  flushHeaderGroup();

  // 2. Repair repeated "1." top-level list items separated only by blank lines or MCQ options/answers/rules
  let currentGroup: Array<{ index: number; num: number; sep: string; rest: string }> = [];
  const flushGroup = () => {
    if (
      currentGroup.length >= 2 &&
      currentGroup[0].num === 1 &&
      currentGroup.filter((item) => item.num === 1).length >= 2
    ) {
      currentGroup.forEach((item, idx) => {
        lines[item.index] = `${idx + 1}${item.sep}${item.rest}`;
      });
    }
    currentGroup = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    const topOrdered = line.match(/^(\d+)([.)]\s+)(.+)$/);
    if (topOrdered) {
      currentGroup.push({
        index: i,
        num: Number.parseInt(topOrdered[1], 10),
        sep: topOrdered[2],
        rest: topOrdered[3],
      });
      continue;
    }

    if (currentGroup.length > 0) {
      const isIndented = /^[ \t]+/.test(line);
      if (isIndented || isMcqContinuationLine(trimmed)) {
        continue;
      }
      flushGroup();
    }
  }
  flushGroup();

  return lines.join('\n');
}

/**
 * Ensures MCQ options A), B), C), D) are formatted as clean top-level lines
 * (never nested bullets or combined on one line) separated by blank lines.
 */
export function normalizeMcqOptionFormatting(text: string): string {
  const hasOptionPair =
    /(?:^|\n|\s)(?:[-*+][ \t]+)?A[.)]\s+\S[\s\S]*?(?:^|\n|\s)(?:[-*+][ \t]+)?B[.)]\s+\S/.test(text);
  if (!hasOptionPair) return text;

  const rawLines = text.split('\n');
  const expandedLines: string[] = [];

  for (const rawLine of rawLines) {
    // 1. Unwrap bullet or nested-bullet MCQ options: "- A) True", "  - B) False", "* C. None"
    const bulletOption = rawLine.match(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+([A-D])[.)]\s+(.+)$/);
    if (bulletOption) {
      expandedLines.push(`${bulletOption[1]}) ${bulletOption[2].trimEnd()}`);
      continue;
    }

    // 2. Unindent indented standalone option lines: "  A) True" -> "A) True"
    const indentedOption = rawLine.match(/^[ \t]+([A-D])[.)]\s+(.+)$/);
    if (indentedOption) {
      expandedLines.push(`${indentedOption[1]}) ${indentedOption[2].trimEnd()}`);
      continue;
    }

    // 3. Expand multiple options combined on a single line:
    // e.g. "...? A) True B) False C) Cannot be determined D) Both A and B"
    const hasAnswerPrefix =
      /^\s*\*\*(?:Correct\s+)?Answer\b/i.test(rawLine) || /^\s*(?:Correct\s+)?Answer\s*:/i.test(rawLine);
    if (
      !hasAnswerPrefix &&
      /(?:^|\s)A[.)]\s+\S/.test(rawLine) &&
      /\sB[.)]\s+\S/.test(rawLine)
    ) {
      const splitLine = rawLine
        .replace(/([?.!:]|\S)\s+([A-D])[.)]\s+/g, '$1\n$2) ')
        .replace(/^([A-D])[.)]\s+/, '$1) ')
        .split('\n')
        .map((segment) => segment.trimEnd());
      expandedLines.push(...splitLine);
      continue;
    }

    // 4. Normalize standalone "A. Option" -> "A) Option" when part of an option block
    const bareDotOption = rawLine.match(/^([A-D])\.\s+(.+)$/);
    if (bareDotOption) {
      expandedLines.push(`${bareDotOption[1]}) ${bareDotOption[2].trimEnd()}`);
      continue;
    }

    expandedLines.push(rawLine);
  }

  // Convert numbered ordered-list MCQ stems ("1. What is ...?") directly preceding an A) option block into "**1. Question**\n\nWhat is ...?"
  const upgradedLines: string[] = [];
  for (let i = 0; i < expandedLines.length; i += 1) {
    const line = expandedLines[i];
    const numberedStem = line.match(/^(\d{1,2})\.\s+(.+)$/);
    if (numberedStem) {
      let nextIdx = i + 1;
      while (nextIdx < expandedLines.length && !expandedLines[nextIdx].trim()) {
        nextIdx += 1;
      }
      const lookLine = expandedLines[nextIdx] || '';
      if (/^(?:\*\*Options:\*\*|Options:|A\)\s+)/i.test(lookLine.trim())) {
        upgradedLines.push(`**${numberedStem[1]}. Question**`);
        upgradedLines.push('');
        upgradedLines.push(numberedStem[2].trim());
        continue;
      }
    }
    upgradedLines.push(line);
  }

  // Separate consecutive A) .. D) option lines onto individual paragraphs with blank lines and ensure **Options:** label above A)
  const outLines: string[] = [];
  for (let i = 0; i < upgradedLines.length; i += 1) {
    const line = upgradedLines[i];
    if (/^\s*(?:\*\*Options:\*\*|Options:)\s*$/i.test(line)) {
      if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== '') {
        outLines.push('');
      }
      outLines.push('**Options:**');
      const nextLine = upgradedLines[i + 1];
      if (nextLine !== undefined && nextLine.trim() !== '') {
        outLines.push('');
      }
      continue;
    }

    const currentOpt = line.match(/^\s*([A-D])\)\s+(.+)$/);
    if (currentOpt) {
      const letter = currentOpt[1];
      const cleanOptionLine = `${letter}) ${currentOpt[2].trimEnd()}`;
      if (outLines.length > 0 && outLines[outLines.length - 1].trim() !== '') {
        outLines.push('');
      }
      if (letter === 'A') {
        const prevNonEmpty = [...outLines].reverse().find((l) => l.trim().length > 0) || '';
        if (prevNonEmpty !== '**Options:**') {
          outLines.push('**Options:**');
          outLines.push('');
        }
      }
      outLines.push(cleanOptionLine);
      const nextLine = upgradedLines[i + 1];
      if (nextLine !== undefined && nextLine.trim() !== '') {
        outLines.push('');
      }
      continue;
    }
    outLines.push(line);
  }

  return outLines.join('\n').replace(/\n{3,}/g, '\n\n');
}

function normalizeMcqHeadingsAndWhitespace(text: string): string {
  // Trim stray leading/trailing spaces inside single-line **bold** spans without crossing separate bold spans
  const cleaned = text.replace(/\*\*([^\n*]+?)\*\*/g, (full, inner: string) => {
    const trimmed = inner.trim();
    return trimmed ? `**${trimmed}**` : full;
  });

  const hasMcqOptions = /(?:^|\n|\s)(?:[-*+][ \t]+)?A[.)]\s+\S[\s\S]*?(?:^|\n|\s)(?:[-*+][ \t]+)?B[.)]\s+\S/.test(cleaned);
  const outLines: string[] = [];

  for (const line of cleaned.split('\n')) {
    if (/^\s*\|/.test(line)) {
      outLines.push(line);
      continue;
    }

    const hadHardBreak = /[ \t]{2,}$/.test(line) && !/^[A-D]\)\s+/.test(line.trim());

    // Normalize malformed MCQ question labels onto their own "**N. Question**" line followed by a blank line + statement
    const headingMatch =
      line.match(/^\s*\*\*(\d+)\.\s*Question\s*[:.]?\*\*(?:\s+(.*))?$/i) ||
      line.match(/^\s*\*\*Question\s+(\d+)\s*[:.]?\*\*(?:\s+(.*))?$/i) ||
      line.match(/^\s*(\d+)\.\s*Question\s*:\s*(.*)$/i) ||
      line.match(/^\s*Question\s+(\d+)\s*:\s*(.*)$/i) ||
      (hasMcqOptions ? line.match(/^\s*Question\s+(\d+)\.(?:\s+(.*))?$/i) : null);

    if (headingMatch) {
      const qNum = headingMatch[1];
      const statement = (headingMatch[2] || '').replace(/[ \t]{2,}/g, ' ').trim();
      outLines.push(`**${qNum}. Question**`);
      if (statement) {
        outLines.push('');
        outLines.push(statement);
      }
      continue;
    }

    // Separate **Explanation:** body onto its own block inside MCQ answers
    if (hasMcqOptions) {
      const explInline = line.match(/^\s*(?:\*\*Explanation\s*[:.]\*\*|Explanation\s*:)\s*(.+)$/i);
      if (explInline) {
        outLines.push('**Explanation:**');
        outLines.push('');
        outLines.push(explInline[1].trim());
        continue;
      }
      const answerMatch = line.match(/^\s*(?:\*\*(?:Correct\s+)?Answer\s*[:.]?\*\*|(?:Correct\s+)?Answer\s*:)\s*(.+)$/i);
      if (answerMatch) {
        outLines.push(`**Answer:** ${answerMatch[1].replace(/[ \t]{2,}/g, ' ').trim()}`);
        continue;
      }
    }

    if (/^\s*(?:[A-D]\)\s+|\*\*Options:\*\*|\*\*Answer:\*\*|\*\*Explanation:\*\*)/i.test(line)) {
      outLines.push(line.replace(/[ \t]{2,}/g, ' ').trim());
    } else {
      outLines.push(line.trimEnd() + (hadHardBreak ? '  ' : ''));
    }
  }

  return outLines.join('\n').replace(/\n{3,}/g, '\n\n');
}

function normalizeProseBlock(proseBuffer: string): string {
  const { masked, restore } = protectInlineMath(proseBuffer);

  let formatted = masked.replace(/\r\n?/g, '\n');

  // Ensure standalone Example markers start on their own block
  formatted = formatted.replace(
    /([.!?)\]])\s+(?:\*\*)?Example:(?:\*\*)?\s*/gi,
    '$1\n\n**Example:** ',
  );
  formatted = formatted.replace(
    /(^|\n)[ \t]*(?:\*\*)?Example:(?:\*\*)?[ \t]*/gi,
    '$1**Example:** ',
  );

  // De-flatten compressed multi-section numbered prose and inline bold headers first,
  // then expand inline ordered steps and inline bullets inside each resulting block.
  formatted = formatted
    .split(/\n{2,}/)
    .map((paragraph) => {
      let next = formatNumberedInlineSections(paragraph);
      next = formatInlineBoldSectionHeaders(next);
      return next
        .split(/\n{2,}/)
        .map((subBlock) => formatInlineBullets(formatInlineOrderedSteps(subBlock)))
        .join('\n\n');
    })
    .join('\n\n');

  formatted = normalizeMcqHeadingsAndWhitespace(formatted);
  formatted = normalizeRepeatedQuestionNumbering(formatted);
  formatted = normalizeMcqOptionFormatting(formatted);

  // Ensure Markdown # headings are cleanly separated from adjacent body text if needed
  // Remove internal PDF chunk IDs like (c214, p47) or (c204) while keeping clean page citations
  formatted = formatted.replace(/\(\s*c\d+\s*,\s*((?:p\.?|page)\s*\d+(?:\s*,\s*(?:p\.?|page)?\s*\d+)*)\s*\)/gi, '($1)');
  formatted = formatted.replace(/\(\s*c\d+\s*\)/gi, '');
  formatted = formatted.replace(/([^\n])\n(#{1,6}\s+)/g, '$1\n\n$2');
  formatted = formatted.replace(/\n{3,}/g, '\n\n');

  return restore(formatted);
}

/**
 * Normalize escaped line breaks, standalone Example blocks, and compressed inline
 * numbered sections or bullet lists in prose while preserving inline/fenced code.
 */
export function normalizeTutorAnswerFormatting(input: string): string {
  const repairedInput = unescapeMarkdownOutsideProtectedSpans(
    repairMangledLatexControlChars(input),
    { unescapeBreaks: true, unescapeSyntax: true },
  );
  let output = '';
  let index = 0;
  let inlineTicks = 0;
  let fenced = false;
  let lineStart = true;
  let proseBuffer = '';

  const flushProse = () => {
    if (!proseBuffer) return;
    output += normalizeProseBlock(proseBuffer);
    proseBuffer = '';
  };

  while (index < repairedInput.length) {
    if (lineStart && inlineTicks === 0) {
      const fence = repairedInput.slice(index).match(/^\s*(`{3,}|~{3,})/);
      if (fence) {
        flushProse();
        fenced = !fenced;
        const lineEnd = repairedInput.indexOf('\n', index);
        const end = lineEnd === -1 ? repairedInput.length : lineEnd + 1;
        output += repairedInput.slice(index, end);
        index = end;
        lineStart = true;
        continue;
      }
    }

    if (!fenced && repairedInput[index] === '`') {
      let ticks = 1;
      while (repairedInput[index + ticks] === '`') ticks += 1;
      inlineTicks = inlineTicks === 0 ? ticks : inlineTicks === ticks ? 0 : inlineTicks;
      proseBuffer += repairedInput.slice(index, index + ticks);
      index += ticks;
      lineStart = false;
      continue;
    }

    if (!fenced && inlineTicks === 0) {
      const rest = repairedInput.slice(index);
      const mathSpan = rest.match(
        /^(?:\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\d+(?:[.,]\d+)?(?:\s|$))(?:\\.|[^$\\\n])+?(?<!\s)\$)/,
      );
      if (mathSpan && (index === 0 || repairedInput[index - 1] !== '\\')) {
        proseBuffer += mathSpan[0];
        index += mathSpan[0].length;
        lineStart = mathSpan[0].endsWith('\n');
        continue;
      }
    }

    const character = repairedInput[index];
    if (fenced) {
      output += character;
    } else {
      proseBuffer += character;
    }
    index += 1;
    lineStart = character === '\n' || (character === '\r' && repairedInput[index] !== '\n');
  }

  flushProse();
  return output;
}
