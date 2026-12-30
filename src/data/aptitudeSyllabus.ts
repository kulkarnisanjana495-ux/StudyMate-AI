import { quantitativeTopics } from './aptitudeGuides/quantitative';
import { reasoningTopics } from './aptitudeGuides/reasoning';
import { verbalTopics } from './aptitudeGuides/verbal';
import { dataInterpretationTopics } from './aptitudeGuides/dataInterpretation';
import type { AptitudeCategory, AptitudeTopic } from './aptitudeGuides/types';

export type { AptitudeCategory, AptitudeTopic } from './aptitudeGuides/types';

export const APTITUDE_CATEGORIES: AptitudeCategory[] = [
  { id: 'quantitative', name: 'Quantitative Aptitude', description: 'Build calculation speed by translating quantities into equations and checking units.', topics: quantitativeTopics },
  { id: 'reasoning', name: 'Logical Reasoning', description: 'Use explicit rules, diagrams and elimination rather than intuition alone.', topics: reasoningTopics },
  { id: 'verbal', name: 'Verbal Ability', description: 'Read for sentence structure, precise meaning and the relationship between ideas.', topics: verbalTopics },
  { id: 'data-interpretation', name: 'Data Interpretation', description: 'Turn chart labels and units into comparable quantities before calculating.', topics: dataInterpretationTopics },
];
export const APTITUDE_TOPICS = APTITUDE_CATEGORIES.flatMap((category) =>
  category.topics.map((topic) => ({ ...topic, categoryId: category.id, categoryName: category.name })),
);
export const APTITUDE_TOPIC_BY_ID = new Map<string, (typeof APTITUDE_TOPICS)[number]>(
  APTITUDE_TOPICS.map((topic) => [topic.id, topic]),
);
