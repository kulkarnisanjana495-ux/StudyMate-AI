/**
 * Sanitizes escaped Markdown constructs (such as literal `\n`, `\`\`\``, `\*\*`, `\*`, `\#`)
 * while preserving valid LaTeX commands (`\neq`, `\nu`, `\frac`), math spans (`$...$`,
 * `$$...$$`, `\(...\)`, `\[...\]`), chemical notation, and real inline/fenced code blocks.
 */
export function sanitizeEscapedTutorMarkdown(input: string): string {
  if (!input) return input;
  return unescapeMarkdownOutsideProtectedSpans(input, {
    unescapeBreaks: true,
    unescapeSyntax: true,
  });
}

function matchProtectedMathSpan(text: string, index: number): string | null {
  const rest = text.slice(index);
  const mathMatch = rest.match(
    /^(?:\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\d+(?:[.,]\d+)?(?:\s|$))(?:\\.|[^$\\\n])+?(?<!\s)\$)/,
  );
  if (!mathMatch) return null;
  if (index > 0 && text[index - 1] === '\\') return null;
  return mathMatch[0];
}

export function unescapeMarkdownOutsideProtectedSpans(
  input: string,
  options: { unescapeBreaks?: boolean; unescapeSyntax?: boolean } = {},
): string {
  const unescapeBreaks = options.unescapeBreaks !== false;
  const unescapeSyntax = options.unescapeSyntax !== false;
  let output = '';
  let index = 0;
  let inlineTicks = 0;
  let realFenced = false;
  let escapedFenced = false;
  let lineStart = true;

  while (index < input.length) {
    if (lineStart && inlineTicks === 0 && !realFenced && unescapeSyntax) {
      const escapedFence = input.slice(index).match(/^[ \t]*(?:\\`){3,}/);
      if (escapedFence) {
        const cleanFence = escapedFence[0].replace(/\\`/g, '`');
        escapedFenced = !escapedFenced;
        const afterFenceIndex = index + escapedFence[0].length;
        const lineEnd = input.indexOf('\n', afterFenceIndex);
        const literalEnd = unescapeBreaks ? input.indexOf('\\n', afterFenceIndex) : -1;
        const endCandidates = [lineEnd, literalEnd].filter((pos) => pos !== -1);
        const rawLineEnd = endCandidates.length > 0 ? Math.min(...endCandidates) : input.length;
        const headerRest = input.slice(afterFenceIndex, rawLineEnd);
        output += cleanFence + headerRest;
        if (rawLineEnd === lineEnd && lineEnd !== -1) {
          output += '\n';
          index = lineEnd + 1;
          lineStart = true;
        } else if (rawLineEnd === literalEnd && literalEnd !== -1 && unescapeBreaks) {
          output += '\n';
          index = literalEnd + 2;
          lineStart = true;
        } else {
          index = rawLineEnd;
          lineStart = false;
        }
        continue;
      }
    }

    if (lineStart && inlineTicks === 0 && !escapedFenced) {
      const fence = input.slice(index).match(/^\s*(`{3,}|~{3,})/);
      if (fence) {
        realFenced = !realFenced;
        const lineEnd = input.indexOf('\n', index);
        const end = lineEnd === -1 ? input.length : lineEnd + 1;
        output += input.slice(index, end);
        index = end;
        lineStart = true;
        continue;
      }
    }

    if (!realFenced && !escapedFenced && input[index] === '`') {
      let ticks = 1;
      while (input[index + ticks] === '`') ticks += 1;
      inlineTicks = inlineTicks === 0 ? ticks : inlineTicks === ticks ? 0 : inlineTicks;
      output += input.slice(index, index + ticks);
      index += ticks;
      lineStart = false;
      continue;
    }

    if (!realFenced && !escapedFenced && inlineTicks === 0) {
      const mathSpan = matchProtectedMathSpan(input, index);
      if (mathSpan) {
        output += mathSpan;
        index += mathSpan.length;
        lineStart = mathSpan.endsWith('\n');
        continue;
      }
    }

    if (!realFenced && inlineTicks === 0 && input[index] === '\\') {
      let slashes = 1;
      while (input[index + slashes] === '\\') slashes += 1;
      const tail = input.slice(index + slashes);

      if (unescapeBreaks) {
        const escapedBreak = tail.match(/^(?:r\\n|n)/);
        if (escapedBreak && slashes % 2 === 1) {
          const nextAfterN = tail.slice(escapedBreak[0].length);
          const looksLikeLatexCommand =
            !escapedFenced &&
            escapedBreak[0] === 'n' &&
            /^(?:eq|u\b|abla|ot|ewline|mid|cong|leq|geq|parallel|sim|subset|supset|triangle|vdash|i\b)/i.test(
              nextAfterN,
            );
          if (!looksLikeLatexCommand) {
            output += '\\'.repeat(slashes - 1) + '\n';
            index += slashes + escapedBreak[0].length;
            lineStart = true;
            continue;
          }
        }
      }

      if (!escapedFenced && unescapeSyntax && slashes % 2 === 1) {
        const syntaxEscape = tail.match(/^(?:\*{1,2}|#|`{3,})/);
        if (syntaxEscape) {
          output += '\\'.repeat(slashes - 1) + syntaxEscape[0];
          index += slashes + syntaxEscape[0].length;
          lineStart = false;
          continue;
        }
      }

      output += '\\'.repeat(slashes);
      index += slashes;
      lineStart = false;
      continue;
    }

    const ch = input[index];
    output += ch;
    index += 1;
    lineStart = ch === '\n' || (ch === '\r' && input[index] !== '\n');
  }

  return output;
}

/**
 * Removes orphan empty diagram headings and stale unavailability banners before re-attaching a diagram
 * or rendering a saved answer cleanly.
 */
export function cleanOrphanDiagramArtifacts(content: string): string {
  if (!content) return content;
  return content
    .replace(/\*\*Diagram Unavailable:\*\*[^\n]*(?:\n|$)/gi, '\n')
    .replace(/^#{1,6}\s*(?:Diagram Overview|Illustrative Diagram|Visual Diagram)\s*:?\s*$/gim, '')
    .replace(/^\*\*(?:Diagram Overview|Illustrative Diagram|Visual Diagram)\*\*\s*:?\s*$/gim, '')
    .replace(/^(?:Diagram Overview|Illustrative Diagram)\s*$/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
