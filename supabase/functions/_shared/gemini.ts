const EMBEDDING_MODEL = 'gemini-embedding-001';
const GENERATION_MODEL = 'gemini-2.5-flash';
const EMBEDDING_DIMENSIONS = 768;

function apiKey(): string {
  const key = Deno.env.get('GEMINI_API_KEY');
  if (!key) throw new Error('AI generation is not configured on the server.');
  return key;
}

export async function embedTexts(texts: string[], taskType: 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY') {
  if (!texts.length) return [];
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + EMBEDDING_MODEL + ':batchEmbedContents?key=' + apiKey();
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests: texts.map((text) => ({
      model: 'models/' + EMBEDDING_MODEL,
      content: { parts: [{ text }] },
      taskType,
      outputDimensionality: EMBEDDING_DIMENSIONS,
    })) }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error('Embedding request failed (' + response.status + ').');
  const embeddings = (payload.embeddings || []).map((item: { values?: number[] }) => item.values || []);
  if (embeddings.length !== texts.length || embeddings.some((values: number[]) => values.length !== EMBEDDING_DIMENSIONS)) {
    throw new Error('The embedding service returned an invalid response.');
  }
  return embeddings as number[][];
}

export async function generateJson(prompt: string, maxOutputTokens = 8192): Promise<Record<string, unknown>> {
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + GENERATION_MODEL + ':generateContent?key=' + apiKey();
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.2, maxOutputTokens },
    }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error('AI generation failed (' + response.status + ').');
  const text = payload.candidates?.[0]?.content?.parts?.map((part: { text?: string }) => part.text || '').join('').trim();
  if (!text) throw new Error('The AI service returned no generated content.');
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid response object.');
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error('The AI service returned malformed structured content. Please try again.');
  }
}

export const embeddingDimensions = EMBEDDING_DIMENSIONS;
