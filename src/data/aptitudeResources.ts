import { APTITUDE_TOPICS } from './aptitudeSyllabus';

export interface AptitudeLearningResource {
  topicId: string;
  name: string;
  url: string;
  description: string;
}

// Direct topic pages verified from each provider's topic navigation/search result.
// Keep every destination attached to the syllabus topic it teaches.
export const APTITUDE_LEARNING_RESOURCES: AptitudeLearningResource[] = [
  { topicId: 'number-system', name: 'IndiaBIX · Problems on Numbers', url: 'https://www.indiabix.com/aptitude/problems-on-numbers/', description: 'Number properties, factors, remainders and solved aptitude questions.' },
  { topicId: 'hcf-lcm', name: 'IndiaBIX · HCF and LCM', url: 'https://www.indiabix.com/aptitude/problems-on-hcf-and-lcm/', description: 'H.C.F. and L.C.M. problems with worked solutions.' },
  { topicId: 'simplification', name: 'IndiaBIX · Simplification', url: 'https://www.indiabix.com/aptitude/simplification/', description: 'Order of operations and simplification exercises.' },
  { topicId: 'percentages', name: 'IndiaBIX · Percentage', url: 'https://www.indiabix.com/aptitude/percentage/', description: 'Percentage concepts, examples and practice questions.' },
  { topicId: 'profit-loss', name: 'IndiaBIX · Profit and Loss', url: 'https://www.indiabix.com/aptitude/profit-and-loss/', description: 'Profit, loss, selling price and cost price exercises.' },
  { topicId: 'simple-interest', name: 'IndiaBIX · Simple Interest', url: 'https://www.indiabix.com/aptitude/simple-interest/', description: 'Simple interest formulas and solved questions.' },
  { topicId: 'compound-interest', name: 'IndiaBIX · Compound Interest', url: 'https://www.indiabix.com/aptitude/compound-interest/', description: 'Compound interest examples and practice.' },
  { topicId: 'ratio-proportion', name: 'IndiaBIX · Ratio and Proportion', url: 'https://www.indiabix.com/aptitude/ratio-and-proportion/', description: 'Ratios, proportions and worked aptitude problems.' },
  { topicId: 'partnership', name: 'IndiaBIX · Partnership', url: 'https://www.indiabix.com/aptitude/partnership/', description: 'Capital-time profit sharing questions.' },
  { topicId: 'average', name: 'IndiaBIX · Average', url: 'https://www.indiabix.com/aptitude/average/', description: 'Averages with solved examples and exercises.' },
  { topicId: 'ages', name: 'IndiaBIX · Problems on Ages', url: 'https://www.indiabix.com/aptitude/problems-on-ages/', description: 'Age relationships translated into equations.' },
  { topicId: 'time-work', name: 'IndiaBIX · Time and Work', url: 'https://www.indiabix.com/aptitude/time-and-work/', description: 'Work-rate and combined-work questions.' },
  { topicId: 'pipes-cisterns', name: 'IndiaBIX · Pipes and Cistern', url: 'https://www.indiabix.com/aptitude/pipes-and-cistern/', description: 'Inlet, outlet and net-rate problems.' },
  { topicId: 'speed-distance', name: 'IndiaBIX · Time and Distance', url: 'https://www.indiabix.com/aptitude/time-and-distance/', description: 'Speed, time, distance and relative-motion exercises.' },
  { topicId: 'trains', name: 'IndiaBIX · Problems on Trains', url: 'https://www.indiabix.com/aptitude/problems-on-trains/', description: 'Train and platform problems with worked explanations.' },
  { topicId: 'boats-streams', name: 'IndiaBIX · Boats and Streams', url: 'https://www.indiabix.com/aptitude/boats-and-streams/', description: 'Upstream, downstream and still-water speed problems.' },
  { topicId: 'mixtures-alligation', name: 'IndiaBIX · Alligation or Mixture', url: 'https://www.indiabix.com/aptitude/alligation-or-mixture/', description: 'Mixture and alligation problems with solutions.' },
  { topicId: 'permutations-combinations', name: 'IndiaBIX · Permutation and Combination', url: 'https://www.indiabix.com/aptitude/permutation-and-combination/', description: 'Counting arrangements and selections.' },
  { topicId: 'probability', name: 'IndiaBIX · Probability', url: 'https://www.indiabix.com/aptitude/probability/', description: 'Probability concepts and solved questions.' },
  { topicId: 'progressions', name: 'GeeksforGeeks · Progressions', url: 'https://www.geeksforgeeks.org/maths/progressions-for-aptitude/', description: 'Arithmetic and geometric progressions for aptitude.' },
  { topicId: 'algebra', name: 'GeeksforGeeks · Algebra', url: 'https://www.geeksforgeeks.org/maths/algebra-aptitude-questions/', description: 'Algebra concepts and solved aptitude questions.' },
  { topicId: 'geometry-mensuration', name: 'GeeksforGeeks · Geometry', url: 'https://www.geeksforgeeks.org/maths/basic-geometry-formulas/', description: 'Geometry formulas and worked concepts.' },
  { topicId: 'geometry-mensuration', name: 'GeeksforGeeks · 2D Mensuration', url: 'https://www.geeksforgeeks.org/aptitude/2d-mensuration/', description: 'Perimeter and area questions for two-dimensional shapes.' },
  { topicId: 'geometry-mensuration', name: 'GeeksforGeeks · 3D Mensuration', url: 'https://www.geeksforgeeks.org/aptitude/3d-mensuration/', description: 'Surface area and volume questions for three-dimensional shapes.' },

  { topicId: 'number-series', name: 'IndiaBIX · Number Series', url: 'https://www.indiabix.com/logical-reasoning/number-series/', description: 'Number patterns with explanations and practice.' },
  { topicId: 'alphabet-series', name: 'IndiaBIX · Letter and Symbol Series', url: 'https://www.indiabix.com/logical-reasoning/letter-and-symbol-series/', description: 'Letter and symbol sequence questions.' },
  { topicId: 'coding-decoding', name: 'GeeksforGeeks · Coding-Decoding', url: 'https://www.geeksforgeeks.org/aptitude/reasoning-tricks-to-solve-coding-decoding/', description: 'Coding and decoding rules with reasoning examples.' },
  { topicId: 'blood-relations', name: 'IndiaBIX · Blood Relation Test', url: 'https://www.indiabix.com/verbal-reasoning/blood-relation-test/', description: 'Family-tree and coded-relation problems.' },
  { topicId: 'direction-sense', name: 'IndiaBIX · Direction Sense Test', url: 'https://www.indiabix.com/verbal-reasoning/direction-sense-test/', description: 'Direction, turns and distance reasoning problems.' },
  { topicId: 'seating-arrangements', name: 'IndiaBIX · Seating Arrangement', url: 'https://www.indiabix.com/verbal-reasoning/seating-arrangement/introduction', description: 'Introduction and solved linear and circular arrangements.' },
  { topicId: 'logical-puzzles', name: 'IndiaBIX · Logical Problems', url: 'https://www.indiabix.com/logical-reasoning/logical-problems/', description: 'Constraint-based logical problems with solutions.' },
  { topicId: 'logical-puzzles', name: 'IndiaBIX · Logical Games', url: 'https://www.indiabix.com/logical-reasoning/logical-games/', description: 'Passage-based logic games and exercises.' },
  { topicId: 'syllogisms', name: 'IndiaBIX · Syllogism', url: 'https://www.indiabix.com/verbal-reasoning/syllogism/', description: 'Statements, conclusions and syllogism practice.' },
  { topicId: 'analogy', name: 'IndiaBIX · Analogies', url: 'https://www.indiabix.com/logical-reasoning/analogies/', description: 'Identify relationships between pairs of terms.' },
  { topicId: 'classification', name: 'IndiaBIX · Verbal Classification', url: 'https://www.indiabix.com/logical-reasoning/verbal-classification/', description: 'Find the item that does not share the group rule.' },
  { topicId: 'ranking-ordering', name: 'GeeksforGeeks · Order and Ranking', url: 'https://www.geeksforgeeks.org/quizzes/order-and-ranking/', description: 'Ordering and rank-from-end placement questions.' },
  { topicId: 'statement-conclusions', name: 'IndiaBIX · Statement and Conclusion', url: 'https://www.indiabix.com/logical-reasoning/statement-and-conclusion/', description: 'Determine which conclusions follow from statements.' },
  { topicId: 'statement-assumptions', name: 'IndiaBIX · Statement and Assumption', url: 'https://www.indiabix.com/logical-reasoning/statement-and-assumption/', description: 'Identify assumptions required by an argument.' },
  { topicId: 'data-sufficiency', name: 'IndiaBIX · Data Sufficiency', url: 'https://www.indiabix.com/verbal-reasoning/data-sufficiency/', description: 'Decide whether statements provide enough information.' },
  { topicId: 'calendar', name: 'IndiaBIX · Calendar', url: 'https://www.indiabix.com/aptitude/calendar/', description: 'Calendar and day-of-week reasoning problems.' },
  { topicId: 'clock', name: 'IndiaBIX · Clock', url: 'https://www.indiabix.com/aptitude/clock/', description: 'Clock-hand angles and time-based reasoning.' },
  { topicId: 'non-verbal-reasoning', name: 'IndiaBIX · Non-verbal Series', url: 'https://www.indiabix.com/non-verbal-reasoning/series/', description: 'Figure sequences and visual pattern reasoning.' },

  { topicId: 'reading-comprehension', name: 'IndiaBIX · Comprehension', url: 'https://www.indiabix.com/verbal-ability/comprehension/', description: 'Reading passages with comprehension questions.' },
  { topicId: 'synonyms-antonyms', name: 'IndiaBIX · Synonyms', url: 'https://www.indiabix.com/verbal-ability/synonyms/', description: 'Word meanings and synonym exercises.' },
  { topicId: 'synonyms-antonyms', name: 'IndiaBIX · Antonyms', url: 'https://www.indiabix.com/verbal-ability/antonyms/', description: 'Opposite meanings and antonym exercises.' },
  { topicId: 'error-spotting', name: 'IndiaBIX · Spotting Errors', url: 'https://www.indiabix.com/verbal-ability/spotting-errors/', description: 'Find grammatical errors in sentences.' },
  { topicId: 'sentence-correction', name: 'IndiaBIX · Sentence Correction', url: 'https://www.indiabix.com/verbal-ability/sentence-correction/', description: 'Correct grammar and improve sentence construction.' },
  { topicId: 'fill-blanks', name: 'IndiaBIX · Selecting Words', url: 'https://www.indiabix.com/verbal-ability/selecting-words/', description: 'Choose words that complete sentences meaningfully.' },
  { topicId: 'para-jumbles', name: 'IndiaBIX · Ordering of Sentences', url: 'https://www.indiabix.com/verbal-ability/ordering-of-sentences/', description: 'Arrange sentences into a coherent paragraph.' },
  { topicId: 'para-jumbles', name: 'IndiaBIX · Paragraph Formation', url: 'https://www.indiabix.com/verbal-ability/paragraph-formation/', description: 'Practice ordering sentences and forming paragraphs.' },
  { topicId: 'sentence-completion', name: 'IndiaBIX · Completing Statements', url: 'https://www.indiabix.com/verbal-ability/completing-statements/', description: 'Complete statements using grammar and context.' },
  { topicId: 'one-word-substitution', name: 'IndiaBIX · One Word Substitutes', url: 'https://www.indiabix.com/verbal-ability/one-word-substitutes/', description: 'Choose a single word that matches a definition.' },
  { topicId: 'idioms-phrases', name: 'IndiaBIX · Idioms and Phrases', url: 'https://www.indiabix.com/verbal-ability/idioms-and-phrases/', description: 'Interpret common idioms and phrases in context.' },
  { topicId: 'vocabulary', name: 'GeeksforGeeks · Vocabulary for Aptitude Exams', url: 'https://www.geeksforgeeks.org/gre/vocabulary-for-cat-and-aptitude-related-exams/', description: 'Aptitude vocabulary with meanings and usage examples.' },
  { topicId: 'active-passive', name: 'IndiaBIX · Change of Voice', url: 'https://www.indiabix.com/verbal-ability/change-of-voice/', description: 'Active and passive voice rules and exercises.' },
  { topicId: 'direct-indirect', name: 'IndiaBIX · Change of Speech', url: 'https://www.indiabix.com/verbal-ability/change-of-speech/', description: 'Direct and indirect speech transformation exercises.' },
  { topicId: 'subject-verb-agreement', name: 'GeeksforGeeks · Subject-Verb Agreement', url: 'https://www.geeksforgeeks.org/english/subject-verb-agreement/', description: 'Agreement rules with examples and solved questions.' },
  { topicId: 'tenses', name: 'GeeksforGeeks · English Tenses', url: 'https://www.geeksforgeeks.org/english/english-tenses/', description: 'Tense forms, usage rules and examples.' },

  { topicId: 'tables', name: 'IndiaBIX · Table Charts', url: 'https://www.indiabix.com/data-interpretation/table-charts/', description: 'Interpret tabular data and solve related questions.' },
  { topicId: 'bar-graphs', name: 'IndiaBIX · Bar Charts', url: 'https://www.indiabix.com/data-interpretation/bar-charts/', description: 'Read and compare bar-chart data with explanations.' },
  { topicId: 'pie-charts', name: 'IndiaBIX · Pie Charts', url: 'https://www.indiabix.com/data-interpretation/pie-charts/', description: 'Interpret sector angles, proportions and totals.' },
  { topicId: 'line-graphs', name: 'IndiaBIX · Line Charts', url: 'https://www.indiabix.com/data-interpretation/line-charts/', description: 'Read trends and compare values in line charts.' },
  { topicId: 'caselets', name: 'AbhiPrep · Data Interpretation Caselets', url: 'https://www.abhiprep.com/data-interpretation/caselets', description: 'Paragraph-based data sets with worked solutions.' },
  { topicId: 'mixed-graphs', name: 'Unacademy · Mixed Graphs (Hindi)', url: 'https://unacademy.com/lesson/mixed-graphs-in-hindi/RQGKQS7M', description: 'A dedicated lesson on interpreting combined graph types; lesson language is Hindi.' },
  { topicId: 'data-comparison', name: 'Quescol · Comparative Data Interpretation', url: 'https://quescol.com/placement-preparation/quantitative-aptitude/data-interpretation/data-interpretation-comparative-di/', description: 'Compare entities and periods using a shared data set.' },
];

const resourcesByTopic = new Map<string, AptitudeLearningResource[]>();
for (const resource of APTITUDE_LEARNING_RESOURCES) {
  const resources = resourcesByTopic.get(resource.topicId) ?? [];
  resources.push(resource);
  resourcesByTopic.set(resource.topicId, resources);
}

export const APTITUDE_RESOURCE_BY_TOPIC = new Map(
  APTITUDE_TOPICS.map((topic) => [topic.id, resourcesByTopic.get(topic.id) ?? []]),
);
