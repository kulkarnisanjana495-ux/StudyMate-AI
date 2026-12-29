const ignoredHeading = /^(?:syllabus|contents|index|references?|bibliography|course objectives?|course outcomes?|department|semester|course code|text books?|reference books?)\b/i;
const unitPrefix = /^(?:unit|module|chapter|part|section)\s+(?:[ivxlcdm]+|\d+(?:\.\d+)*)\s*[:.)\-–—]?\s*/i;

const normalizeTopic = (value: string): string => value
  .replace(/^\s*(?:[-*•▪◦]|\d+(?:\.\d+)*[.)])\s*/, '')
  .replace(unitPrefix, '')
  .replace(/\s+/g, ' ')
  .replace(/^[\s:;,\-–—]+|[\s:;,\-–—]+$/g, '')
  .replace(/[.!?]+$/, '')
  .trim();

const isUsefulTopic = (topic: string): boolean => topic.length >= 4
  && topic.length <= 160
  && /[\p{L}]{3}/u.test(topic)
  && !ignoredHeading.test(topic)
  && !/^(?:page\s*)?\d+(?:\s+of\s+\d+)?$/i.test(topic);

export function extractStudyMaterialTopics(text: string): string[] {
  const lines = text.split(/\r?\n/).flatMap((line) => line.split(/\t|\s+\|\s+/));
  const structured: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const isListItem = /^\s*(?:[-*•▪◦]|\d+(?:\.\d+)*[.)])\s+/.test(line);
    const isUnitHeading = /^(?:unit|module|chapter|part|section)\s+(?:[ivxlcdm]+|\d+(?:\.\d+)*)\b/i.test(line);
    const isLabelledHeading = /^[A-Z][^:]{2,80}:\s+\S/.test(line);
    const isUppercaseHeading = line.length <= 100 && /[A-Z]{3}/.test(line) && line === line.toLocaleUpperCase();
    if (!isListItem && !isUnitHeading && !isLabelledHeading && !isUppercaseHeading) continue;

    const topic = normalizeTopic(line);
    if (isUsefulTopic(topic)) structured.push(topic);
  }

  const candidates = structured.length
    ? structured
    : lines.flatMap((line) => line.split(/[.;]\s+/))
      .map(normalizeTopic)
      .filter((topic) => isUsefulTopic(topic) && topic.split(/\s+/).length >= 2);

  const seen = new Set<string>();
  return candidates.filter((topic) => {
    const key = topic.toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 40);
}
