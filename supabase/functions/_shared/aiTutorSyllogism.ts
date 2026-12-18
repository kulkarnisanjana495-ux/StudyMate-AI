export type CategoricalQuantifier = 'all' | 'some' | 'no' | 'some_not';

export interface CategoricalProposition {
  quantifier: CategoricalQuantifier;
  subject: string;
  predicate: string;
}

export type SyllogismTruthValue =
  | 'definitely_true'
  | 'definitely_false'
  | 'cannot_be_determined'
  | 'inconsistent_premises';

const PROPOSITION_PATTERNS: Array<{ quantifier: CategoricalQuantifier; regex: RegExp }> = [
  {
    quantifier: 'some_not',
    regex: /^some\s+([a-z][a-z\s-]{0,40}?)\s+(?:are|is)\s+not\s+([a-z][a-z\s-]{0,40})$/i,
  },
  {
    quantifier: 'some_not',
    regex: /^some\s+([a-z][a-z\s-]{0,40}?)\s+(?:aren't|isn't)\s+([a-z][a-z\s-]{0,40})$/i,
  },
  {
    quantifier: 'all',
    regex: /^(?:all|every|each)\s+([a-z][a-z\s-]{0,40}?)\s+(?:are|is)\s+([a-z][a-z\s-]{0,40})$/i,
  },
  {
    quantifier: 'no',
    regex: /^no\s+([a-z][a-z\s-]{0,40}?)\s+(?:is|are)\s+([a-z][a-z\s-]{0,40})$/i,
  },
  {
    quantifier: 'some',
    regex: /^(?:some|a\s+few|many|most)\s+([a-z][a-z\s-]{0,40}?)\s+(?:are|is)\s+([a-z][a-z\s-]{0,40})$/i,
  },
];

function cleanTerm(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^(?:a|an|the)\s+/i, '')
    .replace(/[.?!,;:"']+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveCanonicalTerm(term: string, registry: Map<string, number>): number {
  const cleaned = cleanTerm(term);
  const existing = registry.get(cleaned);
  if (existing !== undefined) return existing;

  // Handle regular English singular/plural equivalence inside a single syllogism (e.g., "apple" vs "apples")
  for (const [known, idx] of registry.entries()) {
    if (
      known + 's' === cleaned ||
      cleaned + 's' === known ||
      known + 'es' === cleaned ||
      cleaned + 'es' === known
    ) {
      registry.set(cleaned, idx);
      return idx;
    }
  }

  const nextIdx = registry.size;
  registry.set(cleaned, nextIdx);
  return nextIdx;
}

export function parseCategoricalProposition(sentence: string): CategoricalProposition | null {
  const cleaned = sentence
    .replace(/^(?:statement|premise|conclusion)\s*(?:[ivx\d]+|[a-d])?\s*[:.)-]\s*/i, '')
    .replace(/[.?!;]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || /\bonly\b/i.test(cleaned)) return null;

  for (const entry of PROPOSITION_PATTERNS) {
    const match = cleaned.match(entry.regex);
    if (!match) continue;
    const subject = cleanTerm(match[1]);
    const predicate = cleanTerm(match[2]);
    if (!subject || !predicate || subject === predicate) return null;
    return {
      quantifier: entry.quantifier,
      subject,
      predicate,
    };
  }
  return null;
}

function regionMatchesUniversal(
  region: number,
  quantifier: 'all' | 'no',
  subjBit: number,
  predBit: number,
): boolean {
  const hasS = (region & (1 << subjBit)) !== 0;
  const hasP = (region & (1 << predBit)) !== 0;
  if (quantifier === 'all') return !(hasS && !hasP);
  return !(hasS && hasP);
}

function regionMatchesTarget(
  region: number,
  subjBit: number,
  predBit: number,
  positivePredicate: boolean,
): boolean {
  const hasS = (region & (1 << subjBit)) !== 0;
  const hasP = (region & (1 << predBit)) !== 0;
  return hasS && (positivePredicate ? hasP : !hasP);
}

/**
 * Evaluates a categorical conclusion strictly from the given premises across all
 * valid Venn set-diagram models, treating all premises as true regardless of real-world facts.
 */
export function evaluateCategoricalSyllogism(
  premises: CategoricalProposition[],
  conclusion: CategoricalProposition,
): SyllogismTruthValue {
  const terms = new Map<string, number>();
  const encodedPremises = premises.map((p) => ({
    quantifier: p.quantifier,
    s: resolveCanonicalTerm(p.subject, terms),
    p: resolveCanonicalTerm(p.predicate, terms),
  }));
  const cSubj = resolveCanonicalTerm(conclusion.subject, terms);
  const cPred = resolveCanonicalTerm(conclusion.predicate, terms);

  if (terms.size > 5) return 'cannot_be_determined';
  const regionCount = 1 << terms.size;

  const allowedRegions: number[] = [];
  for (let region = 0; region < regionCount; region += 1) {
    let valid = true;
    for (const prem of encodedPremises) {
      if (prem.quantifier === 'all' || prem.quantifier === 'no') {
        if (!regionMatchesUniversal(region, prem.quantifier, prem.s, prem.p)) {
          valid = false;
          break;
        }
      }
    }
    if (valid) allowedRegions.push(region);
  }

  // Required non-empty constraint sets (existential premises + standard non-empty term convention)
  const requiredNonEmptySets: number[][] = [];
  for (let bit = 0; bit < terms.size; bit += 1) {
    const bitRegions = allowedRegions.filter((r) => (r & (1 << bit)) !== 0);
    if (bitRegions.length === 0) return 'inconsistent_premises';
    requiredNonEmptySets.push(bitRegions);
  }
  for (const prem of encodedPremises) {
    if (prem.quantifier === 'some' || prem.quantifier === 'some_not') {
      const witnessRegions = allowedRegions.filter((r) =>
        regionMatchesTarget(r, prem.s, prem.p, prem.quantifier === 'some'),
      );
      if (witnessRegions.length === 0) return 'inconsistent_premises';
      requiredNonEmptySets.push(witnessRegions);
    }
  }

  const isTargetAlwaysPopulated = (targetSet: Set<number>): boolean =>
    requiredNonEmptySets.some((constraintRegions) =>
      constraintRegions.every((r) => targetSet.has(r)),
    );

  if (conclusion.quantifier === 'all' || conclusion.quantifier === 'no') {
    const forbiddenRegions = new Set(
      allowedRegions.filter((r) =>
        regionMatchesTarget(r, cSubj, cPred, conclusion.quantifier === 'no'),
      ),
    );
    if (forbiddenRegions.size === 0) return 'definitely_true';
    if (isTargetAlwaysPopulated(forbiddenRegions)) return 'definitely_false';
    return 'cannot_be_determined';
  }

  const requiredTargetRegions = new Set(
    allowedRegions.filter((r) =>
      regionMatchesTarget(r, cSubj, cPred, conclusion.quantifier === 'some'),
    ),
  );
  if (requiredTargetRegions.size === 0) return 'definitely_false';
  if (isTargetAlwaysPopulated(requiredTargetRegions)) return 'definitely_true';
  return 'cannot_be_determined';
}

function classifyTruthOption(optionText: string): SyllogismTruthValue | null {
  const lower = optionText.toLowerCase().trim();
  if (
    /\bdefinitely\s+true\b|\bmust\s+be\s+true\b|\balways\s+true\b|\bfollows\s+definitely\b/.test(lower) ||
    /^(?:true|follows|valid)$/.test(lower)
  ) {
    return 'definitely_true';
  }
  if (
    /\bdefinitely\s+false\b|\bmust\s+be\s+false\b|\bimpossible\b|\bcannot\s+be\s+true\b/.test(lower) ||
    /^(?:false|does\s+not\s+follow|invalid)$/.test(lower)
  ) {
    return 'definitely_false';
  }
  if (/\bcannot\s+be\s+determined\b|\bcan't\s+be\s+determined\b|\buncertain\b|\bmay\s+or\s+may\s+not\b|\bpossibly\s+true\b/.test(lower)) {
    return 'cannot_be_determined';
  }
  return null;
}

/**
 * Checks categorical syllogism MCQs of the form:
 * Statements/Premises + single Conclusion evaluated as Definitely true / Definitely false / Cannot be determined,
 * returning an inconsistency note if the marked `correct_index` violates formal syllogistic logic.
 */
export function verifySyllogismMcqConsistency(
  question: string,
  options: [string, string, string, string],
  correctIndex: number,
): { valid: boolean; reason?: string } {
  const hasSyllogismCues = /\b(?:statements?|premises?|conclusions?|therefore|hence|thus)\b/i.test(question);
  if (!hasSyllogismCues) return { valid: true };

  // Only attempt deterministic verification when options include truth-value classifications
  const optionTruths = options.map((opt) => classifyTruthOption(opt));
  const selectedTruth = optionTruths[correctIndex];
  if (!selectedTruth || optionTruths.filter(Boolean).length < 2) {
    return { valid: true };
  }

  const normalizedLines = question
    .replace(/\bStatements?\s*:/gi, '\n')
    .replace(/\bPremises?\s*:/gi, '\n')
    .replace(/\bConclusions?\s*:/gi, '\nConclusion: ')
    .replace(/\b(?:Therefore|Hence|Thus|Consequently),?\s+/gi, '\nConclusion: ')
    .split(/\n+|(?<=[.;])\s+/)
    .map((line) => line.trim())
    .filter(Boolean);

  const premises: CategoricalProposition[] = [];
  let conclusion: CategoricalProposition | null = null;
  let reachedConclusion = false;

  for (const segment of normalizedLines) {
    if (/^conclusion\s*:/i.test(segment)) {
      reachedConclusion = true;
    }
    const parsed = parseCategoricalProposition(segment);
    if (!parsed) continue;
    if (reachedConclusion) {
      if (conclusion) {
        // Multi-conclusion item: skip automated single-conclusion check
        return { valid: true };
      }
      conclusion = parsed;
    } else {
      premises.push(parsed);
    }
  }

  if (premises.length < 2 || !conclusion) {
    return { valid: true };
  }

  const expectedTruth = evaluateCategoricalSyllogism(premises, conclusion);
  if (expectedTruth === 'inconsistent_premises') {
    return { valid: true };
  }

  if (expectedTruth !== selectedTruth && optionTruths.includes(expectedTruth)) {
    return {
      valid: false,
      reason: `Formal syllogism error: given premises "${premises.map((p) => `${p.quantifier}(${p.subject},${p.predicate})`).join('; ')}", conclusion "${conclusion.quantifier}(${conclusion.subject},${conclusion.predicate})" is ${expectedTruth.replace(/_/g, ' ')}, not ${selectedTruth.replace(/_/g, ' ')}.`,
    };
  }

  return { valid: true };
}
