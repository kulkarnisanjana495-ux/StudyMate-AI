export const SEARCH_STOP_WORDS = new Set([
  'a', 'about', 'after', 'again', 'against', 'all', 'also', 'am', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'because',
  'been', 'before', 'being', 'between', 'both', 'but', 'by', 'can', 'could', 'did', 'do', 'does', 'doing', 'down', 'during',
  'each', 'few', 'for', 'from', 'further', 'give', 'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'him', 'his',
  'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself', 'just', 'me', 'more', 'most', 'my', 'myself', 'no', 'nor',
  'not', 'of', 'off', 'on', 'once', 'only', 'or', 'other', 'our', 'ours', 'out', 'over', 'own', 'same', 'she', 'should',
  'so', 'some', 'such', 'than', 'that', 'the', 'their', 'theirs', 'them', 'then', 'there', 'these', 'they', 'this', 'those',
  'through', 'to', 'too', 'under', 'until', 'up', 'very', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while',
  'who', 'whom', 'why', 'will', 'with', 'would', 'you', 'your', 'yours', 'define', 'describe', 'discuss', 'explain', 'list',
  'state', 'tell', 'show', 'different','marks','mark','neat','its','diagram','mention', 'write', 'question', 'pdf',
]);

function sourceExcerpt(content: string, answer: string): { excerpt: string; relevance: number } {
  const text = content.replace(/\s+/g, ' ').trim();
  const answerTerms = new Set(
    (answer.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
      .filter((term) => term.length >= 3 && !SEARCH_STOP_WORDS.has(term) && !['figure','page','diagram','illustration'].includes(term)),
  );
  const sentences: string[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/[.!?](?:["')\]]*)\s+/g)) {
    const start = match.index ?? 0;
    const whitespaceLength = match[0].match(/\s+$/)?.[0].length ?? 0;
    const end = start + match[0].length - whitespaceLength;
    const sentence = text.slice(cursor, end).trim();
    if (sentence) sentences.push(sentence);
    cursor = start + match[0].length;
  }
  const trailingText = text.slice(cursor).trim();
  if (trailingText) sentences.push(trailingText);
  const candidates = (sentences.length ? sentences : [text])
    .map((sentence, index) => ({
      sentence,
      index,
      relevance: new Set((sentence.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
        .filter((term) => answerTerms.has(term))).size,
    }))
    .sort((left, right) => right.relevance - left.relevance || left.index - right.index);
  const selected = candidates[0];
  if (!selected) return { excerpt: '', relevance: 0 };
  if (selected.sentence.length <= 220) {
    const isCompleteSentence = /[.!?]["')\]]*$/.test(selected.sentence);
    return {
      excerpt: isCompleteSentence ? selected.sentence : `${selected.sentence}…`,
      relevance: selected.relevance,
    };
  }
  if (selected.sentence.length <= 360 && /[.!?]["')\]]*$/.test(selected.sentence)) {
    return { excerpt: selected.sentence, relevance: selected.relevance };
  }
  const wordBoundary = selected.sentence.lastIndexOf(' ', 220);
  const end = wordBoundary > 0 ? wordBoundary : 220;
  return { excerpt: `${selected.sentence.slice(0, end).trimEnd()}…`, relevance: selected.relevance };
}

export function sourcePages(chunks: Array<{page_number:number;content:string}>, answer: string, diagramPage = 0) {
  const scored = chunks.map((chunk) => ({ chunk, snippet: sourceExcerpt(chunk.content, answer) }));
  const positive = scored.filter((item) => item.snippet.relevance > 0);
  const pool = positive;
  const maxRelevance = pool.reduce((m, item) => Math.max(m, item.snippet.relevance), 0);
  const threshold = positive.length > 0 ? Math.max(0.15, maxRelevance * 0.25) : 0;
  const filtered = pool.filter((item) => item.snippet.relevance >= threshold);
  const chosen = filtered.length > 0 ? filtered : pool.slice(0, Math.min(2, pool.length));
  const pages = new Map<number, { excerpt: string; relevance: number }>();
  for (const { chunk, snippet } of chosen) {
    const existing = pages.get(chunk.page_number);
    if (!existing || snippet.relevance > existing.relevance) pages.set(chunk.page_number, snippet);
  }
  if (diagramPage > 0 && !pages.has(diagramPage)) {
    pages.set(diagramPage, { excerpt: 'The original PDF figure on this page was visually reviewed.', relevance: 0 });
  }
  return Array.from(pages, ([page, source]) => ({ page, excerpt: source.excerpt })).sort((a, b) => a.page - b.page);
}

