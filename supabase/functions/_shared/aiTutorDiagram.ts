import {
  crossCheckExplanationAndDiagram,
  findDuplicateComponentConflicts,
  isAbstractNonEntityNodeLabel,
  normalizeCanonicalEquipmentKey,
  normalizeDiagramMedium,
  normalizeDuplicateAliasNodes,
  understandDiagramRequest,
  validateAndRepairDiagram,
  type DiagramValidationOutcome,
} from './aiTutorDiagramValidation.ts';

export type StructuredDiagramType =
  | 'engineering_block'
  | 'flowchart'
  | 'circuit'
  | 'architecture'
  | 'er_diagram'
  | 'biological'
  | 'uml'
  | 'process'
  | 'layered'
  | 'concept';

export type DiagramElementType =
  | 'component'
  | 'process'
  | 'decision'
  | 'input'
  | 'output'
  | 'concept'
  | 'annotation';

export type DiagramConnectionFlowType =
  | 'material'
  | 'energy'
  | 'information'
  | 'control'
  | 'dependency'
  | 'sequence';

export type StructuredDiagramSubjectDomain =
  | 'power_energy'
  | 'electrical_electronics'
  | 'mechanical_civil'
  | 'computer_architecture'
  | 'operating_systems'
  | 'networking'
  | 'database_er'
  | 'uml_software'
  | 'algorithms_flowchart'
  | 'physics'
  | 'chemistry_process'
  | 'biology_anatomy'
  | 'earth_environment'
  | 'process_engineering'
  | 'general';

export type StructuredDiagramLayout = 'horizontal' | 'vertical' | 'cycle' | 'layered';
export type StructuredDiagramCircuitId =
  | 'steam'
  | 'electrical'
  | 'cooling'
  | 'water'
  | 'hydraulic'
  | 'mechanical'
  | 'thermal'
  | 'data'
  | 'control'
  | 'network'
  | 'database'
  | 'biological'
  | 'atmospheric'
  | 'chemical'
  | 'logical'
  | 'primary'
  | 'secondary';

/**
 * Strict schema node object: ONLY `id`, `label`, `group`.
 */
export interface StructuredDiagramNode {
  id: string;
  label: string;
  group: string;
}

/**
 * Strict schema edge object: ONLY `from`, `to`, `label`.
 */
export interface StructuredDiagramEdge {
  from: string;
  to: string;
  label: string;
}

export interface StrictDiagramJsonPayload {
  nodes: StructuredDiagramNode[];
  edges: StructuredDiagramEdge[];
}

/**
 * Strict JSON Schema (draft-07 / OpenAI / Groq compatible) with additionalProperties: false.
 */
export const STRICT_DIAGRAM_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['nodes', 'edges'],
  properties: {
    nodes: {
      type: 'array',
      minItems: 2,
      maxItems: 18,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'label', 'group'],
        properties: {
          id: { type: 'string', minLength: 1 },
          label: { type: 'string', minLength: 1 },
          group: { type: 'string', minLength: 1 },
        },
      },
    },
    edges: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['from', 'to', 'label'],
        properties: {
          from: { type: 'string', minLength: 1 },
          to: { type: 'string', minLength: 1 },
          label: { type: 'string', minLength: 1 },
        },
      },
    },
  },
} as const;

export interface StructuredDiagramRendererMetadata {
  decision_node_ids?: string[];
  terminal_node_ids?: string[];
  feedback_edge_keys?: string[];
  validated_self_loop_keys?: string[];
  bidirectional_edge_keys?: string[];
  signal_edge_keys?: string[];
  group_labels?: Record<string, string>;
  element_types?: Record<string, DiagramElementType>;
  connection_flow_types?: Record<string, DiagramConnectionFlowType>;
}

export interface StructuredDiagramVerificationMetadata {
  status: 'verified' | 'repaired' | 'uncertain';
  issues_fixed: string[];
  unverified_warnings?: string[];
}

export interface StructuredTutorDiagramSpec {
  id: string;
  title: string;
  diagram_type: StructuredDiagramType;
  domain?: StructuredDiagramSubjectDomain;
  layout: StructuredDiagramLayout;
  caption?: string;
  nodes: StructuredDiagramNode[];
  edges: StructuredDiagramEdge[];
  renderer_metadata?: StructuredDiagramRendererMetadata;
  uncertainties?: string[];
  verification?: StructuredDiagramVerificationMetadata;
  source: 'ai_generated';
  not_from_pdf?: boolean;
}

export interface PositionedDiagramNode extends StructuredDiagramNode {
  gridRow: number;
  gridCol: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ComputedDiagramGeometry {
  width: number;
  height: number;
  nodes: PositionedDiagramNode[];
  edges: StructuredDiagramEdge[];
}

export interface StrictDiagramValidationResult {
  ok: boolean;
  errors: string[];
  payload: StrictDiagramJsonPayload | null;
}

export const STRUCTURED_DIAGRAM_TOKEN_PREFIX = '[[STRUCTURED_DIAGRAM:';

const VALID_DIAGRAM_TYPES = new Set<StructuredDiagramType>([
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

const VALID_LAYOUTS = new Set<StructuredDiagramLayout>([
  'horizontal',
  'vertical',
  'cycle',
  'layered',
]);

const STRICT_NODE_KEYS = new Set(['id', 'label', 'group']);
const STRICT_EDGE_KEYS = new Set(['from', 'to', 'label']);
const STRICT_PAYLOAD_TOP_KEYS = new Set(['nodes', 'edges']);
const ENVELOPE_TOP_KEYS = new Set([
  'id',
  'title',
  'diagram_type',
  'domain',
  'layout',
  'caption',
  'nodes',
  'edges',
  'renderer_metadata',
  'uncertainties',
  'verification',
  'source',
  'not_from_pdf',
]);

export {
  crossCheckExplanationAndDiagram,
  findDuplicateComponentConflicts,
  isAbstractNonEntityNodeLabel,
  normalizeCanonicalEquipmentKey,
  normalizeDiagramMedium,
  normalizeDuplicateAliasNodes,
  understandDiagramRequest,
  validateAndRepairDiagram,
};
export type { DiagramValidationOutcome };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function encodeUtf8Base64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeUtf8Base64Url(encoded: string): string | null {
  try {
    const padded = encoded.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const base64 = padded + '='.repeat(padLen);
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

export function formatStructuredDiagramToken(spec: StructuredTutorDiagramSpec): string {
  return `[[STRUCTURED_DIAGRAM:${encodeUtf8Base64Url(JSON.stringify(spec))}]]`;
}

/**
 * Migrates previously persisted legacy `[[STRUCTURED_DIAGRAM:...]]` payloads
 * (which used node fields like `role`/`sublabel`/`circuit`/`medium`/`row`/`col`
 * or `circuits`) cleanly into strict `{ id, label, group }` nodes, `{ from, to, label }`
 * edges, and container-level `renderer_metadata` so old saved conversations still render.
 */
function migrateLegacyPersistedDiagramSpec(raw: unknown): Record<string, unknown> | null {
  if (!isPlainObject(raw) || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) {
    return null;
  }

  const hasLegacyFields =
    'circuits' in raw ||
    'systems' in raw ||
    raw.nodes.some(
      (n) =>
        isPlainObject(n) &&
        Object.keys(n).some((k) => !STRICT_NODE_KEYS.has(k)),
    ) ||
    raw.edges.some(
      (e) =>
        isPlainObject(e) &&
        Object.keys(e).some((k) => !STRICT_EDGE_KEYS.has(k)),
    );

  if (!hasLegacyFields) return raw;

  const groupLabels: Record<string, string> = {};
  if (Array.isArray(raw.circuits)) {
    for (const c of raw.circuits) {
      if (isPlainObject(c) && typeof c.id === 'string' && typeof c.label === 'string') {
        groupLabels[c.id.trim()] = c.label.trim();
      }
    }
  }

  const decisionNodeIds: string[] = [];
  const terminalNodeIds: string[] = [];
  const migratedNodes: StructuredDiagramNode[] = [];
  for (const rawNode of raw.nodes) {
    if (!isPlainObject(rawNode)) continue;
    const id = typeof rawNode.id === 'string' ? rawNode.id.trim() : '';
    const label = typeof rawNode.label === 'string' ? cleanDiagramLabel(rawNode.label, 80) : '';
    const groupRaw =
      typeof rawNode.group === 'string' && rawNode.group.trim()
        ? rawNode.group
        : typeof rawNode.circuit === 'string' && rawNode.circuit.trim()
          ? rawNode.circuit
          : typeof rawNode.medium === 'string' && rawNode.medium.trim()
            ? rawNode.medium
            : 'main';
    const group = cleanDiagramLabel(groupRaw, 48) || 'main';
    if (!id || !label) continue;

    if (rawNode.role === 'decision' || /\?\s*$/.test(label)) {
      decisionNodeIds.push(id);
    }
    if (
      rawNode.role === 'input' ||
      rawNode.role === 'output' ||
      /^\s*(?:start|begin|end|stop|return\b|exit|terminate)\b/i.test(label)
    ) {
      terminalNodeIds.push(id);
    }
    migratedNodes.push({ id, label, group });
  }

  const feedbackEdgeKeys: string[] = [];
  const signalEdgeKeys: string[] = [];
  const bidirectionalEdgeKeys: string[] = [];
  const migratedEdges: StructuredDiagramEdge[] = [];
  for (const rawEdge of raw.edges) {
    if (!isPlainObject(rawEdge)) continue;
    const from = typeof rawEdge.from === 'string' ? rawEdge.from.trim() : '';
    const to = typeof rawEdge.to === 'string' ? rawEdge.to.trim() : '';
    const label = typeof rawEdge.label === 'string' ? cleanDiagramLabel(rawEdge.label, 64) : '';
    if (!from || !to) continue;

    const key = `${from}->${to}`;
    if (rawEdge.kind === 'feedback') feedbackEdgeKeys.push(key);
    if (rawEdge.kind === 'signal') signalEdgeKeys.push(key);
    if (rawEdge.kind === 'bidirectional' || rawEdge.direction === 'bidirectional') {
      bidirectionalEdgeKeys.push(key);
    }
    migratedEdges.push({ from, to, label });
  }

  const rendererMetadata: StructuredDiagramRendererMetadata = {
    ...(isPlainObject(raw.renderer_metadata) ? (raw.renderer_metadata as StructuredDiagramRendererMetadata) : {}),
    ...(decisionNodeIds.length > 0 ? { decision_node_ids: decisionNodeIds } : {}),
    ...(terminalNodeIds.length > 0 ? { terminal_node_ids: terminalNodeIds } : {}),
    ...(feedbackEdgeKeys.length > 0 ? { feedback_edge_keys: feedbackEdgeKeys } : {}),
    ...(signalEdgeKeys.length > 0 ? { signal_edge_keys: signalEdgeKeys } : {}),
    ...(bidirectionalEdgeKeys.length > 0 ? { bidirectional_edge_keys: bidirectionalEdgeKeys } : {}),
    ...(Object.keys(groupLabels).length >= 2 ? { group_labels: groupLabels } : {}),
  };

  return {
    ...(typeof raw.id === 'string' ? { id: raw.id } : {}),
    ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
    ...(typeof raw.diagram_type === 'string' ? { diagram_type: raw.diagram_type } : {}),
    ...(typeof raw.domain === 'string' ? { domain: raw.domain } : {}),
    ...(typeof raw.layout === 'string' ? { layout: raw.layout } : {}),
    ...(typeof raw.caption === 'string' ? { caption: raw.caption } : {}),
    nodes: migratedNodes,
    edges: migratedEdges,
    ...(Object.keys(rendererMetadata).length > 0 ? { renderer_metadata: rendererMetadata } : {}),
    ...(Array.isArray(raw.uncertainties) ? { uncertainties: raw.uncertainties } : {}),
    ...(isPlainObject(raw.verification) ? { verification: raw.verification } : {}),
    source: 'ai_generated',
    ...(raw.not_from_pdf === true ? { not_from_pdf: true } : {}),
  };
}

export function decodeStructuredDiagramToken(line: string): StructuredTutorDiagramSpec | null {
  const match = line.trim().match(/^\[\[STRUCTURED_DIAGRAM:([A-Za-z0-9_-]+)\]\]$/);
  if (!match) return null;
  const json = decodeUtf8Base64Url(match[1]);
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as unknown;
    const migrated = migrateLegacyPersistedDiagramSpec(parsed);
    if (!migrated) return null;
    const directStrict = normalizeStructuredDiagramSpec(migrated, {
      allowEnvelopeMetadata: true,
      rejectDuplicates: true,
      skipRepair: true,
    });
    if (directStrict) return directStrict;

    // For previously persisted tokens with minor alias duplicates (e.g. "Turbine" + "Steam Turbine"),
    // safely normalize aliases on read rather than losing the user's saved diagram entirely.
    return normalizeStructuredDiagramSpec(migrated, {
      allowEnvelopeMetadata: true,
      rejectDuplicates: false,
      skipRepair: false,
    });
  } catch {
    return null;
  }
}

export function inferStructuredDiagramType(question: string): StructuredDiagramType {
  return understandDiagramRequest(question).diagramType;
}

function cleanDiagramLabel(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[┌┐└┘├┤┬┴┼╔╗╚╝╠╣╦╩╬═│]/g, ' ')
    .replace(/\+[-=]+\+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Strict schema & structural validator implementing Section 2 + Rule A/B/C:
 * - Enforces additionalProperties: false on nodes[*], edges[*], and (by default) root object.
 * - Rejects duplicate node IDs and duplicate/alias equipment names (Rule B).
 * - Rejects abstract heading/process nodes (Rule A).
 * - Rejects invalid edge endpoints, self-loops, and missing connections (Rule C).
 * - Never silently invents connections.
 */
export function normalizeDiagramNodeId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

export function sanitizeRawDiagramCandidate(
  rawCandidate: unknown,
  context?: { question?: string; diagramType?: StructuredDiagramType },
): Record<string, unknown> | null {
  let current: unknown = rawCandidate;
  for (let depth = 0; depth < 4 && isPlainObject(current); depth += 1) {
    if (Array.isArray(current.nodes) && (Array.isArray(current.edges) || Array.isArray(current.connections) || Array.isArray(current.links))) {
      break;
    }
    const wrapperKey = ['diagram_spec', 'diagram', 'structured_diagram', 'flowchart', 'graph', 'data', 'result']
      .find((key) => isPlainObject((current as Record<string, unknown>)[key]));
    if (!wrapperKey) break;
    current = (current as Record<string, unknown>)[wrapperKey];
  }

  if (!isPlainObject(current)) return null;
  const rawNodes = Array.isArray(current.nodes) ? current.nodes : null;
  const rawEdges = Array.isArray(current.edges)
    ? current.edges
    : Array.isArray(current.connections)
      ? current.connections
      : Array.isArray(current.links)
        ? current.links
        : null;

  if (!rawNodes || !rawEdges) return null;

  const analysis = context?.question
    ? understandDiagramRequest(context.question)
    : null;
  const defaultGroup =
    context?.diagramType === 'flowchart' || analysis?.diagramType === 'flowchart'
      ? 'flow'
      : analysis?.domain === 'networking'
        ? 'network'
        : 'main';

  const usedIds = new Set<string>();
  const usedNormIds = new Set<string>();
  const rawIdOrLabelToResolvedId = new Map<string, string>();
  const sanitizedNodes: Array<{ id: string; label: string; group: string }> = [];

  for (let i = 0; i < rawNodes.length; i += 1) {
    const item = rawNodes[i];
    if (!isPlainObject(item)) continue;
    const rawLabel =
      typeof item.label === 'string' && item.label.trim()
        ? item.label
        : typeof item.name === 'string' && item.name.trim()
          ? item.name
          : typeof item.title === 'string' && item.title.trim()
            ? item.title
            : typeof item.text === 'string' && item.text.trim()
              ? item.text
              : '';
    const label = cleanDiagramLabel(rawLabel, 80);
    if (!label) continue;

    const rawId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : '';
    let id = (rawId || label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || `node_${i + 1}`)
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 40);
    if (!id) id = `node_${i + 1}`;
    let normId = normalizeDiagramNodeId(id) || `node_${i + 1}`;
    while (usedIds.has(id) || usedNormIds.has(normId)) {
      id = `${id.slice(0, 34)}_${i + 1}`;
      normId = normalizeDiagramNodeId(id) || `node_${i + 1}`;
    }
    usedIds.add(id);
    usedNormIds.add(normId);

    if (rawId && !rawIdOrLabelToResolvedId.has(rawId.toLowerCase())) {
      rawIdOrLabelToResolvedId.set(rawId.toLowerCase(), id);
    }
    if (!rawIdOrLabelToResolvedId.has(label.toLowerCase())) {
      rawIdOrLabelToResolvedId.set(label.toLowerCase(), id);
    }

    const rawGroup =
      typeof item.group === 'string' && item.group.trim()
        ? item.group
        : typeof item.circuit === 'string' && item.circuit.trim()
          ? item.circuit
          : typeof item.subsystem === 'string' && item.subsystem.trim()
            ? item.subsystem
            : typeof item.category === 'string' && item.category.trim()
              ? item.category
              : typeof item.type === 'string' && item.type.trim()
                ? item.type
                : defaultGroup;
    const group = cleanDiagramLabel(rawGroup, 48) || defaultGroup;

    sanitizedNodes.push({ id, label, group });
  }

  const sanitizedEdges: Array<{ from: string; to: string; label: string }> = [];
  for (const item of rawEdges) {
    if (!isPlainObject(item)) continue;
    const rawFrom =
      typeof item.from === 'string' && item.from.trim()
        ? item.from
        : typeof item.source === 'string' && item.source.trim()
          ? item.source
          : '';
    const rawTo =
      typeof item.to === 'string' && item.to.trim()
        ? item.to
        : typeof item.target === 'string' && item.target.trim()
          ? item.target
          : '';
    if (!rawFrom || !rawTo) continue;

    const from =
      rawIdOrLabelToResolvedId.get(rawFrom.trim().toLowerCase()) ||
      rawFrom.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
    const to =
      rawIdOrLabelToResolvedId.get(rawTo.trim().toLowerCase()) ||
      rawTo.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
    const rawEdgeLabel =
      typeof item.label === 'string'
        ? item.label
        : typeof item.description === 'string'
          ? item.description
          : '';

    sanitizedEdges.push({
      from,
      to,
      label: cleanDiagramLabel(rawEdgeLabel, 64),
    });
  }

  return {
    nodes: sanitizedNodes,
    edges: sanitizedEdges,
  };
}

export function validateStrictDiagramJson(
  raw: unknown,
  options?: {
    allowEnvelopeMetadata?: boolean;
    diagramType?: StructuredDiagramType;
    rejectDuplicates?: boolean;
    rejectAbstractNodes?: boolean;
    allowedSelfLoopKeys?: Set<string>;
  },
): StrictDiagramValidationResult {
  const errors: string[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['Diagram JSON must be an object containing "nodes" and "edges".'], payload: null };
  }

  const allowedTop = options?.allowEnvelopeMetadata ? ENVELOPE_TOP_KEYS : STRICT_PAYLOAD_TOP_KEYS;
  for (const key of Object.keys(raw)) {
    if (!allowedTop.has(key)) {
      errors.push(`Unexpected property "${key}" at diagram root (additionalProperties: false).`);
    }
  }

  if (!Array.isArray(raw.nodes)) {
    errors.push('Missing or non-array "nodes" property.');
    return { ok: false, errors, payload: null };
  }
  if (!Array.isArray(raw.edges)) {
    errors.push('Missing or non-array "edges" property.');
    return { ok: false, errors, payload: null };
  }

  const nodes: StructuredDiagramNode[] = [];
  const seenIds = new Set<string>();
  const seenNormalizedIds = new Set<string>();

  for (let i = 0; i < raw.nodes.length; i += 1) {
    const entry = raw.nodes[i];
    if (!isPlainObject(entry)) {
      errors.push(`Node at index ${i} must be an object.`);
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (!STRICT_NODE_KEYS.has(key)) {
        errors.push(`Node at index ${i} contains unexpected property "${key}" (only id, label, group allowed).`);
      }
    }
    if (typeof entry.id !== 'string' || !entry.id.trim()) {
      errors.push(`Node at index ${i} is missing a non-empty string "id".`);
      continue;
    }
    if (typeof entry.label !== 'string' || !entry.label.trim()) {
      errors.push(`Node "${entry.id}" is missing a non-empty string "label".`);
      continue;
    }
    if (typeof entry.group !== 'string' || !entry.group.trim()) {
      errors.push(`Node "${entry.id}" is missing a non-empty string "group".`);
      continue;
    }

    const id = entry.id.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
    const normId = normalizeDiagramNodeId(id);
    const label = cleanDiagramLabel(entry.label, 80);
    const group = cleanDiagramLabel(entry.group, 48);

    if (seenIds.has(id)) {
      errors.push(`Duplicate node id "${id}" detected.`);
      continue;
    }
    if (normId && seenNormalizedIds.has(normId)) {
      errors.push(`Normalized node id collision for "${id}" detected.`);
      continue;
    }
    seenIds.add(id);
    if (normId) seenNormalizedIds.add(normId);

    if (options?.rejectAbstractNodes !== false) {
      const abstractCheck = isAbstractNonEntityNodeLabel(label, options?.diagramType);
      if (abstractCheck.isAbstract) {
        errors.push(abstractCheck.reason || `Node "${label}" is an abstract heading/process rather than an entity.`);
      }
    }

    nodes.push({ id, label, group });
  }

  if (nodes.length < 2) {
    errors.push('Diagram must contain at least 2 valid nodes.');
  }

  if (options?.rejectDuplicates !== false && nodes.length >= 2) {
    const conflicts = findDuplicateComponentConflicts(nodes);
    for (const conflict of conflicts) {
      errors.push(
        `Duplicate/alias component "${conflict.duplicateLabel}" duplicates "${conflict.keptLabel}".`,
      );
    }
  }

  const edges: StructuredDiagramEdge[] = [];
  if (nodes.length >= 2 && raw.edges.length === 0) {
    errors.push('Missing explicit connections in "edges": nodes cannot exist without explicit edges.');
  }

  for (let i = 0; i < raw.edges.length; i += 1) {
    const entry = raw.edges[i];
    if (!isPlainObject(entry)) {
      errors.push(`Edge at index ${i} must be an object.`);
      continue;
    }
    for (const key of Object.keys(entry)) {
      if (!STRICT_EDGE_KEYS.has(key)) {
        errors.push(`Edge at index ${i} contains unexpected property "${key}" (only from, to, label allowed).`);
      }
    }
    if (typeof entry.from !== 'string' || !entry.from.trim()) {
      errors.push(`Edge at index ${i} is missing non-empty string "from".`);
      continue;
    }
    if (typeof entry.to !== 'string' || !entry.to.trim()) {
      errors.push(`Edge at index ${i} is missing non-empty string "to".`);
      continue;
    }
    if (typeof entry.label !== 'string') {
      errors.push(`Edge at index ${i} must include string "label".`);
      continue;
    }

    const from = entry.from.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
    const to = entry.to.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
    const label = cleanDiagramLabel(entry.label, 64);

    if (!seenIds.has(from)) {
      errors.push(`Edge references missing "from" node id "${from}".`);
      continue;
    }
    if (!seenIds.has(to)) {
      errors.push(`Edge references missing "to" node id "${to}".`);
      continue;
    }
    if (from === to || normalizeDiagramNodeId(from) === normalizeDiagramNodeId(to)) {
      const allowedKey = options?.allowedSelfLoopKeys?.has(`${from}->${to}`);
      if (!allowedKey) {
        errors.push(`Self-loop edge on "${from}" is invalid.`);
        continue;
      }
    }

    edges.push({ from, to, label });
  }

  if (errors.length > 0) {
    return { ok: false, errors, payload: null };
  }

  return {
    ok: true,
    errors: [],
    payload: { nodes, edges },
  };
}

export function validateAndRepairTechnicalDiagramSpec(
  spec: StructuredTutorDiagramSpec,
  context?: { question?: string; answerText?: string; rejectDuplicates?: boolean },
): StructuredTutorDiagramSpec {
  return validateAndRepairDiagram(spec, context).spec;
}

export function normalizeStructuredDiagramSpec(
  raw: unknown,
  options?: {
    fallbackTitle?: string;
    fallbackType?: StructuredDiagramType;
    notFromPdf?: boolean;
    question?: string;
    answerText?: string;
    allowEnvelopeMetadata?: boolean;
    rejectDuplicates?: boolean;
    skipRepair?: boolean;
    allowedSelfLoopKeys?: Set<string>;
  },
): StructuredTutorDiagramSpec | null {
  if (!isPlainObject(raw)) return null;

  const diagramAnalysis = understandDiagramRequest(
    options?.question || (typeof raw.title === 'string' ? raw.title : '') || '',
    options?.answerText || '',
  );
  const rawType = typeof raw.diagram_type === 'string' ? raw.diagram_type.trim().toLowerCase() : '';
  const diagramType: StructuredDiagramType = VALID_DIAGRAM_TYPES.has(rawType as StructuredDiagramType)
    ? (rawType as StructuredDiagramType)
    : options?.fallbackType || diagramAnalysis.diagramType;

  const persistedAllowedLoops =
    isPlainObject(raw.renderer_metadata) &&
    Array.isArray(raw.renderer_metadata.validated_self_loop_keys)
      ? new Set(
          raw.renderer_metadata.validated_self_loop_keys.filter(
            (k): k is string => typeof k === 'string',
          ),
        )
      : undefined;

  // Enforce strict schema on nodes[*], edges[*], and (when requested) top-level payload
  const strictCheck = validateStrictDiagramJson(raw, {
    allowEnvelopeMetadata: options?.allowEnvelopeMetadata ?? true,
    diagramType,
    rejectDuplicates: options?.rejectDuplicates ?? false,
    rejectAbstractNodes: true,
    allowedSelfLoopKeys: options?.allowedSelfLoopKeys || persistedAllowedLoops,
  });

  if (!strictCheck.ok || !strictCheck.payload) {
    return null;
  }

  const rawLayout = typeof raw.layout === 'string' ? raw.layout.trim().toLowerCase() : '';
  const layout: StructuredDiagramLayout = VALID_LAYOUTS.has(rawLayout as StructuredDiagramLayout)
    ? (rawLayout as StructuredDiagramLayout)
    : diagramType === 'layered'
      ? 'layered'
      : diagramType === 'flowchart'
        ? 'vertical'
        : diagramAnalysis.layout;

  const titleFromQuestion = (options?.question || '')
    .replace(/^(?:explain|draw|sketch|show|describe)\s+(?:the\s+)?/i, '')
    .replace(/\b(?:with\s+(?:a\s+)?(?:neat\s+)?(?:labelled|labeled)?\s*diagram|for\s+\d+\s*marks?)\b/gi, '')
    .replace(/[?.!]+$/g, '')
    .trim();

  const title =
    cleanDiagramLabel(raw.title, 120) ||
    cleanDiagramLabel(options?.fallbackTitle, 120) ||
    (titleFromQuestion
      ? `${titleFromQuestion.charAt(0).toUpperCase()}${titleFromQuestion.slice(1)}`
      : 'Structured Diagram');

  const caption = cleanDiagramLabel(raw.caption, 220);
  const notFromPdf = options?.notFromPdf ?? raw.not_from_pdf === true;
  const rawUncertainties = Array.isArray(raw.uncertainties)
    ? raw.uncertainties
        .map((u) => cleanDiagramLabel(u, 160))
        .filter(Boolean)
        .slice(0, 3)
    : [];

  const envelopeSpec: StructuredTutorDiagramSpec = {
    id: typeof raw.id === 'string' && /^[a-zA-Z0-9_-]{3,40}$/.test(raw.id) ? raw.id : 'gen-diagram-1',
    title,
    diagram_type: diagramType,
    domain: diagramAnalysis.domain,
    layout,
    ...(caption ? { caption } : {}),
    nodes: strictCheck.payload.nodes,
    edges: strictCheck.payload.edges,
    ...(isPlainObject(raw.renderer_metadata)
      ? { renderer_metadata: raw.renderer_metadata as StructuredDiagramRendererMetadata }
      : {}),
    ...(rawUncertainties.length > 0 ? { uncertainties: rawUncertainties } : {}),
    source: 'ai_generated',
    ...(notFromPdf ? { not_from_pdf: true } : {}),
  };

  if (options?.skipRepair) {
    return envelopeSpec;
  }

  const outcome = validateAndRepairDiagram(envelopeSpec, {
    question: options?.question,
    answerText: options?.answerText,
    rejectDuplicates: options?.rejectDuplicates,
  });

  if (options?.rejectDuplicates && outcome.issues.some((i) => i.code === 'duplicate_component')) {
    return null;
  }

  return outcome.spec;
}

/**
 * Computes pure visual coordinates for validated nodes & edges.
 * - Preserves `spec.nodes` and `spec.edges` 1-to-1 (NEVER invents, merges, or removes edges).
 * - Uses `node.group` for visual lane organization ONLY (NEVER creates group bus connections).
 */
export function computeDiagramGeometry(spec: StructuredTutorDiagramSpec): ComputedDiagramGeometry {
  const maxLabelLen = spec.nodes.reduce((max, n) => Math.max(max, n.label.length), 0);
  const nodeW = maxLabelLen > 34 ? 222 : 206;
  const nodeH = maxLabelLen > 44 ? 92 : 78;
  const gapX = 160;
  const gapY = 90;
  const padX = 44;
  const padY = 52;

  const feedbackEdgeSet = new Set(spec.renderer_metadata?.feedback_edge_keys || []);
  const isFeedbackEdge = (e: StructuredDiagramEdge) =>
    feedbackEdgeSet.has(`${e.from}->${e.to}`) ||
    /\b(?:feedback|return|retry|after\s+swap|next\s+step|loop|heated\s+cooling|condensate|feedwater)\b/i.test(
      e.label,
    );

  const coordsById = new Map<string, { row: number; col: number }>();
  const usedCoords = new Set<string>();
  const maxPlacedColInPreviousGroups = (map: Map<string, { row: number; col: number }>) => {
    let maxC = 0;
    for (const p of map.values()) {
      if (p.col > maxC) maxC = p.col;
    }
    return maxC;
  };
  const assignCoord = (id: string, targetRow: number, targetCol: number) => {
    let row = Math.max(0, targetRow);
    let col = Math.max(0, targetCol);
    while (usedCoords.has(`${row}:${col}`)) {
      row += 1;
    }
    usedCoords.add(`${row}:${col}`);
    coordsById.set(id, { row, col });
  };

  const uniqueGroups: string[] = [];
  for (const n of spec.nodes) {
    if (n.group && !uniqueGroups.includes(n.group)) uniqueGroups.push(n.group);
  }

  if (spec.layout === 'layered') {
    spec.nodes.forEach((node, idx) => {
      assignCoord(node.id, idx, 0);
    });
  } else if (spec.layout === 'vertical') {
    // Topological BFS layer depth so flowchart decision branches spread horizontally without overlapping
    const adj = new Map<string, string[]>();
    const inDeg = new Map<string, number>();
    for (const n of spec.nodes) {
      adj.set(n.id, []);
      inDeg.set(n.id, 0);
    }
    for (const e of spec.edges) {
      if (isFeedbackEdge(e)) continue;
      adj.get(e.from)?.push(e.to);
      inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
    }
    const queue = spec.nodes.filter((n) => (inDeg.get(n.id) || 0) === 0).map((n) => n.id);
    if (queue.length === 0 && spec.nodes.length > 0) queue.push(spec.nodes[0].id);
    const depthById = new Map<string, number>();
    for (const qId of queue) depthById.set(qId, 0);

    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      const d = depthById.get(curr) ?? 0;
      for (const nxt of adj.get(curr) || []) {
        if (!depthById.has(nxt)) {
          depthById.set(nxt, d + 1);
          queue.push(nxt);
        }
      }
    }
    let nextDepth = Math.max(0, ...depthById.values()) + 1;
    for (const n of spec.nodes) {
      if (!depthById.has(n.id)) depthById.set(n.id, nextDepth++);
    }
    const rowBuckets = new Map<number, StructuredDiagramNode[]>();
    for (const n of spec.nodes) {
      const d = depthById.get(n.id) ?? 0;
      const bucket = rowBuckets.get(d) || [];
      bucket.push(n);
      rowBuckets.set(d, bucket);
    }
    for (const [d, bucket] of rowBuckets.entries()) {
      const sortedBucket =
        d === 0 || bucket.length <= 1
          ? bucket
          : [...bucket].sort((a, b) => {
              const avgParentCol = (nodeId: string) => {
                const parentCols = spec.edges
                  .filter((e) => e.to === nodeId && !isFeedbackEdge(e) && coordsById.has(e.from))
                  .map((e) => coordsById.get(e.from)!.col);
                if (parentCols.length === 0) return Number.MAX_SAFE_INTEGER;
                return parentCols.reduce((sum, c) => sum + c, 0) / parentCols.length;
              };
              const pa = avgParentCol(a.id);
              const pb = avgParentCol(b.id);
              if (pa !== pb) return pa - pb;
              return bucket.indexOf(a) - bucket.indexOf(b);
            });
      sortedBucket.forEach((n, colIdx) => {
        assignCoord(n.id, d, colIdx);
      });
    }
  } else if (uniqueGroups.length >= 2) {
    // Multi-subsystem layout preserving explicit parallel branches within each visual group lane
    const laneNodes = new Map<string, StructuredDiagramNode[]>();
    for (const g of uniqueGroups) laneNodes.set(g, []);
    for (const n of spec.nodes) {
      laneNodes.get(n.group)!.push(n);
    }

    let baseRow = 0;
    uniqueGroups.forEach((gid, groupIdx) => {
      const members = laneNodes.get(gid) || [];
      const memberSet = new Set(members.map((m) => m.id));
      const inDeg = new Map<string, number>(members.map((m) => [m.id, 0]));
      const adj = new Map<string, string[]>(members.map((m) => [m.id, []]));
      for (const e of spec.edges) {
        if (isFeedbackEdge(e)) continue;
        if (memberSet.has(e.from) && memberSet.has(e.to)) {
          adj.get(e.from)!.push(e.to);
          inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
        }
      }

      const depthById = new Map<string, number>();
      const seeds = members.filter((m) => (inDeg.get(m.id) || 0) === 0);
      const q: Array<{ node: StructuredDiagramNode; depth: number }> = (
        seeds.length > 0 ? seeds : members.slice(0, 1)
      ).map((node) => ({ node, depth: 0 }));
      for (const entry of q) depthById.set(entry.node.id, 0);

      let head = 0;
      while (head < q.length) {
        const { node, depth } = q[head++];
        for (const nxtId of adj.get(node.id) || []) {
          const nxtNode = members.find((m) => m.id === nxtId);
          if (!nxtNode) continue;
          const nextDepth = depth + 1;
          if (!depthById.has(nxtId)) {
            depthById.set(nxtId, nextDepth);
            q.push({ node: nxtNode, depth: nextDepth });
          }
        }
      }

      let fallbackCol = Math.max(-1, ...depthById.values()) + 1;
      for (const m of members) {
        if (!depthById.has(m.id)) {
          depthById.set(m.id, fallbackCol);
          fallbackCol += 1;
        }
      }

      // Group members by horizontal column depth so parallel branches stack neatly vertically
      const depthBuckets = new Map<number, StructuredDiagramNode[]>();
      for (const m of members) {
        const d = depthById.get(m.id) ?? 0;
        const arr = depthBuckets.get(d) || [];
        arr.push(m);
        depthBuckets.set(d, arr);
      }

      let startCol = 0;
      let laneStartRow = baseRow;
      const firstDepthNodes = depthBuckets.get(0) || [];
      let placedHorizontallyAfterTerminalBridge = false;
      if (groupIdx > 0 && firstDepthNodes.length > 0) {
        const firstDepthSet = new Set(firstDepthNodes.map((n) => n.id));
        const bridgeEdge = spec.edges.find(
          (e) => firstDepthSet.has(e.to) && coordsById.has(e.from) && !isFeedbackEdge(e),
        );
        if (bridgeEdge) {
          const fromPos = coordsById.get(bridgeEdge.from)!;
          const fromNode = spec.nodes.find((n) => n.id === bridgeEdge.from);
          const hasSameGroupRightSuccessor = spec.edges.some((e) => {
            if (e.from !== bridgeEdge.from || isFeedbackEdge(e)) return false;
            const target = spec.nodes.find((n) => n.id === e.to);
            return Boolean(target && fromNode && target.group === fromNode.group);
          });
          if (!hasSameGroupRightSuccessor && spec.layout !== 'vertical') {
            startCol = fromPos.col + 1;
            const colBusy = members.some((_, idx) =>
              usedCoords.has(`${Math.max(0, fromPos.row - Math.floor(members.length / 2)) + idx}:${startCol}`),
            );
            if (!colBusy && fromPos.col === maxPlacedColInPreviousGroups(coordsById)) {
              laneStartRow = Math.max(0, fromPos.row - Math.floor(firstDepthNodes.length / 2));
              placedHorizontallyAfterTerminalBridge = true;
            }
          } else {
            startCol = fromPos.col;
          }
        }
      }

      let maxSubRows = 1;
      for (const [d, bucket] of depthBuckets.entries()) {
        if (bucket.length > maxSubRows) maxSubRows = bucket.length;
        bucket.forEach((node, subRowIdx) => {
          assignCoord(node.id, laneStartRow + subRowIdx, startCol + d);
        });
      }
      baseRow = placedHorizontallyAfterTerminalBridge
        ? Math.max(baseRow, laneStartRow + maxSubRows)
        : baseRow + maxSubRows;
    });
  } else {
    // Topological ordering inside a single visual group + clean lower return row for cycle/feedback paths
    const inDeg = new Map<string, number>(spec.nodes.map((n) => [n.id, 0]));
    const adj = new Map<string, string[]>(spec.nodes.map((n) => [n.id, []]));
    const feedbackSourceIds = new Set<string>();

    for (const e of spec.edges) {
      if (isFeedbackEdge(e)) {
        feedbackSourceIds.add(e.from);
        continue;
      }
      adj.get(e.from)?.push(e.to);
      inDeg.set(e.to, (inDeg.get(e.to) || 0) + 1);
    }

    const orderedForward: StructuredDiagramNode[] = [];
    const visited = new Set<string>();
    const seeds = spec.nodes.filter((n) => (inDeg.get(n.id) || 0) === 0);
    const q = seeds.length > 0 ? [...seeds] : spec.nodes.slice(0, 1);
    while (q.length > 0) {
      const cur = q.shift()!;
      if (visited.has(cur.id)) continue;
      visited.add(cur.id);
      orderedForward.push(cur);
      for (const nxtId of adj.get(cur.id) || []) {
        const nxtNode = spec.nodes.find((m) => m.id === nxtId);
        if (nxtNode && !visited.has(nxtId)) q.push(nxtNode);
      }
    }
    for (const n of spec.nodes) {
      if (!visited.has(n.id)) orderedForward.push(n);
    }

    if (spec.layout === 'cycle' && orderedForward.length >= 4 && orderedForward.length <= 10) {
      const splitIdx = Math.ceil(orderedForward.length / 2);
      orderedForward.slice(0, splitIdx).forEach((node, colIdx) => {
        assignCoord(node.id, 0, colIdx);
      });
      const returnRowNodes = orderedForward.slice(splitIdx);
      returnRowNodes.forEach((node, idx) => {
        const col = Math.max(0, splitIdx - 1 - idx);
        assignCoord(node.id, 1, col);
      });
    } else {
      const mainNodes = orderedForward.filter((n) => !feedbackSourceIds.has(n.id) || orderedForward.length <= 3);
      const feedbackNodes = orderedForward.filter((n) => !mainNodes.includes(n));

      const maxPerRow = 5;
      mainNodes.forEach((node, idx) => {
        const row = Math.floor(idx / maxPerRow);
        const rawCol = idx % maxPerRow;
        const col = row % 2 === 1 ? maxPerRow - 1 - rawCol : rawCol;
        assignCoord(node.id, row, col);
      });

      const maxMainRow =
        mainNodes.length > 0 ? Math.max(...mainNodes.map((n) => coordsById.get(n.id)!.row)) : 0;
      const maxMainCol =
        mainNodes.length > 0 ? Math.max(...mainNodes.map((n) => coordsById.get(n.id)!.col)) : 0;

      feedbackNodes.forEach((node, idx) => {
        const col = Math.max(0, maxMainCol - idx);
        assignCoord(node.id, maxMainRow + 1, col);
      });
    }
  }

  let maxRow = 0;
  let maxCol = 0;
  for (const pos of coordsById.values()) {
    if (pos.row > maxRow) maxRow = pos.row;
    if (pos.col > maxCol) maxCol = pos.col;
  }

  const positionedNodes: PositionedDiagramNode[] = spec.nodes.map((node) => {
    const pos = coordsById.get(node.id) || { row: 0, col: 0 };
    return {
      ...node,
      gridRow: pos.row,
      gridCol: pos.col,
      x: padX + pos.col * (nodeW + gapX),
      y: padY + pos.row * (nodeH + gapY),
      width: nodeW,
      height: nodeH,
    };
  });

  const width = padX * 2 + (maxCol + 1) * nodeW + maxCol * gapX;
  const height = padY * 2 + (maxRow + 1) * nodeH + maxRow * gapY;

  return {
    width: Math.max(width, 340),
    height: Math.max(height, 180),
    nodes: positionedNodes,
    edges: spec.edges,
  };
}

// Compute ordered tree positions from topology. Never trust model-provided SVG or coordinates.
export function searchTreeLayout(spec: Pick<StructuredTutorDiagramSpec,'nodes'|'edges'>) {
  const {nodes,edges}=spec;
  if(nodes.length<2 || nodes.length>64 || edges.length!==nodes.length-1)return null;
  const keys=new Map(nodes.map(n=>[n.id,Number(n.label)]));
  if(keys.size!==nodes.length || nodes.some(n=>!/^[-+]?\d{1,9}$/.test(n.label)))return null;
  const roots=nodes.filter(n=>!edges.some(e=>e.to===n.id));
  if(roots.length!==1)return null;
  const seen=new Set<string>();
  const positions=new Map<string,{x:number;y:number;key:number}>();
  function visit(id:string,low:number,high:number,level:number):boolean {
    const key=keys.get(id);
    if(key===undefined || seen.has(id) || key<=low || key>=high)return false;
    seen.add(id);
    const children=edges.filter(e=>e.from===id);
    const left=children.filter(e=>keys.get(e.to)!<key);
    const right=children.filter(e=>keys.get(e.to)!>key);
    if(left.length>1 || right.length>1 || left.length+right.length!==children.length)return false;
    if(left.length && (/\bright\b/i.test(left[0].label)||!visit(left[0].to,low,key,level+1)))return false;
    positions.set(id,{key,x:64+positions.size*120,y:48+level*96});
    return !right.length || (!/\bleft\b/i.test(right[0].label)&&visit(right[0].to,key,high,level+1));
  }
  return visit(roots[0].id,-Infinity,Infinity,0) && seen.size===nodes.length ? positions : null;
}
