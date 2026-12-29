import {
  normalizeDiagramNodeId,
  type DiagramConnectionFlowType,
  type DiagramElementType,
  type StructuredDiagramEdge,
  type StructuredDiagramLayout,
  type StructuredDiagramNode,
  type StructuredDiagramRendererMetadata,
  type StructuredDiagramType,
  type StructuredTutorDiagramSpec,
} from './aiTutorDiagram.ts';
import {
  AUTO_REPAIRED_DIAGRAM_ISSUE_CODES,
  crossCheckExplanationAndDiagram,
  isAbstractNonEntityNodeLabel,
  isTermSemanticallyCoveredByDiagram,
  normalizeCanonicalEquipmentKey,
  understandDiagramRequest,
  validateAndRepairDiagram,
  type DiagramValidationIssue,
} from './aiTutorDiagramValidation.ts';

export interface DiagramPlanComponent {
  id: string;
  label: string;
  element_type?: DiagramElementType;
  role_in_answer?: string;
  role: 'essential' | 'supporting' | 'annotation';
  subsystem: string;
}

export interface DiagramPlanRelationship {
  from: string;
  to: string;
  represents?: string;
  flow_type?: DiagramConnectionFlowType;
  direction: 'unidirectional' | 'bidirectional' | 'feedback';
  meaning: string;
  label: string;
  condition?: string;
}

export interface DiagramPlanDecisionPoint {
  condition: string;
  true_branch: string;
  false_branch: string;
}

export interface DiagramPlan {
  question_intent: string;
  diagram_type: StructuredDiagramType;
  main_concept: string;
  essential_components: DiagramPlanComponent[];
  supporting_components: DiagramPlanComponent[];
  process_stages: string[];
  inputs_outputs: {
    inputs: string[];
    outputs: string[];
  };
  relationships: DiagramPlanRelationship[];
  independent_subsystems: string[];
  parallel_paths: string[];
  branching_and_feedback: string[];
  decision_points: DiagramPlanDecisionPoint[];
  labels_annotations: string[];
  recommended_layout: StructuredDiagramLayout;
  source_limitations: string[];
}

export interface DiagramPlanCompletenessResult {
  complete: boolean;
  errors: string[];
  warnings: string[];
}

export interface IndependentValidationChecklist {
  answers_original_question: boolean;
  all_essential_components_present: boolean;
  relationships_technically_correct: boolean;
  arrows_correct_direction: boolean;
  process_sequence_correct: boolean;
  independent_systems_separated: boolean;
  important_steps_present: boolean;
  agrees_with_written_explanation: boolean;
  clear_for_student_study: boolean;
}

export interface IndependentDiagramValidationReport {
  passed: boolean;
  criticalErrors: DiagramValidationIssue[];
  recoverableErrors: DiagramValidationIssue[];
  missingSupplementary: string[];
  warnings: DiagramValidationIssue[];
  revisionGuidance: string[];
  checklist: IndependentValidationChecklist;
  missingFromAnswer: string[];
  missingFromPlan: string[];
  limitations: string[];
}

export const DIAGRAM_PLAN_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'question_intent',
    'diagram_type',
    'main_concept',
    'essential_components',
    'supporting_components',
    'process_stages',
    'inputs_outputs',
    'relationships',
    'independent_subsystems',
    'parallel_paths',
    'branching_and_feedback',
    'decision_points',
    'labels_annotations',
    'recommended_layout',
    'source_limitations',
  ],
  properties: {
    question_intent: { type: 'string', minLength: 1 },
    diagram_type: {
      type: 'string',
      enum: [
        'engineering_block',
        'flowchart',
        'circuit',
        'architecture',
        'er_diagram',
        'biological',
        'uml',
        'process',
        'layered',
        'concept',
      ],
    },
    main_concept: { type: 'string', minLength: 1 },
    essential_components: {
      type: 'array',
      minItems: 2,
      maxItems: 16,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'label', 'element_type', 'role_in_answer', 'role', 'subsystem'],
        properties: {
          id: { type: 'string', minLength: 1 },
          label: { type: 'string', minLength: 1 },
          element_type: {
            type: 'string',
            enum: ['component', 'process', 'decision', 'input', 'output', 'concept', 'annotation'],
          },
          role_in_answer: { type: 'string', minLength: 1 },
          role: { type: 'string', enum: ['essential', 'supporting', 'annotation'] },
          subsystem: { type: 'string', minLength: 1 },
        },
      },
    },
    supporting_components: {
      type: 'array',
      maxItems: 10,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'label', 'element_type', 'role_in_answer', 'role', 'subsystem'],
        properties: {
          id: { type: 'string', minLength: 1 },
          label: { type: 'string', minLength: 1 },
          element_type: {
            type: 'string',
            enum: ['component', 'process', 'decision', 'input', 'output', 'concept', 'annotation'],
          },
          role_in_answer: { type: 'string', minLength: 1 },
          role: { type: 'string', enum: ['essential', 'supporting', 'annotation'] },
          subsystem: { type: 'string', minLength: 1 },
        },
      },
    },
    process_stages: {
      type: 'array',
      items: { type: 'string', minLength: 1 },
    },
    inputs_outputs: {
      type: 'object',
      additionalProperties: false,
      required: ['inputs', 'outputs'],
      properties: {
        inputs: { type: 'array', items: { type: 'string' } },
        outputs: { type: 'array', items: { type: 'string' } },
      },
    },
    relationships: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['from', 'to', 'represents', 'flow_type', 'direction', 'meaning', 'label'],
        properties: {
          from: { type: 'string', minLength: 1 },
          to: { type: 'string', minLength: 1 },
          represents: { type: 'string', minLength: 1 },
          flow_type: {
            type: 'string',
            enum: ['material', 'energy', 'information', 'control', 'dependency', 'sequence'],
          },
          direction: { type: 'string', enum: ['unidirectional', 'bidirectional', 'feedback'] },
          meaning: { type: 'string', minLength: 1 },
          label: { type: 'string', minLength: 1 },
        },
      },
    },
    independent_subsystems: {
      type: 'array',
      items: { type: 'string' },
    },
    parallel_paths: {
      type: 'array',
      items: { type: 'string' },
    },
    branching_and_feedback: {
      type: 'array',
      items: { type: 'string' },
    },
    decision_points: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['condition', 'true_branch', 'false_branch'],
        properties: {
          condition: { type: 'string', minLength: 1 },
          true_branch: { type: 'string', minLength: 1 },
          false_branch: { type: 'string', minLength: 1 },
        },
      },
    },
    labels_annotations: {
      type: 'array',
      items: { type: 'string' },
    },
    recommended_layout: {
      type: 'string',
      enum: ['horizontal', 'vertical', 'cycle', 'layered'],
    },
    source_limitations: {
      type: 'array',
      items: { type: 'string' },
    },
  },
} as const;

const VALID_PLAN_TYPES = new Set<StructuredDiagramType>([
  'engineering_block',
  'flowchart',
  'circuit',
  'architecture',
  'er_diagram',
  'biological',
  'uml',
  'process',
  'layered',
  'concept',
]);

const VALID_PLAN_LAYOUTS = new Set<StructuredDiagramLayout>([
  'horizontal',
  'vertical',
  'cycle',
  'layered',
]);

function cleanPlanText(raw: unknown, maxLen = 140): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function slugId(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  return cleaned || fallback;
}

function toStringArray(raw: unknown, limit = 16): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => cleanPlanText(item, 140))
    .filter(Boolean)
    .slice(0, limit);
}

export function buildDiagramPlanningPromptComponents(input: {
  question: string;
  hasPdf: boolean;
  pageNumbers: number[];
  writtenAnswer?: string;
  printedPageMap?: Record<number, string>;
  validationFeedback?: string[];
}) {
  const analysis = understandDiagramRequest(input.question, input.writtenAnswer || '');
  const systemInstructions = [
    'You are performing an explicit ACADEMIC DIAGRAM PLANNING stage BEFORE any diagram JSON or boxes are drawn.',
    `Detected Subject Domain: ${analysis.domain} | Expected Diagram Type: ${analysis.diagramType} | Recommended Layout: ${analysis.layout}.`,
    'Plan EVERY essential component, subsystem, process stage, input/output, directional relationship, parallel operation, feedback return loop, and decision condition required so an exam student gets a complete, technically accurate diagram.',
    'Do NOT omit critical transducers or core subsystems (e.g., Cooling/Condenser paths, Magnetic Core in a transformer, all 7 OSI layers, Control Unit & ALU & Memory & I/O in a computer block diagram, Charge Controller/Battery/Inverter in solar power, or Yes/No decision branches in a flowchart).',
    'Do NOT add irrelevant clutter just to pad the diagram. Clearly separate essential vs supporting components and identify independent subsystems.',
    input.hasPdf
      ? 'Preserve exact PDF textbook terminology, component names, process order, and label conventions from the excerpts. Record any unclear or unsupported connections in "source_limitations" instead of inventing facts.'
      : 'Plan from reliable, accurate academic/textbook subject principles.',
  ].join('\n\n');

  const metadataHeader = [
    `Domain Accuracy Principles:\n- ${analysis.principles.join('\n- ')}`,
    input.validationFeedback && input.validationFeedback.length > 0
      ? `Address ALL planning/completeness issues identified in the prior check:\n- ${input.validationFeedback.join('\n- ')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const answerContract =
    'Use the question and supplied sources to identify essentials. Respect the answer without requiring identical detail. Give relevant supplementary components a concrete role and relationship. Use labels_annotations for decoration. ' +
    'Return STRICT JSON matching the tutor_diagram_plan schema: ' +
    '{"question_intent":string,"diagram_type":string,"main_concept":string,' +
    '"essential_components":[{"id":string,"label":string,"element_type":"component"|"process"|"decision"|"input"|"output"|"concept"|"annotation","role_in_answer":string,"role":"essential","subsystem":string}],' +
    '"supporting_components":[{"id":string,"label":string,"element_type":"component"|"process"|"decision"|"input"|"output"|"concept"|"annotation","role_in_answer":string,"role":"supporting"|"annotation","subsystem":string}],' +
    '"process_stages":[string],"inputs_outputs":{"inputs":[string],"outputs":[string]},' +
    '"relationships":[{"from":string,"to":string,"represents":string,"flow_type":"material"|"energy"|"information"|"control"|"dependency"|"sequence","direction":"unidirectional"|"bidirectional"|"feedback","meaning":string,"label":string}],' +
    '"independent_subsystems":[string],"parallel_paths":[string],"branching_and_feedback":[string],' +
    '"decision_points":[{"condition":string,"true_branch":string,"false_branch":string}],' +
    '"labels_annotations":[string],"recommended_layout":"horizontal"|"vertical"|"cycle"|"layered","source_limitations":[string]}.';

  return {
    systemInstructions,
    metadataHeader,
    visualGuidance: '',
    pageCitationRule: input.hasPdf
      ? `Ground terminology and sequence in supplied PDF pages: ${input.pageNumbers.join(', ') || 'none'}.`
      : '',
    answerContract,
    printedPageMap: input.printedPageMap,
    visualCatalog: '',
    compactVisualCatalog: '',
    responseSchema: {
      name: 'tutor_diagram_plan',
      schema: DIAGRAM_PLAN_JSON_SCHEMA as unknown as Record<string, unknown>,
    },
  };
}

export function buildDiagramPlanningPrompt(input: {
  question: string;
  hasPdf: boolean;
  excerpts?: string;
  pageNumbers: number[];
  writtenAnswer?: string;
  printedPageMap?: Record<number, string>;
  validationFeedback?: string[];
}): string {
  const parts = buildDiagramPlanningPromptComponents(input);
  return [
    parts.systemInstructions,
    parts.metadataHeader,
    parts.pageCitationRule,
    parts.answerContract,
    `Student Question: ${input.question}`,
    input.writtenAnswer
      ? `Complete Final Written Answer (consistency context):\n${input.writtenAnswer}`
      : '',
    input.hasPdf && input.excerpts ? `PDF Excerpts:\n${input.excerpts}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function parseAndValidateDiagramPlan(
  raw: unknown,
  question: string,
): { plan: DiagramPlan | null; completeness: DiagramPlanCompletenessResult } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      plan: null,
      completeness: { complete: false, errors: ['Diagram plan response must be a JSON object.'], warnings: [] },
    };
  }

  const root = raw as Record<string, unknown>;
  const src =
    root.diagram_plan && typeof root.diagram_plan === 'object' && !Array.isArray(root.diagram_plan)
      ? (root.diagram_plan as Record<string, unknown>)
      : root.plan && typeof root.plan === 'object' && !Array.isArray(root.plan)
        ? (root.plan as Record<string, unknown>)
        : root;

  const fallbackAnalysis = understandDiagramRequest(question);

  const validElementTypes = new Set<DiagramElementType>([
    'component',
    'process',
    'decision',
    'input',
    'output',
    'concept',
    'annotation',
  ]);
  const validFlowTypes = new Set<DiagramConnectionFlowType>([
    'material',
    'energy',
    'information',
    'control',
    'dependency',
    'sequence',
  ]);

  const normalizeComponentList = (
    list: unknown,
    defaultRole: 'essential' | 'supporting' | 'annotation',
  ): DiagramPlanComponent[] => {
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const out: DiagramPlanComponent[] = [];
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const label = cleanPlanText(rec.label ?? rec.name, 72);
      if (!label) continue;
      const id = slugId(rec.id ?? label, `comp_${i + 1}`);
      if (seen.has(id)) continue;
      seen.add(id);
      const roleRaw = cleanPlanText(rec.role, 24).toLowerCase();
      const role =
        roleRaw === 'supporting' || roleRaw === 'annotation' || roleRaw === 'essential'
          ? roleRaw
          : defaultRole;
      const elemRaw = cleanPlanText(rec.element_type, 24).toLowerCase() as DiagramElementType;
      const element_type: DiagramElementType = validElementTypes.has(elemRaw) ? elemRaw : 'component';
      const role_in_answer = cleanPlanText(rec.role_in_answer, 120) || label;
      const subsystem = slugId(rec.subsystem ?? rec.group, 'main');
      out.push({ id, label, element_type, role_in_answer, role, subsystem });
    }
    return out;
  };

  const essential = normalizeComponentList(src.essential_components, 'essential');
  const supporting = normalizeComponentList(src.supporting_components, 'supporting');
  const allComponents = [...essential, ...supporting];
  const compIds = new Set(allComponents.map((c) => c.id));
  const compByLabel = new Map<string, string>();
  for (const c of allComponents) {
    compByLabel.set(c.label.toLowerCase(), c.id);
    const canon = normalizeCanonicalEquipmentKey(c.label);
    if (canon) compByLabel.set(canon, c.id);
  }

  const resolveEndpoint = (rawVal: unknown): string => {
    const clean = cleanPlanText(rawVal, 72);
    if (!clean) return '';
    const directId = slugId(clean, '');
    if (compIds.has(clean)) return clean;
    if (directId && compIds.has(directId)) return directId;
    const byLower = compByLabel.get(clean.toLowerCase());
    if (byLower) return byLower;
    const byCanon = compByLabel.get(normalizeCanonicalEquipmentKey(clean));
    return byCanon || directId || clean;
  };

  const relationships: DiagramPlanRelationship[] = [];
  if (Array.isArray(src.relationships)) {
    for (const item of src.relationships) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const from = resolveEndpoint(rec.from ?? rec.source);
      const to = resolveEndpoint(rec.to ?? rec.target);
      const label = cleanPlanText(rec.label, 64);
      const meaning = cleanPlanText(rec.meaning ?? rec.description ?? label, 120) || label;
      const dirRaw = cleanPlanText(rec.direction, 24).toLowerCase();
      const direction: DiagramPlanRelationship['direction'] =
        dirRaw === 'bidirectional' || dirRaw === 'feedback' ? dirRaw : 'unidirectional';
      const flowRaw = cleanPlanText(rec.flow_type, 24).toLowerCase() as DiagramConnectionFlowType;
      const flow_type: DiagramConnectionFlowType = validFlowTypes.has(flowRaw)
        ? flowRaw
        : direction === 'feedback'
          ? 'control'
          : 'sequence';
      const represents = cleanPlanText(rec.represents, 100) || meaning;
      const condition = cleanPlanText(rec.condition, 64);
      if (from && to && (label || meaning)) {
        relationships.push({
          from,
          to,
          represents,
          flow_type,
          direction,
          meaning: meaning || label,
          label: label || meaning.slice(0, 48),
          ...(condition ? { condition } : {}),
        });
      }
    }
  }

  const rawDiagramType = cleanPlanText(src.diagram_type, 32).toLowerCase() as StructuredDiagramType;
  const diagramType = VALID_PLAN_TYPES.has(rawDiagramType) ? rawDiagramType : fallbackAnalysis.diagramType;
  const rawLayout = cleanPlanText(src.recommended_layout ?? src.layout, 24).toLowerCase() as StructuredDiagramLayout;
  const recommendedLayout = VALID_PLAN_LAYOUTS.has(rawLayout) ? rawLayout : fallbackAnalysis.layout;

  const inputsOutputsRaw =
    src.inputs_outputs && typeof src.inputs_outputs === 'object' && !Array.isArray(src.inputs_outputs)
      ? (src.inputs_outputs as Record<string, unknown>)
      : {};

  const decisionPoints: DiagramPlanDecisionPoint[] = Array.isArray(src.decision_points)
    ? src.decision_points
        .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object' && !Array.isArray(d)))
        .map((d) => ({
          condition: cleanPlanText(d.condition, 80),
          true_branch: cleanPlanText(d.true_branch, 80),
          false_branch: cleanPlanText(d.false_branch, 80),
        }))
        .filter((d) => d.condition && d.true_branch && d.false_branch)
    : [];

  const plan: DiagramPlan = {
    question_intent: cleanPlanText(src.question_intent, 180) || question.trim(),
    diagram_type: diagramType,
    main_concept: cleanPlanText(src.main_concept, 100) || fallbackAnalysis.domain,
    essential_components: essential,
    supporting_components: supporting,
    process_stages: toStringArray(src.process_stages, 12),
    inputs_outputs: {
      inputs: toStringArray(inputsOutputsRaw.inputs, 6),
      outputs: toStringArray(inputsOutputsRaw.outputs, 6),
    },
    relationships,
    independent_subsystems: toStringArray(src.independent_subsystems, 8),
    parallel_paths: toStringArray(src.parallel_paths, 8),
    branching_and_feedback: toStringArray(src.branching_and_feedback, 8),
    decision_points: decisionPoints,
    labels_annotations: toStringArray(src.labels_annotations, 12),
    recommended_layout: recommendedLayout,
    source_limitations: toStringArray(src.source_limitations, 6),
  };

  const completeness = assessPlanCompleteness(plan, question);
  return { plan, completeness };
}

export function assessPlanCompleteness(
  plan: DiagramPlan,
  question: string,
): DiagramPlanCompletenessResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (plan.essential_components.length < 2) {
    errors.push('Diagram plan must identify at least 2 essential components or concrete states.');
  }
  if (plan.relationships.length < 1) {
    errors.push('Diagram plan must define explicit directional relationships between components.');
  }

  const allIds = new Set([
    ...plan.essential_components.map((c) => c.id),
    ...plan.supporting_components.map((c) => c.id),
  ]);
  for (const rel of plan.relationships) {
    if (!allIds.has(rel.from) || !allIds.has(rel.to)) {
      errors.push(`Planned relationship "${rel.from} -> ${rel.to}" references an undeclared component.`);
    }
  }

  for (const comp of plan.essential_components) {
    const abs = isAbstractNonEntityNodeLabel(comp.label, plan.diagram_type);
    if (abs.isAbstract) {
      errors.push(`Planned essential component "${comp.label}" is abstract: ${abs.reason}`);
    }
  }

  const qLower = question.toLowerCase();
  if (
    (plan.diagram_type === 'flowchart' || /\bflowchart\b/.test(qLower)) &&
    /\b(?:largest|greatest|maximum|smallest|compare|if|even|odd|leap|grade|prime)\b/.test(qLower) &&
    plan.decision_points.length === 0
  ) {
    errors.push('Flowchart question involves conditional logic and requires at least one explicit decision point with true/false branches.');
  }

  if (/\bosi\b/.test(qLower) && plan.essential_components.length < 7) {
    errors.push('OSI model diagram plan must include all 7 OSI layers.');
  }

  if (plan.independent_subsystems.length === 0 && /\b(?:power\s+plant|hydroelectric|thermal|transformer|computer)\b/.test(qLower)) {
    warnings.push('Clarify distinct subsystems so fluid, mechanical, and electrical paths remain separated.');
  }

  return {
    complete: errors.length === 0,
    errors,
    warnings,
  };
}

/**
 * Deterministic fallback plan builder when an explicit LLM planning call was not
 * supplied (e.g., direct single-call mocks or lightweight diagram checks).
 */
export function synthesizeDiagramPlanFromContext(input: {
  question: string;
  answerText?: string;
  spec?: Pick<StructuredTutorDiagramSpec, 'nodes' | 'edges' | 'title' | 'diagram_type' | 'layout'> | null;
}): DiagramPlan {
  const analysis = understandDiagramRequest(input.question, input.answerText || '');
  const nodes = input.spec?.nodes || [];
  const edges = input.spec?.edges || [];

  const subsystems = [...new Set(nodes.map((n) => n.group).filter(Boolean))];
  const decisionPoints: DiagramPlanDecisionPoint[] = [];

  for (const n of nodes) {
    if (/\?\s*$/.test(n.label)) {
      const outgoing = edges.filter((e) => e.from === n.id);
      if (outgoing.length >= 2) {
        decisionPoints.push({
          condition: n.label,
          true_branch: outgoing[0].label || outgoing[0].to,
          false_branch: outgoing[1].label || outgoing[1].to,
        });
      }
    }
  }

  return {
    question_intent: input.question.trim(),
    diagram_type: input.spec?.diagram_type || analysis.diagramType,
    main_concept: input.spec?.title || analysis.domain,
    essential_components: nodes.map((n) => ({
      id: n.id,
      label: n.label,
      role: 'essential' as const,
      subsystem: n.group || 'main',
    })),
    supporting_components: [],
    process_stages: edges.map((e) => e.label).filter(Boolean),
    inputs_outputs: {
      inputs: nodes.length > 0 ? [nodes[0].label] : [],
      outputs: nodes.length > 1 ? [nodes[nodes.length - 1].label] : [],
    },
    relationships: edges.map((e) => ({
      from: e.from,
      to: e.to,
      direction: /\b(?:feedback|return|retry|loop|condensate|feedwater)\b/i.test(e.label)
        ? 'feedback'
        : 'unidirectional',
      meaning: e.label || 'Feeds next stage',
      label: e.label || 'Feeds',
    })),
    independent_subsystems: subsystems,
    parallel_paths: [],
    branching_and_feedback: decisionPoints.map((d) => `${d.condition} -> ${d.true_branch} / ${d.false_branch}`),
    decision_points: decisionPoints,
    labels_annotations: [],
    recommended_layout: input.spec?.layout || analysis.layout,
    source_limitations: [],
  };
}

const NON_ENTITY_HEADING_PREFIX_REGEX =
  /^(?:definition|purpose|objective|main components|key components|parts and functions|construction and working|working mechanism|technical description|applications?|diagram|explanation|working(?:\s+(?:principle|of|steps))?|components(?:\s*(?:&|and)\s*construction)?|introduction|overview|summary|conclusion|note|references|key\s+(?:steps|takeaways|points)|source|example|principle|stages|advantages|disadvantages|flowchart(?:\s+for)?|block\s+diagram(?:\s+of)?|construction|operation|step\s*\d+|phase\s*\d+|layer|component|stage|function|description|parameter|aspect|ai-generated\s+illustration.*|(?:[a-z]+\s+(?:and|&|\/)\s+)*[a-z-]+\s+(?:circuit|subsystem|system|conversion|path|flow|input|output|stages?))$/i;

/**
 * Extracts explicit components, layers, stages, and concepts discussed across the
 * COMPLETE written explanation (bold list items, headings, Markdown tables, inline bold terms,
 * and numbered stage labels) so omissions anywhere in the answer are caught.
 */
export function extractCompleteAnswerEntities(answerText: string, subject = ''): string[] {
  if (!answerText || !answerText.trim()) return [];
  // Ancillary sections in long exam answers are not component lists.
  let ancillary = false;
  answerText = answerText.split('\n').filter(line => {
    const heading = line.match(/^\s*(?:#{1,6}\s+|\*\*)(?:\d+[.)]\s*)?([^*:\n]+?)[:*]*\s*$/);
    if (heading) ancillary = /^(?:advantages?|disadvantages?|limitations?|applications?|benefits?|examples?|use cases?|pros and cons|conclusion|references|further reading)\b/i.test(heading[1]);
    return !ancillary;
  }).join('\n');
  const extracted: string[] = [];
  const seenCanon = new Set<string>();

  const pushEntity = (raw: string) => {
    const clean = raw
      .replace(/^\s*(?:\d+[.)]\s+|[-*]\s+)/, '')
      .replace(/^[\s"'`*]+|[:.,;!?'"`*]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean || clean.length < 2 || clean.length > 52) return;
    if (NON_ENTITY_HEADING_PREFIX_REGEX.test(clean)) return;
    const canon = normalizeCanonicalEquipmentKey(clean) || clean.toLowerCase();
    if (seenCanon.has(canon)) return;
    seenCanon.add(canon);
    extracted.push(clean);
  };

  // 1. Bolded numbered/bulleted component entries (e.g. "1. **Boiler:** ...", "- **Control Unit** — ...")
  for (const m of answerText.matchAll(/^\s*(?:\d+[.)]|[-*])\s+\*\*([^*\n]{2,52}?)(?::|\*\*)/gm)) {
    pushEntity(m[1]);
  }

  // 2. Concise unbolded numbered stage labels (e.g. "1. Coagulation Basin: ..." or "2. Filtration Unit - ...")
  for (const m of answerText.matchAll(/^\s*\d+[.)]\s+([A-Z][A-Za-z0-9\s/-]{2,40}?)(?::|\s+[—–-]\s+)/gm)) {
    if (m[1].split(/\s+/).length <= 5) {
      pushEntity(m[1]);
    }
  }

  // 3. Markdown table first-column component/layer/stage cells (e.g. "| Application Layer | ... |")
  for (const m of answerText.matchAll(/^\|\s*([^|\n]{2,48}?)\s*\|/gm)) {
    const cell = m[1].trim();
    if (!cell || /^[-:\s]+$/.test(cell)) continue;
    if (cell.split(/\s+/).length <= 5) {
      pushEntity(cell);
    }
  }

  // 4. Component/layer subheadings (ignoring title headings containing "Working of", "Diagram", etc.)
  for (const m of answerText.matchAll(/^#{2,4}\s+([^\n]{2,52})$/gm)) {
    const heading = m[1].replace(/\*\*/g,'').replace(/^\d+(?:\.\d+)*[.)]?\s+/,'').trim();
    // A title names the depicted subject, not an additional physical component.
    const name = heading.toLowerCase().replace(/\s*\(\d+\s+marks?\)\s*$/i,'').replace(/:$/,'');
    if (name && subject.toLowerCase().includes(name) && (m.index===0 || subject.toLowerCase().endsWith(" "+name))) continue;
    if (/^(?:working\s+of|how\s+(?:a|an|the)|comparison|differences|flowchart|block\s+diagram)/i.test(heading)) {
      continue;
    }
    pushEntity(heading);
  }

  return extracted;
}

const GENERIC_NODE_STOPWORDS = new Set([
  'unit', 'system', 'layer', 'stage', 'step', 'block', 'node', 'circuit',
  'process', 'model', 'loop', 'path', 'module', 'section', 'part', 'diagram',
]);

/**
 * Checks if a node has semantic support in the complete written answer, question, or PDF context.
 */
export function findUnsupportedDiagramNodes(
  nodes: StructuredDiagramNode[],
  answerText: string,
  question: string,
  pdfExcerpts = '',
): StructuredDiagramNode[] {

  const corpus = `${answerText} ${question} ${pdfExcerpts}`.toLowerCase();
  const unsupported: StructuredDiagramNode[] = [];

  for (const node of nodes) {
    const labelLower = node.label.toLowerCase().trim();
    if (
      /^(?:start|begin|entry|end|stop|exit|terminate|return|print|output|input|read)\b/i.test(labelLower) ||
      /\?\s*$/.test(labelLower)
    ) {
      continue;
    }
    const tokens = labelLower
      .replace(/[^a-z0-9\s]+/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !GENERIC_NODE_STOPWORDS.has(t));
    if (tokens.length === 0) continue;

    const hasTokenMatch = tokens.some((t) => corpus.includes(t));
    // Accept an abbreviated node when the explanation spells out the term.
    if(/^[A-Z]{2,8}$/.test(node.label.trim())){
      const initials=corpus.split(/[^a-z]+/).filter(Boolean).map(w=>w[0]).join('');
      if(initials.includes(labelLower))continue;
    }
    const initials=tokens.map(t=>t[0]).join('');
    if(initials.length>=2 && corpus.split(/[^a-z]+/).includes(initials))continue;
    if (!hasTokenMatch) {
      unsupported.push(node);
    }
  }
  return unsupported;
}

const SELF_LOOP_FEEDBACK_REGEX =
  /\b(?:backwash|recirculat|recycle|self[- ]loop|recurs|feedback|retry|repeat|time[- ]?out|quantum|preempt|clean[- ]in[- ]place|refresh|self[- ]repair)\b/i;

const GENERIC_SELF_LOOP_LABELS = new Set([
  '', 'loop', 'self', 'self-loop', 'step', 'process', 'cycle', 'internal', 'link', 'to', 'next',
]);

export interface SelfLoopResolutionOutcome {
  edges: StructuredDiagramEdge[];
  allowedSelfLoopKeys: Set<string>;
  feedbackEdgeKeys: string[];
  fixesApplied: string[];
  unresolvedErrors: string[];
}

/**
 * Classifies and resolves edges whose normalized source and destination IDs match (`from === to`):
 * - Mistargeted edge whose label/answer unambiguously names a distinct node -> corrects endpoint ID (never guesses).
 * - Distinct-node feedback path described in the answer -> connects source to exact upstream target node.
 * - Redundant mirror self-loop when valid non-self connections already exist -> removes redundant edge.
 * - Explicit intentional single-node feedback loop with meaningful label supported by answer -> whitelists cleanly.
 * - Accidental/unresolved essential self-loop -> returns actionable error to regenerate cleanly against the answer.
 */
export function resolveAndCorrectSelfLoopEdges(input: {
  nodes: StructuredDiagramNode[];
  edges: StructuredDiagramEdge[];
  question: string;
  answerText?: string;
  diagramType?: StructuredDiagramType;
  plan?: DiagramPlan | null;
}): SelfLoopResolutionOutcome {
  const answerText = input.answerText || '';
  const combinedContext = `${input.question} ${answerText}`.toLowerCase();
  const nodeById = new Map(input.nodes.map((n) => [n.id, n]));
  const nodeByNormId = new Map(input.nodes.map((n) => [normalizeDiagramNodeId(n.id), n]));
  const hasExistingEdge = (fromId: string, toId: string, list: StructuredDiagramEdge[]) =>
    list.some((e) => e.from === fromId && e.to === toId);

  const nonSelfEdges = input.edges.filter(
    (e) => e.from !== e.to && normalizeDiagramNodeId(e.from) !== normalizeDiagramNodeId(e.to),
  );
  const selfEdges = input.edges.filter(
    (e) => e.from === e.to || normalizeDiagramNodeId(e.from) === normalizeDiagramNodeId(e.to),
  );

  if (selfEdges.length === 0) {
    return {
      edges: input.edges,
      allowedSelfLoopKeys: new Set(),
      feedbackEdgeKeys: [],
      fixesApplied: [],
      unresolvedErrors: [],
    };
  }

  const outEdges = [...nonSelfEdges];
  const allowedSelfLoopKeys = new Set<string>();
  const feedbackEdgeKeys: string[] = [];
  const fixesApplied: string[] = [];
  const unresolvedErrors: string[] = [];

  for (const selfEdge of selfEdges) {
    const srcNode =
      nodeById.get(selfEdge.from) ||
      nodeByNormId.get(normalizeDiagramNodeId(selfEdge.from));
    if (!srcNode) continue;

    const cleanLbl = selfEdge.label.trim();
    const lblLower = cleanLbl.toLowerCase();
    const otherNodes = input.nodes.filter((n) => n.id !== srcNode.id);

    // 1. Check if edge label itself explicitly names a distinct destination node in the diagram
    const explicitTargetInLabel = otherNodes.find((candidate) => {
      const candLower = candidate.label.toLowerCase().trim();
      const candCanon = normalizeCanonicalEquipmentKey(candidate.label);
      return (
        candLower.length >= 4 &&
        (lblLower.includes(candLower) || (candCanon.length >= 4 && lblLower.includes(candCanon)))
      );
    });

    if (explicitTargetInLabel) {
      if (!hasExistingEdge(srcNode.id, explicitTargetInLabel.id, outEdges)) {
        outEdges.push({ from: srcNode.id, to: explicitTargetInLabel.id, label: cleanLbl });
        fixesApplied.push(
          `Corrected mis-targeted self-loop "${srcNode.id}->${srcNode.id}" to "${srcNode.id}->${explicitTargetInLabel.id}" based on edge label.`,
        );
      } else {
        fixesApplied.push(`Removed duplicate mis-targeted self-loop on "${srcNode.id}".`);
      }
      continue;
    }

    // 2. Check written answer causal flows starting from srcNode ("from X to Y" or "X -> Y")
    const crossFromAnswer = answerText
      ? crossCheckExplanationAndDiagram(answerText, {
          nodes: input.nodes,
          edges: outEdges,
          title: input.question,
          diagram_type: input.diagramType || 'process',
        }, input.question)
      : null;

    const missingOutgoingFromSrc = crossFromAnswer?.missingCausalEdges.filter(
      (m) => m.fromId === srcNode.id && m.toId !== srcNode.id,
    );
    if (missingOutgoingFromSrc && missingOutgoingFromSrc.length === 1) {
      const targetId = missingOutgoingFromSrc[0].toId;
      outEdges.push({
        from: srcNode.id,
        to: targetId,
        label: cleanLbl || missingOutgoingFromSrc[0].label || 'Flows to',
      });
      fixesApplied.push(
        `Replaced invalid self-loop on "${srcNode.id}" with answer-grounded connection "${srcNode.id}->${targetId}".`,
      );
      continue;
    }

    // 3. Check if feedback/backwash/return targets an upstream node when multi-stage answer mentions feedback
    const isFeedbackIntent =
      SELF_LOOP_FEEDBACK_REGEX.test(cleanLbl) || SELF_LOOP_FEEDBACK_REGEX.test(combinedContext);

    if (isFeedbackIntent && cleanLbl.length >= 3 && !GENERIC_SELF_LOOP_LABELS.has(lblLower)) {
      const incomingNonSelf = outEdges.filter((e) => e.to === srcNode.id && e.from !== srcNode.id);
      // If answer text explicitly names the upstream node + backwash/return/recirculation together, prefer distinct-node feedback
      const upstreamFeedbackTarget = otherNodes.find((candidate) => {
        if (!incomingNonSelf.some((e) => e.from === candidate.id)) return false;
        const fullLabel = candidate.label.toLowerCase().trim();
        const escapedFull = fullLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const fullLabelNearFeedback = new RegExp(
          `(?:backwash|return|feedback|recircul|recycle)[^.\\n]{0,65}\\b${escapedFull}\\b|\\b${escapedFull}\\b[^.\\n]{0,65}(?:backwash|return|feedback|recircul|recycle)`,
          'i',
        );
        return fullLabelNearFeedback.test(combinedContext);
      });

      if (upstreamFeedbackTarget && !hasExistingEdge(srcNode.id, upstreamFeedbackTarget.id, outEdges)) {
        outEdges.push({ from: srcNode.id, to: upstreamFeedbackTarget.id, label: cleanLbl });
        feedbackEdgeKeys.push(`${srcNode.id}->${upstreamFeedbackTarget.id}`);
        fixesApplied.push(
          `Converted feedback loop on "${srcNode.id}" to explicit distinct-node feedback "${srcNode.id}->${upstreamFeedbackTarget.id}".`,
        );
        continue;
      }

      // Genuine intentional single-node feedback loop (e.g. "Backwash cycle", "Recursive self-call")
      const key = `${srcNode.id}->${srcNode.id}`;
      outEdges.push({ from: srcNode.id, to: srcNode.id, label: cleanLbl });
      allowedSelfLoopKeys.add(key);
      feedbackEdgeKeys.push(key);
      continue;
    }

    // 4. Redundant mirror self-loop when srcNode & all sibling nodes already participate in valid non-self connections
    const srcConnected = outEdges.some((e) => e.from === srcNode.id || e.to === srcNode.id);
    const allOtherNodesConnected = otherNodes.every((n) =>
      outEdges.some((e) => e.from === n.id || e.to === n.id),
    );
    const labelMirrorsSelf =
      GENERIC_SELF_LOOP_LABELS.has(lblLower) ||
      lblLower === srcNode.label.toLowerCase().trim() ||
      (normalizeCanonicalEquipmentKey(cleanLbl) &&
        normalizeCanonicalEquipmentKey(cleanLbl) === normalizeCanonicalEquipmentKey(srcNode.label));

    if (srcConnected && allOtherNodesConnected && labelMirrorsSelf && outEdges.length >= 1) {
      fixesApplied.push(`Removed redundant mirror self-loop edge on "${srcNode.id}".`);
      continue;
    }

    // 5. Unresolved accidental or essential self-loop: never guess target — request regeneration with answer context
    unresolvedErrors.push(
      `Invalid self-loop edge on '${srcNode.id}' ("${cleanLbl || 'unlabeled'}"): specify whether '${srcNode.label}' connects to a distinct component from the written answer or represents an explicit labeled feedback path.`,
    );
  }

  return {
    edges: outEdges,
    allowedSelfLoopKeys,
    feedbackEdgeKeys,
    fixesApplied,
    unresolvedErrors,
  };
}

export function buildDiagramRendererMetadataFromPlan(
  spec: StructuredTutorDiagramSpec,
  plan?: DiagramPlan | null,
  extraFeedbackKeys: string[] = [],
  extraSelfLoopKeys: string[] = [],
): StructuredDiagramRendererMetadata {
  const existing = spec.renderer_metadata || {};
  const elementTypes: Record<string, DiagramElementType> = {
    ...(existing.element_types || {}),
  };
  const connectionFlowTypes: Record<string, DiagramConnectionFlowType> = {
    ...(existing.connection_flow_types || {}),
  };
  const feedbackSet = new Set<string>([
    ...(existing.feedback_edge_keys || []),
    ...extraFeedbackKeys,
  ]);
  const bidirectionalSet = new Set<string>(existing.bidirectional_edge_keys || []);
  const signalSet = new Set<string>(existing.signal_edge_keys || []);
  const selfLoopSet = new Set<string>([
    ...(existing.validated_self_loop_keys || []),
    ...extraSelfLoopKeys,
  ]);

  if (plan) {
    for (const c of [...plan.essential_components, ...plan.supporting_components]) {
      const match = findPlanComponentMatch(c.label, spec.nodes) || spec.nodes.find((n) => n.id === c.id);
      if (match && c.element_type) {
        elementTypes[match.id] = c.element_type;
      }
    }
    for (const rel of plan.relationships) {
      const fromMatch = spec.nodes.find((n) => n.id === rel.from || normalizeDiagramNodeId(n.id) === normalizeDiagramNodeId(rel.from));
      const toMatch = spec.nodes.find((n) => n.id === rel.to || normalizeDiagramNodeId(n.id) === normalizeDiagramNodeId(rel.to));
      if (!fromMatch || !toMatch) continue;
      const key = `${fromMatch.id}->${toMatch.id}`;
      if (rel.flow_type) connectionFlowTypes[key] = rel.flow_type;
      if (rel.direction === 'feedback') feedbackSet.add(key);
      if (rel.direction === 'bidirectional') bidirectionalSet.add(key);
      if (rel.flow_type === 'control') signalSet.add(key);
    }
  }

  return {
    ...existing,
    ...(feedbackSet.size > 0 ? { feedback_edge_keys: [...feedbackSet] } : {}),
    ...(selfLoopSet.size > 0 ? { validated_self_loop_keys: [...selfLoopSet] } : {}),
    ...(bidirectionalSet.size > 0 ? { bidirectional_edge_keys: [...bidirectionalSet] } : {}),
    ...(signalSet.size > 0 ? { signal_edge_keys: [...signalSet] } : {}),
    ...(Object.keys(elementTypes).length > 0 ? { element_types: elementTypes } : {}),
    ...(Object.keys(connectionFlowTypes).length > 0 ? { connection_flow_types: connectionFlowTypes } : {}),
  };
}

function findPlanComponentMatch(
  targetLabel: string,
  nodes: StructuredDiagramNode[],
): StructuredDiagramNode | null {
  const targetLower = targetLabel.toLowerCase().trim();
  const targetCanon = normalizeCanonicalEquipmentKey(targetLabel);
  const abbreviation=(long:string,short:string)=>/^[A-Z]{2,8}$/.test(short) &&
    long.toUpperCase().split(/[^A-Z]+/).map(w=>w[0]).join('')===short;

  for (const n of nodes) {
    const nLower = n.label.toLowerCase().trim();
    const nCanon = normalizeCanonicalEquipmentKey(n.label);
    if(abbreviation(n.label,targetLabel)||abbreviation(targetLabel,n.label))return n;
    if (nLower === targetLower || (targetCanon && nCanon === targetCanon)) {
      return n;
    }
    if (
      nLower.length >= 4 &&
      targetLower.length >= 4 &&
      (nLower.includes(targetLower) || targetLower.includes(nLower))
    ) {
      return n;
    }
  }
  return null;
}

function getOsiLayerNumber(label: string): number | null {
  const s = label.toLowerCase();
  const num = s.match(/\blayer\s*([1-7])\b/);
  if (num) return Number(num[1]);
  if (/\bphysical\b/.test(s)) return 1;
  if (/\bdata\s*link\b/.test(s)) return 2;
  if (/\bnetwork\b/.test(s)) return 3;
  if (/\btransport\b/.test(s)) return 4;
  if (/\bsession\b/.test(s)) return 5;
  if (/\bpresentation\b/.test(s)) return 6;
  if (/\bapplication\b/.test(s)) return 7;
  return null;
}

const INVERTED_EDGE_LABEL_REGEX =
  /^\s*(?:receives?\s+(?:\w+\s+)*from|fed\s+by|powered\s+by|driven\s+by|supplied\s+by|induced\s+by|comes?\s+from|obtained\s+from|depends?\s+on)\b/i;

/**
 * Independent 9-Point Academic & Technical Validation Stage (Sections 4, 5 & 6).
 * Answers all 9 correctness questions using question + plan + complete answer + PDF excerpts,
 * refusing invalid/incomplete/misleading diagrams unless revised cleanly.
 */
export function validateDiagramIndependently(input: {
  spec: StructuredTutorDiagramSpec;
  question: string;
  answerText?: string;
  plan?: DiagramPlan | null;
  hasPdf?: boolean;
  pdfExcerpts?: string;
}): IndependentDiagramValidationReport {
  const criticalErrors: DiagramValidationIssue[] = [];
  const warnings: DiagramValidationIssue[] = [];
  const revisionGuidance: string[] = [];
  const limitations: string[] = [...(input.plan?.source_limitations || []), ...(input.spec.uncertainties || [])];

  const baseOutcome = validateAndRepairDiagram(input.spec, {
    question: input.question,
    answerText: input.answerText,
    rejectDuplicates: false,
  });
  const spec = baseOutcome.spec;
  const qLower = input.question.toLowerCase();
  const combinedContext = `${input.question} ${input.answerText || ''}`.toLowerCase();

  for (const issue of baseOutcome.issues) {
    if (issue.code === 'boundary_violation' || issue.code === 'cooling_mix') {
      // Section 6: Flag physically impossible cross-circuit edges (e.g. Generator -> Condenser) as critical
      // so the diagram generator fixes the relationship rather than silently shipping a broken topology.
      criticalErrors.push(issue);
      revisionGuidance.push(issue.message);
    } else if (issue.code === 'isolated_node') {
      criticalErrors.push({
        ...issue,
        severity: 'error',
      });
      revisionGuidance.push(issue.message);
    } else if (
      issue.severity === 'error' &&
      !AUTO_REPAIRED_DIAGRAM_ISSUE_CODES.has(issue.code) &&
      issue.code !== 'explanation_contradiction'
    ) {
      criticalErrors.push(issue);
    } else if (issue.severity === 'warning') {
      warnings.push(issue);
    }
  }

  // 1. Validate edge labels & directionality for EVERY edge
  let directionOk = !baseOutcome.issues.some(
    (i) => i.code === 'circuit_polarity' || i.code === 'flowchart_entry_exit',
  );
  let relationshipsOk = criticalErrors.length === 0;
  for (const edge of spec.edges) {
    const lbl = (edge.label || '').trim();
    if (!lbl || /^(?:link|edge|connects?|to|arrow|\.{2,}|-+)$/i.test(lbl)) {
      warnings.push({
        code: 'uncertain_connection',
        severity: 'warning',
        from: edge.from,
        to: edge.to,
        message: `Edge "${edge.from} -> ${edge.to}" lacks a clear relationship label explaining what flows or connects.`,
      });
    }
    if (INVERTED_EDGE_LABEL_REGEX.test(lbl)) {
      directionOk = false;
      relationshipsOk = false;
      criticalErrors.push({
        code: 'reversed_arrow',
        severity: 'error',
        from: edge.from,
        to: edge.to,
        message: `Edge label "${lbl}" on "${edge.from} -> ${edge.to}" implies reverse causality/direction.`,
      });
      revisionGuidance.push(
        `Fix edge "${edge.from} -> ${edge.to}" (${lbl}) so arrow direction matches active flow ("from supplier to receiver").`,
      );
    }
  }

  // 2. Domain-specific technical accuracy & completeness checks
  const nodeLabelsLower = spec.nodes.map((n) => n.label.toLowerCase());
  const missingFromPlan: string[] = [];
  const missingSupplementary: string[] = [];
  // An explicit student requirement takes precedence over a plan's optional role.
  const requested = input.question.match(/\b(?:must include|with labels for|label each of)\s+([^.!?\n]+)/i);
  if(requested){
    const names=requested[1].replace(/\s+for \d+ marks?$/i,'').split(/,\s*(?:and )?|\s+and\s+/i);
    for(const name of names.map(n=>n.trim()).filter(n=>n && n.split(/\s+/).length<=4)){
      if(!findPlanComponentMatch(name,spec.nodes)&&!isTermSemanticallyCoveredByDiagram(name,spec))missingFromPlan.push(name);
    }
  }

  if (input.plan) {
    for (const essential of input.plan.essential_components) {
      if (
        !findPlanComponentMatch(essential.label, spec.nodes) &&
        !isTermSemanticallyCoveredByDiagram(essential.label, spec)
      ) {
        missingFromPlan.push(essential.label);
      }
    }
  }
  if (missingFromPlan.length > 0) {
    criticalErrors.push({
      code: 'missing_essential_component',
      severity: 'error',
      message: `Diagram omits essential component(s): ${missingFromPlan.join(', ')}.`,
    });
    revisionGuidance.push(`Include essential components and connect them cleanly: ${missingFromPlan.join(', ')}.`);
  }

  if(input.plan){
    if (
      input.plan.independent_subsystems.length >= 2 &&
      new Set(spec.nodes.map((n) => n.group)).size < 2 &&
      spec.nodes.length >= 4
    ) {
      warnings.push({
        code: 'boundary_violation',
        severity: 'warning',
        message: 'Plan specifies independent subsystems, so group nodes into separate visual subsystems (`node.group`).',
      });
    }
  }

  // Academic technical checks grounded in universal subject rules
  // A. OSI Model completeness (all 7 layers in sequence)
  if (/\bosi\s+(?:reference\s+)?model\b/.test(qLower)) {
    const presentRanks = new Set<number>();
    const rankById = new Map<string, number>();
    for (const n of spec.nodes) {
      const rank = getOsiLayerNumber(n.label);
      if (rank !== null) {
        presentRanks.add(rank);
        rankById.set(n.id, rank);
      }
    }
    if (presentRanks.size < 7) {
      const missingLayers = [7, 6, 5, 4, 3, 2, 1].filter((r) => !presentRanks.has(r));
      criticalErrors.push({
        code: 'layer_order',
        severity: 'error',
        message: `OSI model diagram is incomplete (missing OSI layer(s): ${missingLayers.map((l) => `Layer ${l}`).join(', ')}).`,
      });
      revisionGuidance.push('Include all 7 OSI layers (Application, Presentation, Session, Transport, Network, Data Link, Physical) connected strictly layer-by-adjacent-layer.');
    }
    const adjacent = new Set<number>();
    for (const edge of spec.edges) {
      const from = rankById.get(edge.from), to = rankById.get(edge.to);
      if (from && to && Math.abs(from-to)===1) adjacent.add(Math.min(from,to));
    }
    if (adjacent.size!==6) {
      criticalErrors.push({code:'layer_order',severity:'error',message:'Each adjacent pair of OSI layers needs a connection.'});
      revisionGuidance.push('Connect each neighbouring OSI layer in order.');
    }
    const orderedIds = spec.nodes
      .map((n) => ({ id: n.id, rank: rankById.get(n.id) }))
      .filter((x): x is { id: string; rank: number } => x.rank !== undefined);
    const hasScrambled = orderedIds.some(
      (item, idx) => idx > 0 && Math.abs(item.rank - orderedIds[idx - 1].rank) !== 1,
    );
    if (orderedIds.length === 7 && hasScrambled) {
      criticalErrors.push({
        code: 'layer_order',
        severity: 'error',
        message: 'OSI layers must be ordered monotonically (Layer 7 down to Layer 1, or Layer 1 up to Layer 7).',
      });
      revisionGuidance.push('Order OSI layers sequentially 7 -> 6 -> 5 -> 4 -> 3 -> 2 -> 1.');
    }
  }

  // Domain checks apply whenever a diagram was explicitly requested, an explicit plan exists, or substantive prose is evaluated
  const enforceDomainCompleteness =
    Boolean(input.plan) ||
    /\b(?:diagram|draw|sketch|flowchart|block\s+diagram|architecture|model|circuit|neat)\b/.test(qLower) ||
    (input.answerText?.trim().length ?? 0) > 80 ||
    spec.nodes.length >= 3;

  // B. Transformer electromagnetic coupling check (never short primary straight to load bypassing core/secondary)
  if (
    enforceDomainCompleteness &&
    /\btransformer\b/.test(qLower) &&
    !/\battention|self-attention|gpt|bert|nlp|neural\b/.test(combinedContext)
  ) {
    const hasPrimary = nodeLabelsLower.some((l) => /\bprimary\b/.test(l));
    const hasSecondary = nodeLabelsLower.some((l) => /\bsecondary\b/.test(l));
    const hasCore = nodeLabelsLower.some((l) => /\bcore|flux|magnetic\b/.test(l));
    if (!hasPrimary || !hasSecondary || !hasCore) {
      criticalErrors.push({
        code: 'missing_transducer',
        severity: 'error',
        message: 'Transformer working diagram must explicitly show Primary Winding, Magnetic Core (flux linkage), and Secondary Winding.',
      });
      revisionGuidance.push('Connect AC Supply -> Primary Winding -> Magnetic Core (Mutual/Alternating Flux) -> Secondary Winding -> Load.');
    } else {
      const directShort = spec.edges.some((e) => {
        const f = spec.nodes.find((n) => n.id === e.from)?.label.toLowerCase() || '';
        const t = spec.nodes.find((n) => n.id === e.to)?.label.toLowerCase() || '';
        return (
          (/\bprimary\b/.test(f) && /\bload\b/.test(t)) ||
          (/\bprimary\b/.test(f) && /\bsecondary\b/.test(t) && !/flux|induct/.test(e.label.toLowerCase()))
        );
      });
      if (directShort) {
        criticalErrors.push({
          code: 'boundary_violation',
          severity: 'error',
          message: 'Transformer primary winding transfers energy via magnetic flux through the core to secondary winding rather than a direct electrical short to load.',
        });
        revisionGuidance.push('Route energy from Primary Winding -> Magnetic Core -> Secondary Winding -> Load.');
      }
    }
  }

  // C. Computer block diagram completeness
  if (
    enforceDomainCompleteness &&
    /\b(?:block\s+diagram\s+of\s+(?:a\s+)?computer|von\s+neumann)\b/.test(qLower)
  ) {
    const hasInput = nodeLabelsLower.some((l) => /\binput\b/.test(l));
    const hasOutput = nodeLabelsLower.some((l) => /\boutput\b/.test(l));
    const hasMemory = nodeLabelsLower.some((l) => /\bmemory|storage|ram\b/.test(l));
    const hasCpu = nodeLabelsLower.some((l) => /\b(?:cpu|control\s+unit|alu|arithmetic|processor)\b/.test(l));
    if (!hasInput || !hasOutput || !hasMemory || !hasCpu) {
      criticalErrors.push({
        code: 'missing_transducer',
        severity: 'error',
        message: 'Computer block diagram must show Input Unit, Memory Unit, CPU (Control Unit & ALU), and Output Unit.',
      });
      revisionGuidance.push('Include Input Unit, Memory Unit, Control Unit, ALU, and Output Unit with data and control signal arrows.');
    }
  }

  // D. Power plant transducer & separation checks
  if (enforceDomainCompleteness && /\b(?:thermal\s+power\s+plant|steam\s+power\s+plant)\b/.test(qLower)) {
    const hasBoiler = nodeLabelsLower.some((l) => /\bboiler|steam\s+generator|furnace\b/.test(l));
    const hasTurbine = nodeLabelsLower.some((l) => /\bturbine\b/.test(l));
    const hasCondenser = nodeLabelsLower.some((l) => /\bcondenser\b/.test(l));
    const hasGenerator = nodeLabelsLower.some((l) => /\bgenerator|alternator\b/.test(l));
    if (!hasBoiler || !hasTurbine || !hasCondenser || !hasGenerator) {
      criticalErrors.push({
        code: 'missing_transducer',
        severity: 'error',
        message: 'Thermal power plant diagram must include Boiler, Steam Turbine, Condenser, and Generator.',
      });
      revisionGuidance.push('Include Boiler -> Steam Turbine -> Condenser -> Feedwater Pump -> Boiler (plus Turbine -> Generator electrical path and Cooling Tower <-> Condenser when cooling loop applies).');
    } else {
      const hasThermalEdge = (fromPat: RegExp, toPat: RegExp) =>
        spec.edges.some((e) => {
          const f = spec.nodes.find((n) => n.id === e.from)?.label.toLowerCase() || '';
          const t = spec.nodes.find((n) => n.id === e.to)?.label.toLowerCase() || '';
          return fromPat.test(f) && toPat.test(t);
        });
      const boilerIds = spec.nodes
        .filter((n) => /\bboiler|steam\s+generator\b/.test(n.label.toLowerCase()))
        .map((n) => n.id);
      const turbineIds = spec.nodes
        .filter((n) => /\bturbine\b/.test(n.label.toLowerCase()))
        .map((n) => n.id);
      const condenserIds = spec.nodes
        .filter((n) => /\bcondenser\b/.test(n.label.toLowerCase()))
        .map((n) => n.id);

      const reaches = (starts: string[], targets: string[]) => {
        const targetSet = new Set(targets);
        const visited = new Set<string>(starts);
        const q = [...starts];
        while (q.length > 0) {
          const curr = q.shift()!;
          if (targetSet.has(curr)) return true;
          for (const e of spec.edges) {
            if (e.from === curr && !visited.has(e.to)) {
              visited.add(e.to);
              q.push(e.to);
            }
          }
        }
        return false;
      };

      if (boilerIds.length > 0 && turbineIds.length > 0 && !reaches(boilerIds, turbineIds)) {
        criticalErrors.push({
          code: 'missing_transducer',
          severity: 'error',
          message: 'Thermal power plant diagram must show steam flow from Boiler to Steam Turbine.',
        });
        revisionGuidance.push('Connect Boiler -> Steam Turbine (High-pressure steam).');
      }
      if (turbineIds.length > 0 && condenserIds.length > 0 && !hasThermalEdge(/\bturbine\b/, /\bcondenser\b/)) {
        criticalErrors.push({
          code: 'missing_transducer',
          severity: 'error',
          message: 'Thermal power plant diagram must show exhaust steam passing from Steam Turbine to Condenser.',
        });
        revisionGuidance.push('Connect Steam Turbine -> Condenser (Exhaust steam).');
      }
    }
  }

  if (enforceDomainCompleteness && /\bhydroelectric\s+power\s+plant\b/.test(qLower)) {
    const hasWaterSource = nodeLabelsLower.some((l) => /\breservoir|dam|penstock|headrace\b/.test(l));
    const hasTurbine = nodeLabelsLower.some((l) => /\bturbine\b/.test(l));
    const hasGenerator = nodeLabelsLower.some((l) => /\bgenerator|alternator\b/.test(l));
    if (!hasWaterSource || !hasTurbine || !hasGenerator) {
      criticalErrors.push({
        code: 'missing_transducer',
        severity: 'error',
        message: 'Hydroelectric power plant diagram must include Reservoir/Penstock water flow, Hydraulic Turbine, and Generator.',
      });
      revisionGuidance.push('Separate Water Circuit (Reservoir -> Penstock -> Turbine -> Tailrace) from Electrical Circuit (Turbine -> Generator -> Transformer -> Switchyard).');
    }
  }

  if (enforceDomainCompleteness && /\bsolar\s+power(?:\s+system)?\b/.test(qLower)) {
    const hasPv = nodeLabelsLower.some((l) => /\bsolar|pv|photovoltaic|panel\b/.test(l));
    const hasInverterOrReg = nodeLabelsLower.some((l) => /\binverter|controller|mppt|converter\b/.test(l));
    const hasLoadOrGrid = nodeLabelsLower.some((l) => /\bload|grid|appliance|utility|distribution\b/.test(l));
    if (!hasPv || !hasInverterOrReg || !hasLoadOrGrid) {
      criticalErrors.push({
        code: 'missing_transducer',
        severity: 'error',
        message: 'Solar power system diagram must show Solar PV Array, Power Conditioning (Charge Controller / Inverter), and Load/Grid.',
      });
      revisionGuidance.push('Connect Solar PV Array -> Charge Controller / MPPT -> Battery Bank (if off-grid/hybrid) -> Inverter -> AC Load/Grid.');
    }
  }

  // E. Flowchart & multi-decision branching checks (e.g., Largest of Three Numbers)
  if (spec.diagram_type === 'flowchart' || /\bflowchart\b/.test(qLower)) {
    const decisionNodes = spec.nodes.filter(
      (n) => spec.renderer_metadata?.decision_node_ids?.includes(n.id) || /\?\s*$/.test(n.label),
    );
    for (const dec of decisionNodes) {
      const outEdges = spec.edges.filter((e) => e.from === dec.id);
      const distinctLabels = new Set(outEdges.map((e) => e.label.trim().toLowerCase()).filter(Boolean));
      if (distinctLabels.size < 2) {
        criticalErrors.push({
          code: 'decision_missing_labels',
          severity: 'error',
          from: dec.id,
          message: `Decision node "${dec.label}" must have distinct branch labels (e.g., Yes / No).`,
        });
        revisionGuidance.push(`Label outgoing branches from "${dec.label}" distinctly (e.g., "Yes" and "No").`);
      }
    }
    if (/\b(?:largest|greatest|maximum|smallest)\s+of\s+(?:three|3)\s+numbers?\b/.test(qLower)) {
      if (decisionNodes.length < 2) {
        criticalErrors.push({
          code: 'flowchart_branching',
          severity: 'error',
          message: 'Finding the largest of three numbers requires at least two decision comparisons with Yes/No branches.',
        });
        revisionGuidance.push('Include Start -> Read A, B, C -> Compare A with B & C (Yes/No) -> Compare remaining pair (Yes/No) -> Output Largest -> End.');
      }
    }
  }

  // 3. Complete Written Explanation consistency check (Semantic coverage across nodes AND labeled relationships)
  const missingFromAnswer: string[] = [];
  if (input.answerText && input.answerText.trim()) {
    const answerEntities = extractCompleteAnswerEntities(input.answerText, input.question+" "+spec.title);
    for (const entity of answerEntities) {
      if (!findPlanComponentMatch(entity, spec.nodes) && !isTermSemanticallyCoveredByDiagram(entity, spec)) {
        missingFromAnswer.push(entity);
      }
    }
    const crossCheck = crossCheckExplanationAndDiagram(input.answerText, spec, input.question);
    for (const contra of crossCheck.contradictions) {
      criticalErrors.push({
        code: 'explanation_contradiction',
        severity: 'error',
        from: contra.fromId,
        to: contra.toId,
        message: `Explanation ("${contra.explanationDirection}") contradicts diagram ("${contra.diagramDirection}").`,
      });
    }
    // Extracted headings and table cells are context, not a list of requirements.
    if (missingFromAnswer.length >= 1) {
      warnings.push({
        code: 'explanation_missing_component',
        severity: 'warning',
        message: `Explanation mentions "${missingFromAnswer[0]}" which is not explicitly covered in nodes or edge labels.`,
      });
    }

  }

  // Check source support independently of answer length, including PDF-only requests.
  if(input.answerText?.trim()||input.hasPdf){
    const unsupportedNodes = findUnsupportedDiagramNodes(
      spec.nodes,
      input.hasPdf?'':input.answerText||'',
      input.hasPdf?'':input.question,
      input.pdfExcerpts || '',
    );
    // Ordinary structural links may be unlabeled. Decision and ER constraints
    // are checked separately. A label alone never anchors an entire graph.
    const absent=new Set(unsupportedNodes.map(n=>n.id));
    const anchored=new Set(spec.nodes.filter(n=>!absent.has(n.id)).map(n=>n.id));
    for(const id of anchored){
      for(const edge of spec.edges){
        if(/^(?:edge|link|to|arrow)$/i.test(edge.label?.trim()||''))continue;
        if(edge.from===id)anchored.add(edge.to);
        if(edge.to===id)anchored.add(edge.from);
      }
    }
    for(const node of unsupportedNodes){
      const supporting=input.plan?.supporting_components.find(c=>c.id===node.id);
      const related=anchored.has(node.id);
      // A related detail can extend the prose. PDF-only figures still need evidence.
      if(!input.hasPdf && (related || (supporting && spec.diagram_type==='biological'))){
        missingSupplementary.push(node.label);
        warnings.push({code:'supplementary_detail',severity:'warning',message:'Additional detail beyond the written explanation.'});
      }else{
        criticalErrors.push({code:'unsupported_diagram_element',severity:'error',
          message:`Verify the source and relationship for "${node.label}".`});
        revisionGuidance.push('Use source-supported components and identify their relationships.');
      }
    }
  }

  if (input.hasPdf && input.pdfExcerpts && input.pdfExcerpts.trim().length > 0 && spec.nodes.length === 0) {
    limitations.push('Attached PDF excerpts did not specify enough components for a diagram.');
  }

  const checklist: IndependentValidationChecklist = {
    answers_original_question: spec.nodes.length >= 2 && spec.edges.length >= 1 && missingFromPlan.length === 0,
    all_essential_components_present: missingFromPlan.length === 0 && !criticalErrors.some((e) => e.code === 'missing_transducer' || e.code === 'layer_order'),
    relationships_technically_correct: relationshipsOk && !criticalErrors.some((e) => e.code === 'boundary_violation' || e.code === 'cooling_mix' || e.code === 'layer_order' || e.code === 'flowchart_branching' || e.code === 'decision_missing_labels'),
    arrows_correct_direction: directionOk && !criticalErrors.some((e) => e.code === 'reversed_arrow'),
    process_sequence_correct: !criticalErrors.some((e) => e.code === 'layer_order' || e.code === 'cycle_order' || e.code === 'flowchart_branching'),
    independent_systems_separated: !criticalErrors.some((e) => e.code === 'boundary_violation' || e.code === 'cooling_mix'),
    important_steps_present: missingFromPlan.length === 0 && !criticalErrors.some((e) => e.code === 'missing_transducer'),
    agrees_with_written_explanation: !criticalErrors.some((e) => e.code === 'explanation_contradiction'),
    clear_for_student_study: spec.nodes.length >= 2 && spec.nodes.length <= 18 && spec.edges.length >= 1 && !criticalErrors.some((e) => e.code === 'abstract_node' || e.code === 'duplicate_component'),
  };

  const recoverableErrors=criticalErrors.filter(e=>validationSeverity(e.code)==='recoverable');
  return {
    passed: criticalErrors.length === 0,
    criticalErrors:criticalErrors.filter(e=>!recoverableErrors.includes(e)),
    recoverableErrors,
    missingSupplementary,
    warnings,
    revisionGuidance: [...new Set(revisionGuidance)],
    checklist,
    missingFromAnswer,
    missingFromPlan,
    limitations: [...new Set(limitations)],
  };
}

export function validationSeverity(rule:string){
  if(rule==='supplementary_detail'||rule==='explanation_missing_component'||rule==='explanation_missing_edge')return 'warning';
  return /^(?:isolated_node|flowchart_branching|invalid_edge_endpoint|missing_explicit_connections|decision_missing_labels|plan_incomplete|invalid_(?:schema|graph|bounds|path|render_contract|label|shape|scene)|hidden_shape|missing_required_fields|text_instead_of_diagram|missing_essential_explanation|repeated_specification)$/.test(rule)
    ? 'recoverable':'critical';
}
