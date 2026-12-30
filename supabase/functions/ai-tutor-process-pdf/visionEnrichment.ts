import { normalizeTutorVisualType, type TutorVisualType } from '../_shared/aiTutorVisuals.ts';

export interface VisualEnrichmentInput {
  page_number: number;
  visual_index: number;
  mime_type: string;
  caption: string;
  surrounding_text: string;
  suggested_type: TutorVisualType;
  bytes: Uint8Array;
}

export interface VisualEnrichmentOutput {
  analyzed?: boolean;
  visual_type: TutorVisualType;
  title: string;
  description: string;
  ocr_text: string;
  is_decorative: boolean;
}

const DEFAULT_VISION_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash'];
const VISION_TIMEOUT_MS = 18_000;

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const chunk = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const sliced = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
        if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
          return sliced as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function fallbackVisualMetadata(input: VisualEnrichmentInput): VisualEnrichmentOutput {
  const cleanCaption = input.caption.replace(/\s+/g, ' ').trim();
  const cleanSurrounding = input.surrounding_text.replace(/\s+/g, ' ').trim().slice(0, 700);
  const figLineMatch =
    !cleanCaption && input.surrounding_text
      ? input.surrounding_text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find((line) =>
            /^(?:fig(?:ure)?\.?\s*\d+|diagram|flowchart|circuit|block diagram|architecture|chart|graph)\b/i.test(
              line,
            ),
          )
      : undefined;
  const headingLineMatch =
    !cleanCaption && !figLineMatch && input.surrounding_text
      ? input.surrounding_text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find((line) => line.length >= 4 && line.length <= 90 && !/^(?:page\s+\d+|\d+)$/i.test(line))
      : undefined;

  const title = cleanCaption
    ? cleanCaption.slice(0, 140)
    : figLineMatch
      ? figLineMatch.slice(0, 140)
      : input.suggested_type === 'scanned_page'
        ? `Scanned Page ${input.page_number}`
        : headingLineMatch
          ? `${headingLineMatch.slice(0, 110)} (Page ${input.page_number})`
          : `${input.suggested_type.charAt(0).toUpperCase() + input.suggested_type.slice(1)} on Page ${input.page_number}`;
  return {
    visual_type: input.suggested_type,
    title,
    description: cleanCaption || cleanSurrounding || `Visual content extracted from PDF page ${input.page_number}.`,
    ocr_text: cleanCaption || cleanSurrounding,
    is_decorative: false,
  };
}

export async function analyzeVisualWithGemini(
  input: VisualEnrichmentInput,
  options?: {
    geminiApiKey?: string | null;
    model?: string | null;
    fetcher?: typeof fetch;
  },
): Promise<VisualEnrichmentOutput> {
  const apiKey = options?.geminiApiKey?.trim();
  if (!apiKey) return fallbackVisualMetadata(input);

  const fetcher = options?.fetcher || fetch;
  const models = [options?.model?.trim(), ...DEFAULT_VISION_MODELS].filter(
    (value, index, array): value is string => Boolean(value) && array.indexOf(value) === index,
  );

  const prompt = [
    'You are analyzing an image/diagram extracted from a student study PDF.',
    `PDF Page: ${input.page_number}. Hint type: ${input.suggested_type}.`,
    input.caption ? `Nearby caption: ${input.caption}` : '',
    input.surrounding_text ? `Surrounding page context: ${input.surrounding_text.slice(0, 600)}` : '',
    'Inspect the image carefully and extract accurate study-retrieval metadata.',
    'Return strict JSON with keys:',
    '- "visual_type": one of "diagram", "flowchart", "circuit", "architecture", "chart", "table", "illustration", "equation", "scanned_page"',
    '- "title": short descriptive title (3-14 words) identifying what the diagram/figure shows',
    '- "description": clear 2-5 sentence explanation of every block, component, signal/data flow, axes/trends, or visual structure shown',
    '- "ocr_text": all legible text labels, component names, formulas, axis labels, or full readable text if it is a scanned page',
    '- "is_decorative": boolean (true ONLY if it is an empty border, decorative clipart, or generic header logo with zero educational content)',
  ]
    .filter(Boolean)
    .join('\n');

  const base64 = uint8ArrayToBase64(input.bytes);

  for (const model of models) {
    try {
      const response = await fetcher(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          signal: AbortSignal.timeout(VISION_TIMEOUT_MS),
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  { text: prompt },
                  {
                    inlineData: {
                      mimeType: input.mime_type,
                      data: base64,
                    },
                  },
                ],
              },
            ],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0.1,
              maxOutputTokens: 1200,
            },
          }),
        },
      );

      if (response.status === 429 || response.status === 413) break;
      if (!response.ok) continue;
      const payload = await response.json();
      const rawText = (payload as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      })?.candidates?.[0]?.content?.parts
        ?.map((part) => part.text || '')
        .join('')
        .trim();

      if (!rawText) continue;
      const parsed = parseJsonObject(rawText);
      if (!parsed) continue;

      const fallback = fallbackVisualMetadata(input);
      const visualType = normalizeTutorVisualType(parsed.visual_type, input.suggested_type);
      const title = typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title.trim().slice(0, 180)
        : fallback.title;
      const description = typeof parsed.description === 'string' && parsed.description.trim()
        ? parsed.description.trim().slice(0, 2400)
        : fallback.description;
      const ocrText = typeof parsed.ocr_text === 'string' && parsed.ocr_text.trim()
        ? parsed.ocr_text.trim().slice(0, 8000)
        : fallback.ocr_text;

      return {
        analyzed: true,
        visual_type: visualType,
        title,
        description,
        ocr_text: ocrText,
        is_decorative: parsed.is_decorative === true,
      };
    } catch {
      // Try next vision model or fall back to deterministic caption/context metadata
    }
  }

  return fallbackVisualMetadata(input);
}

export async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!items.length) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < items.length) {
        const index = cursor;
        cursor += 1;
        results[index] = await worker(items[index], index);
      }
    }),
  );

  return results;
}
