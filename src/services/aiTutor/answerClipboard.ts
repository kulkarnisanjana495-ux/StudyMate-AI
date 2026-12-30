import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TutorSourceCitation } from '../../../supabase/functions/_shared/aiTutorEvidence';
import {
  upgradeAsciiDiagramsToStructuredMarkdown,
  type TutorMessageVisual,
} from '../../../supabase/functions/_shared/aiTutorVisuals';
import { decodeStructuredDiagramToken } from '../../../supabase/functions/_shared/aiTutorDiagram';
import { AssistantMarkdown } from './AssistantMarkdown';
import { normalizeTutorAnswerFormatting } from './answerFormatting';

export interface ClipboardCopyResult {
  ok: boolean;
  mode?: 'html_and_text' | 'plain_text';
  includeReferences?: boolean;
  error?: string;
}

export interface AnswerCopyFormats {
  plainText: string;
  html: string;
}

export interface AnswerClipboardFormatOptions {
  includeReferences?: boolean;
  sourceCitations?: TutorSourceCitation[];
  sourceVisuals?: TutorMessageVisual[];
}

function protectCodeAndMathSegments(text: string): {
  masked: string;
  restore: (value: string) => string;
} {
  const placeholders: string[] = [];
  const masked = text.replace(
    /```[\s\S]*?```|`+[^`\n]+?`+|\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(?<!\\)\$(?!\d+(?:[.,]\d+)?(?:\s|$))(?:\\.|[^$\\\n])+?(?<!\s)\$/g,
    (match) => {
      const token = `\u0000PROTECTED_${placeholders.length}\u0000`;
      placeholders.push(match);
      return token;
    },
  );
  return {
    masked,
    restore: (value: string) =>
      value.replace(/\u0000PROTECTED_(\d+)\u0000/g, (_, idx) => placeholders[Number(idx)] ?? ''),
  };
}

function parseCitationMarkerPages(innerText: string): number[] | null {
  const cleaned = innerText.trim();
  const explicitPrefixMatch = cleaned.match(
    /^(?:PDF\s*)?(?:p\.?|page|pages|pg\.?)\s*\d+(?:\s*[-–,;]\s*(?:(?:PDF\s*)?(?:p\.?|page|pages|pg\.?)\s*)?\d+)*$/i,
  );
  if (!explicitPrefixMatch) return null;

  const numbers = cleaned.match(/\d+/g);
  if (!numbers || numbers.length === 0) return null;
  const parsed = numbers.map((n) => Number.parseInt(n, 10));
  if (parsed.some((n) => !Number.isInteger(n) || n <= 0)) return null;
  return parsed;
}

/**
 * Strips only AI Tutor PDF citation markers (e.g. `(p45)`, `(p10, p11)`, `[PDF p. 3]`,
 * `[PDF Page 14]`, trailing `Source pages: ...`) while preserving code blocks, LaTeX/chemical
 * formulas, numbers, and educational page references that are part of prose content.
 */
export function stripTutorCitationsFromMarkdown(
  rawContent: string,
  sourcePages: number[] = [],
  sourceCitations: TutorSourceCitation[] = [],
): string {
  const normalized = normalizeTutorAnswerFormatting(rawContent).trim();
  if (!normalized) return '';

  const knownPages = new Set<number>();
  for (const p of sourcePages) {
    if (Number.isInteger(p) && p > 0) knownPages.add(p);
  }
  for (const citation of sourceCitations) {
    if (Number.isInteger(citation.page_number) && citation.page_number > 0) {
      knownPages.add(citation.page_number);
    }
    if (citation.printed_page && /^\d+$/.test(citation.printed_page)) {
      knownPages.add(Number.parseInt(citation.printed_page, 10));
    }
  }

  const withoutChunkIds = normalized
    .replace(/\(\s*c\d+\s*,\s*((?:p\.?|page)\s*\d+(?:\s*,\s*(?:p\.?|page)?\s*\d+)*)\s*\)/gi, '($1)')
    .replace(/\(\s*c\d+\s*\)/gi, '');
  const { masked, restore } = protectCodeAndMathSegments(withoutChunkIds);

  const shouldStripMarker = (inner: string, hasPdfTag: boolean): boolean => {
    const pages = parseCitationMarkerPages(inner);
    if (!pages) return false;
    if (knownPages.size > 0) {
      return pages.every((p) => knownPages.has(p));
    }
    // Without explicit source_pages metadata, only strip unambiguous AI Tutor tags like (p45) or [PDF p. 3]
    return hasPdfTag || /^p\.?\s*\d+(?:\s*[-–,;]\s*p\.?\s*\d+)*$/i.test(inner.trim());
  };

  const lines = masked.split('\n');
  const cleanedLines: string[] = [];

  for (const line of lines) {
    // Strip standalone trailing citation footer line if embedded inside answer markdown
    if (/^\s*(?:\*\*)?Source pages:(?:\*\*)?\s*\d+(?:\s*,\s*\d+)*\.?\s*$/i.test(line)) {
      continue;
    }

    // Preserve markdown formatting and indentation; remove only inline citation markers
    let updated = line.replace(
      /[ \t]*(\[(?:[^\[\]\n]+?)\]|\((?:[^()\n]+?)\))/g,
      (fullMatch, wrapped: string) => {
        const inner = wrapped.slice(1, -1);
        const hasPdfTag = /^\[?\s*PDF\s+/i.test(inner) || wrapped.startsWith('[');
        if (shouldStripMarker(inner, hasPdfTag)) {
          return '';
        }
        return fullMatch;
      },
    );

    // Tidy stray space left right before sentence punctuation after citation removal
    updated = updated.replace(/[ \t]+([.,;:!?])(?=\s|$)/g, '$1');
    // Preserve leading list indentation and Markdown trailing two-space hard line breaks
    const hadHardLineBreak = /[ \t]{2,}$/.test(updated) && Boolean(updated.trim());
    const leadingIndentMatch = updated.match(/^([ \t]*)(.*)$/);
    if (leadingIndentMatch) {
      const [, indent, rest] = leadingIndentMatch;
      updated = indent + rest.replace(/[ \t]{2,}/g, ' ').trimEnd() + (hadHardLineBreak ? '  ' : '');
    }
    cleanedLines.push(updated);
  }

  return restore(cleanedLines.join('\n')).replace(/\n{3,}/g, '\n\n').trim();
}

export function formatTutorAnswerForClipboard(
  rawContent: string,
  sourcePages: number[] = [],
  options: AnswerClipboardFormatOptions = {},
): AnswerCopyFormats {
  const includeReferences = options.includeReferences !== false;
  const validPages = [...new Set(sourcePages.filter((page) => Number.isInteger(page) && page > 0))].sort(
    (a, b) => a - b,
  );

  const rawPreparedMarkdown = includeReferences
    ? normalizeTutorAnswerFormatting(rawContent).trim()
    : stripTutorCitationsFromMarkdown(rawContent, validPages, options.sourceCitations);
  const normalizedMarkdown = upgradeAsciiDiagramsToStructuredMarkdown(rawPreparedMarkdown);

  const visualById = new Map((options.sourceVisuals || []).map((v) => [v.id, v]));
  const plainTextBody = normalizedMarkdown
    .replace(
      /^\[\[PDF_DIAGRAM:([a-zA-Z0-9_-]+)\]\]$/gm,
      (_m, id: string) => {
        const visual = visualById.get(id);
        if (!visual) return '';
        return includeReferences
          ? `[Original PDF Diagram — Page ${visual.page_number}: ${visual.title}]`
          : `[Original PDF Diagram: ${visual.title}]`;
      },
    )
    .replace(
      /^\[\[STRUCTURED_DIAGRAM:[A-Za-z0-9_-]+\]\]$/gm,
      (line: string) => {
        const spec = decodeStructuredDiagramToken(line);
        if (!spec) return '';
        const nodeList = spec.nodes.map((n) => n.label).join(' -> ');
        const tag = spec.not_from_pdf
          ? 'AI-Generated Illustration (Not from Uploaded PDF)'
          : 'Visual Diagram';
        return `[${tag}: ${spec.title}${nodeList ? ` — ${nodeList}` : ''}]`;
      },
    )
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const citationLine = includeReferences && validPages.length > 0 ? `Source pages: ${validPages.join(', ')}` : '';
  const plainText = citationLine ? `${plainTextBody}\n\n${citationLine}` : plainTextBody;

  const renderedBody = renderToStaticMarkup(
    React.createElement(AssistantMarkdown, {
      content: normalizedMarkdown,
    }),
  );
  const citationHtml = citationLine
    ? `<p style="margin-top:12px;font-size:12px;color:#64748b;"><strong>Source pages:</strong> ${validPages.join(', ')}</p>`
    : '';
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.6;">${renderedBody}${citationHtml}</div>`;

  return { plainText, html };
}

function isClipboardPermissionDenied(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as { name?: string; message?: string };
  return (
    err.name === 'NotAllowedError' ||
    err.name === 'SecurityError' ||
    /permission|denied|not allowed/i.test(err.message || '')
  );
}

export interface ClipboardApiAdapter {
  clipboard?: {
    write?: (items: ClipboardItem[]) => Promise<void>;
    writeText?: (text: string) => Promise<void>;
  };
  ClipboardItemCtor?: typeof ClipboardItem;
}

function isClipboardAdapter(
  value: AnswerClipboardFormatOptions | ClipboardApiAdapter | undefined,
): value is ClipboardApiAdapter {
  return Boolean(value && ('clipboard' in value || 'ClipboardItemCtor' in value));
}

export async function copyTutorAnswerToClipboard(
  rawContent: string,
  sourcePages: number[] = [],
  optionsOrAdapter?: AnswerClipboardFormatOptions | ClipboardApiAdapter,
  maybeAdapter?: ClipboardApiAdapter,
): Promise<ClipboardCopyResult> {
  const formatOptions: AnswerClipboardFormatOptions = isClipboardAdapter(optionsOrAdapter)
    ? {}
    : (optionsOrAdapter ?? {});
  const adapter: ClipboardApiAdapter | undefined = isClipboardAdapter(optionsOrAdapter)
    ? optionsOrAdapter
    : maybeAdapter;
  const includeReferences = formatOptions.includeReferences !== false;

  const { plainText, html } = formatTutorAnswerForClipboard(rawContent, sourcePages, formatOptions);
  if (!plainText) {
    return { ok: false, error: 'There is no answer content to copy.' };
  }

  const navClipboard =
    adapter?.clipboard ?? (typeof navigator !== 'undefined' ? navigator.clipboard : undefined);
  const ClipboardItemImpl =
    adapter?.ClipboardItemCtor ?? (typeof ClipboardItem !== 'undefined' ? ClipboardItem : undefined);

  if (navClipboard?.write && ClipboardItemImpl && typeof Blob !== 'undefined') {
    try {
      const item = new ClipboardItemImpl({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plainText], { type: 'text/plain' }),
      });
      await navClipboard.write([item]);
      return { ok: true, mode: 'html_and_text', includeReferences };
    } catch (error) {
      if (isClipboardPermissionDenied(error)) {
        return {
          ok: false,
          error: 'Clipboard permission was denied. Please allow clipboard access in your browser settings.',
        };
      }
      // Fall through to writeText for browsers where ClipboardItem HTML mime type is restricted
    }
  }

  if (navClipboard?.writeText) {
    try {
      await navClipboard.writeText(plainText);
      return { ok: true, mode: 'plain_text', includeReferences };
    } catch (error) {
      return {
        ok: false,
        error: isClipboardPermissionDenied(error)
          ? 'Clipboard permission was denied. Please allow clipboard access in your browser settings.'
          : 'Could not copy the answer automatically. Please select and copy the text manually.',
      };
    }
  }

  return {
    ok: false,
    error: 'Clipboard copying is unavailable in this browser context.',
  };
}

export async function copyTextLinkToClipboard(
  text: string,
  adapter?: Pick<ClipboardApiAdapter, 'clipboard'>,
): Promise<ClipboardCopyResult> {
  const navClipboard =
    adapter?.clipboard ?? (typeof navigator !== 'undefined' ? navigator.clipboard : undefined);
  if (navClipboard?.writeText) {
    try {
      await navClipboard.writeText(text);
      return { ok: true, mode: 'plain_text' };
    } catch (error) {
      return {
        ok: false,
        error: isClipboardPermissionDenied(error)
          ? 'Clipboard permission was denied. Please copy the link manually.'
          : 'Could not copy the link automatically. Please select and copy it manually.',
      };
    }
  }
  return { ok: false, error: 'Clipboard copying is unavailable in this browser.' };
}
