import {scientificTerms} from './aiTutorSpatial.ts';
import type {
  StructuredDiagramCircuitId,
  StructuredDiagramEdge,
  StructuredDiagramLayout,
  StructuredDiagramNode,
  StructuredDiagramRendererMetadata,
  StructuredDiagramSubjectDomain,
  StructuredDiagramType,
  StructuredTutorDiagramSpec,
} from './aiTutorDiagram.ts';

export type NodeSemanticCategory =
  | 'heat_source'
  | 'fluid_source'
  | 'fluid_conduit'
  | 'fluid_outlet'
  | 'cooling_device'
  | 'heat_exchanger'
  | 'prime_mover'
  | 'electrical_generator'
  | 'electrical_conversion'
  | 'electrical_switchyard_grid'
  | 'electrical_source'
  | 'electrical_rectifier_control'
  | 'electrical_load'
  | 'solar_collector'
  | 'cpu_control'
  | 'cpu_alu'
  | 'cpu_register'
  | 'memory'
  | 'io_input'
  | 'io_output'
  | 'network_layer'
  | 'database_entity'
  | 'database_attribute'
  | 'bio_deoxygenated'
  | 'bio_oxygenated'
  | 'bio_exchange'
  | 'cycle_stage'
  | 'decision'
  | 'start_entry'
  | 'end_exit'
  | 'generic';

export interface DiagramRequestAnalysis {
  domain: StructuredDiagramSubjectDomain;
  diagramType: StructuredDiagramType;
  layout: StructuredDiagramLayout;
  principles: string[];
}

export interface DuplicateComponentConflict {
  canonicalKey: string;
  keptId: string;
  keptLabel: string;
  duplicateId: string;
  duplicateLabel: string;
}

export interface DiagramValidationIssue {
  code:
    | 'self_loop'
    | 'duplicate_edge'
    | 'duplicate_component'
    | 'abstract_node'
    | 'missing_explicit_connections'
    | 'invalid_edge_endpoint'
    | 'isolated_node'
    | 'boundary_violation'
    | 'cooling_mix'
    | 'missing_transducer'
    | 'reversed_arrow'
    | 'flowchart_branching'
    | 'decision_missing_labels'
    | 'flowchart_entry_exit'
    | 'circuit_polarity'
    | 'layer_order'
    | 'architecture_bypass'
    | 'er_missing_relationship'
    | 'cycle_order'
    | 'missing_essential_component'
    | 'explanation_missing_component'
    | 'explanation_missing_edge'
    | 'explanation_contradiction'
    | 'supplementary_detail'
    | 'unsupported_diagram_element'
    | 'sequence_mismatch'
    | 'uncertain_connection';
  severity: 'error' | 'warning';
  message: string;
  from?: string;
  to?: string;
}

export interface ExplanationCrossCheckResult {
  extractedComponents: string[];
  extractedCausalEdges: Array<{ fromLabel: string; toLabel: string; phrase: string }>;
  missingComponents: string[];
  missingCausalEdges: Array<{ fromId: string; toId: string; fromLabel: string; toLabel: string; label: string }>;
  contradictions: Array<{
    fromId: string;
    toId: string;
    fromLabel: string;
    toLabel: string;
    diagramDirection: string;
    explanationDirection: string;
  }>;
  issues: DiagramValidationIssue[];
}

export interface DiagramValidationOutcome {
  valid: boolean;
  repaired: boolean;
  spec: StructuredTutorDiagramSpec;
  issues: DiagramValidationIssue[];
  fixesApplied: string[];
  uncertainties: string[];
  crossCheck: ExplanationCrossCheckResult;
}

const VALID_SYSTEM_MEDIUMS = new Set<StructuredDiagramCircuitId>([
  'steam',
  'electrical',
  'cooling',
  'water',
  'hydraulic',
  'mechanical',
  'thermal',
  'data',
  'control',
  'network',
  'database',
  'biological',
  'atmospheric',
  'chemical',
  'logical',
  'primary',
  'secondary',
]);

export function normalizeDiagramMedium(raw: unknown): StructuredDiagramCircuitId | undefined {
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (VALID_SYSTEM_MEDIUMS.has(v as StructuredDiagramCircuitId)) {
    return v as StructuredDiagramCircuitId;
  }
  if (/water|hydro|fluid/.test(v)) return 'water';
  if (/steam|vapor|rankine/.test(v)) return 'steam';
  if (/cool/.test(v)) return 'cooling';
  if (/mech|shaft|torque/.test(v)) return 'mechanical';
  if (/elec|power|grid|volt|dc|ac/.test(v)) return 'electrical';
  if (/therm|heat/.test(v)) return 'thermal';
  if (/net|osi|tcp/.test(v)) return 'network';
  if (/db|database|er|sql/.test(v)) return 'database';
  if (/bio|blood|anat/.test(v)) return 'biological';
  if (/ctrl|control|signal/.test(v)) return 'control';
  if (/data|bus|mem/.test(v)) return 'data';
  return undefined;
}

/**
 * Step 1: Universal question & subject-domain classifier using general academic
 * and engineering structure principles (never hardcoded per-question templates).
 */
export function understandDiagramRequest(
  question: string,
  contextText = '',
): DiagramRequestAnalysis {
  const combined = `${question} ${contextText}`.toLowerCase();

  let diagramType: StructuredDiagramType = 'process';
  if (/\b(?:binary search tree|bst)\b/i.test(question) && !/flow\s*chart/i.test(question)) {
    diagramType = 'concept';
  } else if (/\b(?:flowchart|flow\s*chart|algorithm|binary\s+search|bubble\s+sort|sorting|linear\s+search|recursion|decision\s+tree)\b/.test(combined)) {
    diagramType = 'flowchart';
  } else if (/\b(?:er\s+diagram|entity[- ]relationship|cardinality|foreign\s+key|primary\s+key|schema)\b/.test(combined)) {
    diagramType = 'er_diagram';
  } else if (/\b(?:uml|class\s+diagram|sequence\s+diagram|state\s+diagram|use\s+case)\b/.test(combined)) {
    diagramType = 'uml';
  } else if (/\b(?:osi\s+(?:reference\s+)?model|tcp\/ip\s+model|protocol\s+stack|layered\s+architecture)\b/.test(combined)) {
    diagramType = 'layered';
  } else if (/\b(?:concept\s+(?:diagram|map)|mind\s+map|relationship\s+between|interrelationship|hierarchy\s+of\s+concepts)\b/.test(combined)) {
    diagramType = 'concept';
  } else if (/\b(?:circuit|rectifier|diode|transistor|amplifier|op-?amp|logic\s+gate|resistor|capacitor|transformer)\b/.test(combined)) {
    diagramType = 'circuit';
  } else if (/\b(?:heart|circulatory|cell|nephron|kidney|neuron|leaf|photosynthesis|respiration|digestive|stomach|intestine|mitochondria|anatomy|human\s+eye)\b/.test(combined)) {
    diagramType = 'biological';
  } else if (/\b(?:architecture|von\s+neumann|cpu|alu|control\s+unit|microprocessor|operating\s+system|kernel|memory|client[- ]server|network(?:ing)?\s+(?:architecture|topology))\b/.test(combined)) {
    diagramType = 'architecture';
  } else if (/\b(?:power\s+plant|hydroelectric|thermal|nuclear|solar|wind|boiler|turbine|condenser|block\s+diagram|control\s+system|superheterodyne|reactor)\b/.test(combined)) {
    diagramType = 'engineering_block';
  }

  let domain: StructuredDiagramSubjectDomain = 'general';
  if (/\b(?:power\s+plant|hydroelectric|hydro\s+power|thermal\s+power|steam\s+power|nuclear\s+power|solar\s+power|photovoltaic|pv\s+array|turbine|generator|switchyard|penstock|tailrace)\b/.test(combined)) {
    domain = 'power_energy';
  } else if (/\b(?:rectifier|transformer|circuit|diode|transistor|resistor|capacitor|inductor|amplifier|oscillator|logic\s+gate)\b/.test(combined)) {
    domain = 'electrical_electronics';
  } else if (/\b(?:von\s+neumann|cpu|alu|control\s+unit|registers?|instruction\s+cycle|computer\s+system|computer\s+architecture)\b/.test(combined)) {
    domain = 'computer_architecture';
  } else if (/\b(?:operating\s+system|kernel|process\s+state|scheduler|paging|virtual\s+memory|deadlock)\b/.test(combined)) {
    domain = 'operating_systems';
  } else if (/\b(?:osi|tcp\/ip|router|firewall|switch|packet|subnet|protocol\s+stack|network(?:ing)?\s+(?:architecture|topology)|handshake)\b/.test(combined)) {
    domain = 'networking';
  } else if (/\b(?:er\s+diagram|entity[- ]relationship|database|schema|cardinality|1:n|m:n)\b/.test(combined)) {
    domain = 'database_er';
  } else if (/\b(?:uml|class\s+diagram|sequence\s+diagram|use\s+case|state\s+machine|sdlc|software\s+development\s+life\s*cycle)\b/.test(combined)) {
    domain = 'uml_software';
  } else if (diagramType === 'flowchart' || (diagramType !== 'concept' && /\b(?:binary\s+search|bubble\s+sort|algorithm|flowchart|pseudocode)\b/.test(combined))) {
    domain = 'algorithms_flowchart';
  } else if (diagramType === 'biological') {
    domain = 'biology_anatomy';
  } else if (/\b(?:water\s+cycle|hydrologic|carbon\s+cycle|nitrogen\s+cycle|ecosystem|wastewater|treatment\s+plant|scrubber|cyclone|environmental)\b/.test(combined)) {
    domain = 'earth_environment';
  } else if (/\b(?:chemical|reaction|distillation|haber|titration|electrolysis|polymer)\b/.test(combined)) {
    domain = 'chemistry_process';
  } else if (/\b(?:optics|wave|thermodynamic|carnot|pendulum|engine|mechanics)\b/.test(combined)) {
    domain = 'physics';
  } else if (/\b(?:stress|beam|foundation|bridge|truss|concrete|dam|hydraulic)\b/.test(combined)) {
    domain = 'mechanical_civil';
  }

  const isClosedCycle =
    /\b(?:water\s+cycle|carbon\s+cycle|nitrogen\s+cycle|cycle|circulation|closed[- ]loop|rankine|carnot|double\s+circulation|heart)\b/.test(combined);
  const layout: StructuredDiagramLayout =
    diagramType === 'layered'
      ? 'layered'
      : diagramType === 'flowchart'
        ? 'vertical'
        : isClosedCycle
          ? 'cycle'
          : 'horizontal';

  const principles: string[] = [
    'Represent ONLY physical equipment, structures, entities, or meaningful physical/algorithmic states as nodes.',
    'Use clear, domain-standard labels and explicit directional relationship labels on edges.',
    'Keep physical/logical systems visually grouped via node.group (never create implicit group bus connections).',
  ];

  if (domain === 'power_energy') {
    principles.push(
      'Separate fluid/water/steam, mechanical coupling (Turbine -> Generator), cooling/heat rejection, and electrical switchyard/transmission systems.',
      'Never connect hydraulic outlet structures (tailrace/draft tube) or cooling towers directly to electrical switchyard, transformer, or feedwater pump.',
    );
  } else if (domain === 'electrical_electronics') {
    principles.push(
      'Follow electrical energy and signal causality: Input/Source -> Conversion/Transformer/Diode -> Filter/Control -> Load/Output.',
    );
  } else if (domain === 'algorithms_flowchart' || diagramType === 'flowchart') {
    principles.push(
      'Include clear Start and Exit/Return nodes, and give every decision node at least two clearly labeled outgoing branches.',
    );
  } else if (domain === 'computer_architecture' || domain === 'operating_systems') {
    principles.push(
      'Distinguish Control signals from Data/Memory paths; Input feeds CPU/Memory and Memory/CPU drives Output.',
    );
  } else if (domain === 'networking') {
    principles.push(
      'Connect layered stacks sequentially layer-by-adjacent-layer without skipping intermediate layers.',
    );
  } else if (domain === 'database_er' || domain === 'uml_software') {
    principles.push(
      'Specify directional relationship/cardinality semantics (1:1, 1:N, M:N, extends, implements, uses) cleanly between entities/classes.',
    );
  } else if (domain === 'biology_anatomy' || domain === 'earth_environment') {
    principles.push(
      'Maintain true physiological or natural cycle sequence without reversing chambers/stages or breaking closed loops.',
    );
  }

  return { domain, diagramType, layout, principles };
}

/**
 * Rule A: Reject abstract non-entity headings, section titles, loop names, and
 * generic process/concept nominalizations so only physical equipment, concrete
 * entities, or meaningful physical/algorithmic states become nodes.
 */
export function isAbstractNonEntityNodeLabel(
  label: string,
  diagramType: StructuredDiagramType = 'process',
): { isAbstract: boolean; reason?: string } {
  const trimmed = label.replace(/\s+/g, ' ').trim();
  if (!trimmed) return { isAbstract: true, reason: 'Empty node label is not allowed.' };

  // Reject numbered/markdown heading remnants
  if (/^\s*(?:#{1,6}\s+|\d+[.)]\s+)/.test(trimmed) || /\*\*[^*]+\*\*/.test(trimmed)) {
    return {
      isAbstract: true,
      reason: `Node "${trimmed}" appears to be a Markdown heading or list item rather than a diagram entity.`,
    };
  }

  // Reject structural document section headings
  if (
    /^(?:diagram|explanation|working(?:\s+principle)?|operating\s+principle|components(?:\s*(?:&|and)\s*construction)?|introduction|overview|summary|conclusion|note|references|key\s+steps|working\s+mechanism|system\s+overview|block\s+diagram|flowchart)$/i.test(
      trimmed,
    )
  ) {
    return {
      isAbstract: true,
      reason: `Node "${trimmed}" is an abstract document section heading rather than a component/entity.`,
    };
  }

  // Reject group/loop/circuit titles accidentally placed as equipment boxes
  if (
    /\b(?:primary|secondary|tertiary|steam|water|cooling[-\s]*water|electrical|coolant|power)\s+(?:coolant\s+)?(?:loop|circuit|subsystem|system)\b$/i.test(
      trimmed,
    ) &&
    !/\b(?:operating\s+system|control\s+system|digestive\s+system|nervous\s+system|file\s+system|computer\s+system|solar\s+pv\s+system)\b/i.test(
      trimmed,
    )
  ) {
    return {
      isAbstract: true,
      reason: `Node "${trimmed}" names an abstract circuit or loop rather than physical equipment (loop names belong in "group").`,
    };
  }

  // Reject abstract energy/process/production nominalizations rather than physical equipment or states
  if (
    /\b(?:heat\s+production|energy\s+conversion|energy\s+transfer|heat\s+transfer|power\s+conversion|electricity\s+generation(?:\s+process)?|steam\s+generation(?:\s+process)?|power\s+generation(?:\s+process)?|working\s+principle|operating\s+principle|combustion\s+process|working\s+process|signal\s+conversion)\b/i.test(
      trimmed,
    ) ||
    (diagramType !== 'flowchart' &&
      diagramType !== 'concept' &&
      /\b(?:[a-z]+\s+)+(?:process|mechanism|principle)\s*$/i.test(trimmed))
  ) {
    return {
      isAbstract: true,
      reason: `Node "${trimmed}" describes an abstract process or energy conversion rather than physical equipment or a concrete state (describe processes on edge labels instead).`,
    };
  }

  return { isAbstract: false };
}

/**
 * Rule B: Canonical equipment/component key normalization & duplicate-role matching.
 * Normalizes synonymous equipment names (e.g. "Turbine" <-> "Steam Turbine",
 * "Reactor Vessel" <-> "Nuclear Reactor Vessel", "Generator" <-> "Electrical Generator")
 * while strictly keeping distinct equipment separate (e.g. "Feedwater Pump" vs
 * "Cooling Water Pump", "Small Intestine" vs "Large Intestine", "Pump 1" vs "Pump 2").
 */
export function normalizeCanonicalEquipmentKey(label: string): string {
  let clean = label
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\s/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!clean) return '';

  // Keep explicit numbered / directional / primary-secondary instances distinct immediately
  const hasDistinctQualifier =
    /\b(?:\d+|one|two|three|primary|secondary|tertiary|left|right|small|large|upper|lower|high|low|step[- ]?up|step[- ]?down|input|output|feed\s*water|feedwater|cooling\s*water|coolant|hydraulic|gas|wind|hydro|condensate|exhaust)\b/.test(
      clean,
    );

  // Explicit synonym family normalizations (only single-equipment aliases)
  if (/\b(?:nuclear\s+)?reactor\s+vessel\b/.test(clean)) {
    return 'reactor_vessel';
  }
  if (/^(?:(?:electrical?|ac)\s+)?generator$|^alternator$/.test(clean)) {
    return 'electrical_generator';
  }
  if (/^(?:steam\s+)?turbine$/.test(clean)) {
    return 'turbine_unit';
  }
  if (/^(?:steam\s+)?boiler$/.test(clean)) {
    return 'boiler_unit';
  }
  if (/^(?:surface\s+|steam\s+)?condenser$/.test(clean)) {
    return 'condenser_unit';
  }
  if (/^(?:main\s+)?memory$/.test(clean) || /^cpu$|^central\s+processing\s+unit$|^processor$/.test(clean)) {
    if (/memory/.test(clean)) return 'main_memory';
    return 'cpu_unit';
  }
  if (/^switch\s*yard$|^switchyard$/.test(clean)) {
    return 'switchyard';
  }
  if (/^tail\s*race$|^tailrace$/.test(clean)) {
    return 'tailrace';
  }

  if (!hasDistinctQualifier) {
    clean = clean.replace(/^(?:the|a|an)\s+/, '').trim();
  }

  return clean.replace(/\s+/g, '_');
}

export function findDuplicateComponentConflicts(
  nodes: StructuredDiagramNode[],
): DuplicateComponentConflict[] {
  const conflicts: DuplicateComponentConflict[] = [];
  const keptByKey = new Map<string, { id: string; label: string; group: string }>();

  for (const node of nodes) {
    const key = normalizeCanonicalEquipmentKey(node.label);
    if (!key) continue;
    const scopeKey = `${key}::${node.group.trim().toLowerCase()}`;
    const existingSameGroup = keptByKey.get(scopeKey);
    const existingGlobal = keptByKey.get(key);
    const existing = existingSameGroup || existingGlobal;

    if (existing) {
      conflicts.push({
        canonicalKey: key,
        keptId: existing.id,
        keptLabel: existing.label,
        duplicateId: node.id,
        duplicateLabel: node.label,
      });
      continue;
    }
    const record = { id: node.id, label: node.label, group: node.group };
    keptByKey.set(scopeKey, record);
    keptByKey.set(key, record);
  }

  return conflicts;
}

export function normalizeDuplicateAliasNodes(
  rawNodes: StructuredDiagramNode[],
  rawEdges: StructuredDiagramEdge[],
): {
  nodes: StructuredDiagramNode[];
  edges: StructuredDiagramEdge[];
  mergedCount: number;
  messages: string[];
} {
  const nodes: StructuredDiagramNode[] = [];
  const idRemap = new Map<string, string>();
  const keptByKey = new Map<string, StructuredDiagramNode>();
  const messages: string[] = [];

  for (const node of rawNodes) {
    const cleanLabel = node.label.replace(/\s+/g, ' ').trim();
    const key = normalizeCanonicalEquipmentKey(cleanLabel);
    const existing = key ? keptByKey.get(key) : undefined;
    if (existing) {
      idRemap.set(node.id, existing.id);
      // Prefer slightly more descriptive canonical form when aliases collapse (e.g. "Steam Turbine" over "Turbine")
      if (cleanLabel.length > existing.label.length && existing.label.toLowerCase() !== cleanLabel.toLowerCase()) {
        existing.label = cleanLabel;
      }
      messages.push(`Merged duplicate component "${node.label}" (${node.id} -> ${existing.id})`);
      continue;
    }
    const cleanNode: StructuredDiagramNode = {
      id: node.id.trim(),
      label: cleanLabel,
      group: node.group.trim(),
    };
    if (key) keptByKey.set(key, cleanNode);
    idRemap.set(cleanNode.id, cleanNode.id);
    nodes.push(cleanNode);
  }

  const edges = rawEdges.map((e) => ({
    from: idRemap.get(e.from) || e.from,
    to: idRemap.get(e.to) || e.to,
    label: e.label,
  }));

  return { nodes, edges, mergedCount: rawNodes.length - nodes.length, messages };
}

/**
 * Semantic role & medium classifier applied to strict nodes ({ id, label, group }).
 */
export function classifyDiagramNodeSemantics(
  node: Pick<StructuredDiagramNode, 'id' | 'label' | 'group'>,
  diagramType?: StructuredDiagramType,
): {
  category: NodeSemanticCategory;
  medium: StructuredDiagramCircuitId;
} {
  const s = `${node.id} ${node.label}`.toLowerCase();

  // Power / Hydraulic / Thermal / Electrical specifics
  if (/\b(?:tailrace|tail\s*race|discharge\s+channel|spillway|river\s+outlet)\b/.test(s)) {
    return { category: 'fluid_outlet', medium: 'water' };
  }
  if (/\b(?:reservoir|dam|forebay|intake|catchment|headwater)\b/.test(s)) {
    return { category: 'fluid_source', medium: 'water' };
  }
  if (/\b(?:penstock|surge\s*tank|draft\s*tube|water\s+conduit)\b/.test(s)) {
    return { category: 'fluid_conduit', medium: 'water' };
  }
  if (/\b(?:cooling\s*tower|cooling\s*water\s*pump|cooling\s*pond|radiator|chiller)\b/.test(s)) {
    return { category: 'cooling_device', medium: 'cooling' };
  }
  if (/\b(?:condenser|heat\s*exchanger|evaporator)\b/.test(s)) {
    return { category: 'heat_exchanger', medium: 'steam' };
  }
  if (/\b(?:boiler|steam\s*generator|superheater)\b/.test(s)) {
    return { category: 'fluid_source', medium: 'steam' };
  }
  if (/\b(?:fuel(?:\s*(?:\+|and|&)\s*air)?|coal|furnace|combustion(?:\s+chamber)?|burner|reactor\s*(?:core|vessel))\b/.test(s)) {
    return { category: 'heat_source', medium: 'thermal' };
  }
  if (/\b(?:feed\s*water\s*pump|feedwater\s*pump|feed\s*water\s*heater|feedwater\s*heater|pre[- ]?heater|economizer|condensate\s*pump)\b/.test(s)) {
    return { category: 'fluid_conduit', medium: 'steam' };
  }
  if (/\b(?:solar\s*(?:panel|array|pv|module|cell)|photovoltaic)\b/.test(s)) {
    return { category: 'solar_collector', medium: 'electrical' };
  }
  if (/\b(?:turbine|hydro\s*turbine|pelton|francis|kaplan|steam\s*turbine|prime\s*mover)\b/.test(s)) {
    return { category: 'prime_mover', medium: 'mechanical' };
  }
  if (/\b(?:generator|alternator|dynamo)\b/.test(s)) {
    return { category: 'electrical_generator', medium: 'electrical' };
  }
  if (/\b(?:switchyard|switch\s*yard|substation|transmission\s*lines?|power\s*grid|grid|busbar|feeder\s*lines?)\b/.test(s)) {
    return { category: 'electrical_switchyard_grid', medium: 'electrical' };
  }
  if (/\b(?:transformer|inverter|converter|mppt|charge\s*controller|step[- ]up|step[- ]down)\b/.test(s)) {
    return { category: 'electrical_conversion', medium: 'electrical' };
  }
  if (/\b(?:ac\s*supply|ac\s*input|ac\s*source|dc\s*source|battery|voltage\s*source|mains)\b/.test(s)) {
    return { category: 'electrical_source', medium: 'electrical' };
  }
  if (/\b(?:diode|rectifier|bridge|filter|capacitor|regulator|zener|thyristor|scr)\b/.test(s)) {
    return { category: 'electrical_rectifier_control', medium: 'electrical' };
  }
  if (/\b(?:load(?:\s*resistor)?|dc\s*output|r_?l\b|consumer\s*load|appliances?)\b/.test(s)) {
    return { category: 'electrical_load', medium: 'electrical' };
  }

  // Computer architecture & OS
  if (/\b(?:control\s*unit|\bcu\b|instruction\s*decoder)\b/.test(s)) {
    return { category: 'cpu_control', medium: 'control' };
  }
  if (/\b(?:cpu|central\s*processing\s*unit|processor|alu|arithmetic\s*(?:and\s*)?logic)\b/.test(s)) {
    return { category: 'cpu_alu', medium: 'data' };
  }
  if (/\b(?:registers?|accumulator|program\s*counter|\bpc\b|\bmar\b|\bmdr\b|\bir\b)\b/.test(s)) {
    return { category: 'cpu_register', medium: 'data' };
  }
  if (/\b(?:memory|ram|rom|cache|storage|disk|main\s*memory)\b/.test(s)) {
    return { category: 'memory', medium: 'data' };
  }
  if (/\b(?:input\s*unit|keyboard|sensor|input\s*device)\b/.test(s)) {
    return { category: 'io_input', medium: 'data' };
  }
  if (/\b(?:output\s*unit|display|printer|monitor|actuator|output\s*device)\b/.test(s)) {
    return { category: 'io_output', medium: 'data' };
  }

  // Networking layers
  if (/\b(?:physical|data\s*link|network\s*layer|transport\s*layer|session\s*layer|presentation\s*layer|application\s*layer|layer\s*[1-7])\b/.test(s)) {
    return { category: 'network_layer', medium: 'network' };
  }

  // Database ER / UML
  if (/\b(?:entity|table|student|course|department|customer|order|employee|user|class)\b/.test(s)) {
    return { category: 'database_entity', medium: 'database' };
  }
  if (/\b(?:attribute|pk|fk|primary\s*key|foreign\s*key)\b/.test(s)) {
    return { category: 'database_attribute', medium: 'database' };
  }

  // Biological circulation
  if (/\b(?:right\s*atrium|right\s*ventricle|vena\s*cava|pulmonary\s*artery)\b/.test(s)) {
    return { category: 'bio_deoxygenated', medium: 'biological' };
  }
  if (/\b(?:left\s*atrium|left\s*ventricle|aorta|pulmonary\s*vein)\b/.test(s)) {
    return { category: 'bio_oxygenated', medium: 'biological' };
  }
  if (/\b(?:lungs?|alveoli|capillaries)\b/.test(s)) {
    return { category: 'bio_exchange', medium: 'biological' };
  }

  // Hydrology / natural cycles
  if (/\b(?:evaporation|transpiration|condensation|precipitation|runoff|collection|infiltration|clouds?)\b/.test(s)) {
    return { category: 'cycle_stage', medium: 'water' };
  }

  // Flowchart heuristics (match only condition phrasing on label without picking up '->' arrows)
  const labelWithoutArrows = node.label.replace(/<->|-->|==>|->|=>/g, ' ').toLowerCase();
  if (
    /\?\s*$/.test(labelWithoutArrows) ||
    (diagramType === 'flowchart' &&
      /\b(?:if\s+|==|<=|>=|arr\[|is\s+(?:valid|empty|found|sorted)|compare\s+with)\b/.test(labelWithoutArrows))
  ) {
    return { category: 'decision', medium: 'control' };
  }
  if (/^\s*(?:start|begin|entry)\b/.test(node.label.toLowerCase())) {
    return { category: 'start_entry', medium: 'logical' };
  }
  if (/^\s*(?:end|stop|return\b|exit|terminate)\b/.test(node.label.toLowerCase())) {
    return { category: 'end_exit', medium: 'logical' };
  }

  const explicitMedium = normalizeDiagramMedium(node.group);
  return { category: 'generic', medium: explicitMedium || 'primary' };
}

function normalizeMatchText(s: string): string {
  return s
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findMatchingNodeByProseTerm(
  term: string,
  nodes: StructuredDiagramNode[],
): StructuredDiagramNode | undefined {
  const norm = normalizeMatchText(term);
  if (!norm || norm.length < 3) return undefined;

  const exact = nodes.find((n) => normalizeMatchText(n.label) === norm);
  if (exact) return exact;

  const canonicalTarget = normalizeCanonicalEquipmentKey(term);
  if (canonicalTarget) {
    const byAlias = nodes.find((n) => normalizeCanonicalEquipmentKey(n.label) === canonicalTarget);
    if (byAlias) return byAlias;
  }

  const partial = nodes.find((n) => {
    const nl = normalizeMatchText(n.label);
    return nl.includes(norm) || (nl.length >= 4 && norm.includes(nl));
  });
  return partial;
}

/**
 * Bidirectional Explanation <-> Diagram Cross-Checker (Section 6).
 * Reports contradictions, missing components, and missing relationships WITHOUT
 * mutating valid diagram edges just to match erroneous explanation text.
 */
function stemConceptWord(word: string): string {
  let w = word.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (w.length <= 4) return w;
  w = w
    .replace(/(?:isation|ization|ation|ition|ments?|ness|ance|ence|ship|able|ible|ing|ers?|ors?|ed|es|s)$/i, '')
    .replace(/(?:at|iz|is|iv)$/, '');
  return w.length >= 3 ? w : word.toLowerCase();
}

const SEMANTIC_PROCESS_EQUIVALENCE: Array<{ termPattern: RegExp; graphPattern: RegExp }> = [
  { termPattern: /\bfuel\s+combustion|\bcombustion\b|\bfuel\s+supply/, graphPattern: /\b(?:furnace|combustion|burner|fuel|coal|boiler)\b/ },
  { termPattern: /\bsteam\s+generation|\bboiling\b|\bvaporization\b/, graphPattern: /\b(?:boiler|steam\s+generator|high[- ]?pressure\s+steam)\b/ },
  { termPattern: /\bturbine\s+expansion|\bsteam\s+expansion|\bmechanical\s+drive\b/, graphPattern: /\b(?:turbine|shaft|mechanical)\b/ },
  { termPattern: /\belectrical?\s+generation|\bpower\s+generation\b/, graphPattern: /\b(?:generator|alternator|dynamo|electrical)\b/ },
  { termPattern: /\bsteam\s+exhaust|\bexhaust\s+steam|\bcondensation\b/, graphPattern: /\b(?:condenser|exhaust\s+steam|condensate)\b/ },
  { termPattern: /\bpre[- ]?heating\b|\beconomiz/, graphPattern: /\b(?:feedwater\s+heater|pre[- ]?heat|economizer|heater)\b/ },
  { termPattern: /\bheat\s+rejection|\bcooling\s+system\b/, graphPattern: /\b(?:cooling\s+tower|cooling\s+water|reject|condenser|heat\s+exchanger)\b/ },
  { termPattern: /\bpower\s+transmission|\bgrid\s+connection\b/, graphPattern: /\b(?:transformer|switchyard|transmission|substation|grid)\b/ },
  { termPattern: /\brectif/, graphPattern: /\b(?:rectifier|diode|bridge)\b/ },
  { termPattern: /\bfiltrat/, graphPattern: /\b(?:filter|filtration|clarif)\b/ },
];

/**
 * Checks whether an entity or process heading mentioned in the written answer is semantically
 * represented by existing diagram nodes and/or explicit labeled relationships (not naive string matching).
 */
export function isTermSemanticallyCoveredByDiagram(
  term: string,
  spec: Pick<StructuredTutorDiagramSpec, 'nodes' | 'edges'>,
): boolean {
  if (spec.nodes.some(n=>scientificTerms(n.label)===scientificTerms(term))) return true;
  if (findMatchingNodeByProseTerm(term, spec.nodes)) return true;

  const norm = normalizeMatchText(term);
  if (!norm || norm.length < 3) return false;

  const nodeTexts = spec.nodes.map((n) => normalizeMatchText(n.label));
  const edgeTexts = spec.edges.map((e) => normalizeMatchText(e.label));
  const combinedGraphCorpus = [...nodeTexts, ...edgeTexts].filter(Boolean).join(' | ');

  // Direct substring match inside edge labels (e.g. "Steam Exhaust" <-> "Exhaust steam", "Heat Rejection" <-> "Rejected heat")
  if (edgeTexts.some((et) => et && (et.includes(norm) || (et.length >= 4 && norm.includes(et))))) {
    return true;
  }

  // Known cross-domain noun/nominalization equivalences (process heading <-> physical equipment/edge)
  for (const rule of SEMANTIC_PROCESS_EQUIVALENCE) {
    if (rule.termPattern.test(norm) && rule.graphPattern.test(combinedGraphCorpus)) {
      return true;
    }
  }

  // Stem-based multi-token semantic matching across node + edge labels
  const termTokens = norm
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !/^(?:the|and|for|with|into|from|system|unit|stage|step|process|flow|cycle|layer)$/.test(t));
  if (termTokens.length === 0) return true;

  const graphWords = combinedGraphCorpus.split(/\s+/).filter((w) => w.length >= 3);
  const graphStems = new Set(graphWords.map(stemConceptWord));

  const matchedCount = termTokens.filter((tok) => {
    const stem = stemConceptWord(tok);
    if (combinedGraphCorpus.includes(tok) || (stem.length >= 4 && graphStems.has(stem))) return true;
    return graphWords.some((gw) => gw.startsWith(stem) || (gw.length >= 4 && stem.startsWith(gw)));
  }).length;

  return matchedCount >= Math.max(1, Math.ceil(termTokens.length * 0.6));
}

export function crossCheckExplanationAndDiagram(
  answerText: string,
  spec: Pick<StructuredTutorDiagramSpec, 'nodes' | 'edges' | 'title' | 'diagram_type'>,
  _question = '',
): ExplanationCrossCheckResult {
  const extractedComponents: string[] = [];
  const extractedCausalEdges: Array<{ fromLabel: string; toLabel: string; phrase: string }> = [];
  const missingComponents: string[] = [];
  const missingCausalEdges: Array<{ fromId: string; toId: string; fromLabel: string; toLabel: string; label: string }> = [];
  const contradictions: ExplanationCrossCheckResult['contradictions'] = [];
  const issues: DiagramValidationIssue[] = [];

  if (!answerText || !answerText.trim()) {
    return {
      extractedComponents,
      extractedCausalEdges,
      missingComponents,
      missingCausalEdges,
      contradictions,
      issues,
    };
  }

  // 1. Extract bold numbered components, bullet items, and component subheadings across the complete explanation
  for (const match of answerText.matchAll(/^\s*(?:\d+[.)]|[-*])\s+\*\*([^*\n]{2,46}?)(?::|\*\*)/gm)) {
    const term = match[1].replace(/:$/, '').trim();
    if (
      term &&
      !/^(?:diagram|explanation|working(?:\s+principle)?|components(?:\s*(?:&|and)\s*construction)?|introduction|overview|summary|note|example|source|circuit|advantages|disadvantages|key\s+steps|step\s*\d+)/i.test(
        term,
      ) &&
      !isAbstractNonEntityNodeLabel(term, spec.diagram_type).isAbstract &&
      !extractedComponents.includes(term)
    ) {
      extractedComponents.push(term);
    }
  }

  for (const comp of extractedComponents) {
    if (!isTermSemanticallyCoveredByDiagram(comp, spec)) {
      missingComponents.push(comp);
      issues.push({
        code: 'explanation_missing_component',
        severity: 'warning',
        message: `Explanation describes component "${comp}" which is not represented in diagram nodes or edges.`,
      });
    }
  }

  // 2. Extract explicit causal flow assertions & inline arrows from explanation prose
  const edgeSet = new Set(spec.edges.map((e) => `${e.from}->${e.to}`));
  const reverseEdgeSet = new Set(spec.edges.map((e) => `${e.to}->${e.from}`));

  const causalRegex =
    /\b(?:from\s+(?:the\s+)?([A-Za-z][A-Za-z0-9\s/-]{2,28}?)\s+to\s+(?:the\s+)?([A-Za-z][A-Za-z0-9\s/-]{2,28}?)(?=[.,;\n]|$)|(?:the\s+)?([A-Za-z][A-Za-z0-9\s/-]{2,28}?)\s+(?:flows?|passes?|enters?|feeds?|drives?|connects?|discharges?|supplies?|routes?|leads?|converts?|transfers?|circulates?|moves?|steps?\s+up\s+to|outputs?\s+to|delivers?(?:\s+[a-z]{2,14})?\s+to|sends?\s+(?:data|water|steam|signal|power|blood)\s+to)\s+(?:into|to|through)?\s*(?:the\s+)?([A-Za-z][A-Za-z0-9\s/-]{2,28}?)(?=[.,;\n]|$))/gi;

  const recordCausalEdge = (fromNode: StructuredDiagramNode, toNode: StructuredDiagramNode, phrase: string) => {
    extractedCausalEdges.push({ fromLabel: fromNode.label, toLabel: toNode.label, phrase });
    const key = `${fromNode.id}->${toNode.id}`;
    const hasReverseOnly = !edgeSet.has(key) && reverseEdgeSet.has(key);

    if (hasReverseOnly) {
      if (!contradictions.some((c) => c.fromId === fromNode.id && c.toId === toNode.id)) {
        contradictions.push({
          fromId: fromNode.id,
          toId: toNode.id,
          fromLabel: fromNode.label,
          toLabel: toNode.label,
          diagramDirection: `${toNode.label} -> ${fromNode.label}`,
          explanationDirection: `${fromNode.label} -> ${toNode.label}`,
        });
        issues.push({
          code: 'explanation_contradiction',
          severity: 'error',
          from: fromNode.id,
          to: toNode.id,
          message: `Contradiction between explanation ("${fromNode.label}" -> "${toNode.label}") and diagram ("${toNode.label}" -> "${fromNode.label}").`,
        });
      }
      return;
    }

    if (
      !edgeSet.has(key) &&
      !missingCausalEdges.some((m) => m.fromId === fromNode.id && m.toId === toNode.id)
    ) {
      missingCausalEdges.push({
        fromId: fromNode.id,
        toId: toNode.id,
        fromLabel: fromNode.label,
        toLabel: toNode.label,
        label: 'Flow',
      });
      issues.push({
        code: 'explanation_missing_edge',
        severity: 'warning',
        from: fromNode.id,
        to: toNode.id,
        message: `Explanation states "${fromNode.label}" leads to "${toNode.label}", which is not connected by an explicit edge in the diagram.`,
      });
    }
  };

  const plainProse = answerText
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/:\s+/g, ' ');

  for (const match of plainProse.matchAll(causalRegex)) {
    const rawFrom = (match[1] || match[3] || '').trim();
    const rawTo = (match[2] || match[4] || '').trim();
    if (!rawFrom || !rawTo || rawFrom.length > 34 || rawTo.length > 34) continue;

    const fromNode = findMatchingNodeByProseTerm(rawFrom, spec.nodes);
    const toNode = findMatchingNodeByProseTerm(rawTo, spec.nodes);
    if (!fromNode || !toNode || fromNode.id === toNode.id) continue;

    recordCausalEdge(fromNode, toNode, match[0].trim());
  }

  for (const rawLine of plainProse.split(/[\r\n.;]+/)) {
    if (!/(?:──▶|-->|->|=>|→)/.test(rawLine)) continue;
    const segments = rawLine
      .split(/\s*(?:──▶|-->|->|=>|→)\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length < 2) continue;

    for (let i = 0; i < segments.length - 1; i += 1) {
      const segA = segments[i]
        .replace(/^(?:food\s+enters|water\s+flows\s+from|data\s+moves\s+from|flow\s*:)\s+/i, '')
        .trim();
      const segB = segments[i + 1].trim();
      if (!segA || !segB || segA.length > 48 || segB.length > 48) continue;
      const fromNode = findMatchingNodeByProseTerm(segA, spec.nodes);
      const toNode = findMatchingNodeByProseTerm(segB, spec.nodes);
      if (!fromNode || !toNode || fromNode.id === toNode.id) continue;
      recordCausalEdge(fromNode, toNode, `${segA} -> ${segB}`);
    }
  }

  return {
    extractedComponents,
    extractedCausalEdges,
    missingComponents,
    missingCausalEdges,
    contradictions,
    issues,
  };
}

function getOsiLayerRank(label: string): number | null {
  const s = label.toLowerCase();
  const explicitNum = s.match(/\blayer\s*([1-7])\b/);
  if (explicitNum) return Number(explicitNum[1]);
  if (/\bphysical\b/.test(s)) return 1;
  if (/\bdata\s*link\b/.test(s)) return 2;
  if (/\bnetwork\b/.test(s)) return 3;
  if (/\btransport\b/.test(s)) return 4;
  if (/\bsession\b/.test(s)) return 5;
  if (/\bpresentation\b/.test(s)) return 6;
  if (/\bapplication\b/.test(s)) return 7;
  return null;
}

function isPhysicalBoundaryViolation(
  fromCat: NodeSemanticCategory,
  toCat: NodeSemanticCategory,
): { reason: string; code: DiagramValidationIssue['code'] } | null {
  const thermalFluidOrHeatExchanger = new Set<NodeSemanticCategory>([
    'heat_source',
    'fluid_source',
    'fluid_conduit',
    'fluid_outlet',
    'heat_exchanger',
  ]);
  const electricalHighVoltageOrLoad = new Set<NodeSemanticCategory>([
    'electrical_switchyard_grid',
    'electrical_conversion',
    'electrical_load',
    'electrical_rectifier_control',
  ]);
  const allElectrical = new Set<NodeSemanticCategory>([
    'electrical_generator',
    ...electricalHighVoltageOrLoad,
  ]);

  if (
    (thermalFluidOrHeatExchanger.has(fromCat) && allElectrical.has(toCat)) ||
    (allElectrical.has(fromCat) && thermalFluidOrHeatExchanger.has(toCat))
  ) {
    return {
      code: 'boundary_violation',
      reason: `Direct connection between ${fromCat.replace(/_/g, ' ')} and ${toCat.replace(/_/g, ' ')} violates physical system separation (electrical components such as Generator/Transformer cannot connect directly to Condenser/Boiler/Furnace/fluid conduits; couple mechanically through the Turbine).`,
    };
  }

  if (
    (fromCat === 'heat_source' && (toCat === 'heat_exchanger' || toCat === 'cooling_device')) ||
    ((fromCat === 'heat_exchanger' || fromCat === 'cooling_device') && toCat === 'heat_source')
  ) {
    return {
      code: 'boundary_violation',
      reason: `Heat source (Fuel/Furnace) must supply heat to the Boiler/Steam Generator rather than connecting directly to ${toCat === 'heat_exchanger' ? 'Condenser' : 'Cooling Tower'}.`,
    };
  }

  if (fromCat === 'cooling_device' && toCat !== 'cooling_device' && toCat !== 'heat_exchanger') {
    return {
      code: 'cooling_mix',
      reason: `Cooling device cannot connect directly to ${toCat.replace(/_/g, ' ')}; cooling loops only exchange heat via a Condenser / Heat Exchanger.`,
    };
  }
  if (toCat === 'cooling_device' && fromCat !== 'cooling_device' && fromCat !== 'heat_exchanger') {
    return {
      code: 'cooling_mix',
      reason: `${fromCat.replace(/_/g, ' ')} cannot discharge directly into a cooling device; cooling loops only exchange heat via a Condenser / Heat Exchanger.`,
    };
  }

  return null;
}

function checkCircuitPolarityViolation(
  fromCat: NodeSemanticCategory,
  toCat: NodeSemanticCategory,
): string | null {
  if (fromCat === 'heat_exchanger' && toCat === 'prime_mover') {
    return 'Exhaust steam flows forward from Steam Turbine (Prime Mover) -> Condenser (Heat Exchanger), not backwards from Condenser -> Turbine.';
  }
  if (fromCat === 'fluid_source' && toCat === 'heat_source') {
    return 'Combustion heat flows forward from Fuel/Furnace -> Boiler, not backwards from Boiler -> Furnace.';
  }
  if (
    fromCat === 'electrical_load' &&
    (toCat === 'electrical_source' ||
      toCat === 'electrical_conversion' ||
      toCat === 'electrical_rectifier_control' ||
      toCat === 'electrical_switchyard_grid' ||
      toCat === 'electrical_generator')
  ) {
    return 'Electrical circuit arrow points backwards from Load upstream toward Source/Transformer/Rectifier/Grid.';
  }
  if (fromCat === 'electrical_rectifier_control' && (toCat === 'electrical_source' || toCat === 'solar_collector')) {
    return 'Power conditioning/rectifier stage cannot feed power backwards into the primary AC/DC/Solar supply source.';
  }
  if (
    fromCat === 'electrical_switchyard_grid' &&
    (toCat === 'electrical_generator' || toCat === 'electrical_conversion' || toCat === 'solar_collector')
  ) {
    return 'Electrical power generation flows forward from Generator/Transformer/Inverter -> Switchyard/Grid, not backwards.';
  }
  if (
    fromCat === 'electrical_conversion' &&
    (toCat === 'electrical_generator' || toCat === 'electrical_source' || toCat === 'solar_collector')
  ) {
    return 'Electrical conversion stage (Transformer/Inverter) flows downstream from Source/Generator/PV, not backwards.';
  }
  if (fromCat === 'electrical_generator' && toCat === 'prime_mover') {
    return 'Mechanical drive flows from Prime Mover (Turbine) -> Generator, not backwards from Generator -> Turbine.';
  }
  if (fromCat === 'prime_mover' && (toCat === 'fluid_source' || toCat === 'fluid_conduit')) {
    return 'Primary motive fluid flows forward from Source/Conduit -> Turbine (Prime Mover), not backwards into intake/penstock.';
  }
  if (fromCat === 'io_output' && (toCat === 'io_input' || toCat === 'memory' || toCat === 'cpu_alu')) {
    return 'Output device receives results from Memory/CPU rather than feeding upstream into Input/Memory/ALU.';
  }
  if (fromCat === 'memory' && toCat === 'io_input') {
    return 'Input Unit feeds data into Memory/CPU, not backwards from Memory into Input.';
  }
  return null;
}

function inferEdgeIsFeedback(edge: StructuredDiagramEdge, fromCat: NodeSemanticCategory, toCat: NodeSemanticCategory): boolean {
  const lbl = edge.label.toLowerCase();
  if (/\b(?:feedback|return|retry|next\s+step|loop|after\s+swap|heated\s+cooling|condensate|rejected\s+heat|not\s+found)\b/.test(lbl)) {
    return true;
  }
  if (fromCat === 'heat_exchanger' && toCat === 'cooling_device') return true;
  if (fromCat === 'fluid_conduit' && toCat === 'fluid_source' && /feedwater|feed\s*water/.test(edge.from + ' ' + edge.label)) {
    return true;
  }
  return false;
}

function inferEdgeIsBidirectional(edge: StructuredDiagramEdge, analysis: DiagramRequestAnalysis): boolean {
  const lbl = edge.label.toLowerCase();
  if (/\b(?:bidirectional|two-way|full-duplex|read\s*\/\s*write|read\s+and\s+write|control\s*&\s*status|encapsulation\s*\/\s*decapsulation|m:n|1:n|1:1)\b/.test(lbl)) {
    return true;
  }
  if (analysis.diagramType === 'layered' && /\b(?:pdu|data|layer\s*\d)\b/.test(lbl)) {
    return true;
  }
  return false;
}

function deriveGroupLabelsFromNodes(nodes: StructuredDiagramNode[]): Record<string, string> {
  const groupLabels: Record<string, string> = {};
  const presetLabels: Record<string, string> = {
    steam_circuit: 'Steam & Feedwater Circuit',
    steam: 'Steam & Feedwater Circuit',
    electrical_circuit: 'Electrical System',
    electrical: 'Electrical System',
    cooling_circuit: 'Cooling-Water Circuit',
    cooling: 'Cooling-Water Circuit',
    water_circuit: 'Water / Fluid System',
    water: 'Water / Fluid System',
    hydraulic_circuit: 'Hydraulic Circuit',
    hydraulic: 'Hydraulic Circuit',
    mechanical: 'Mechanical Drive',
    control: 'Control Signals',
    data: 'Data & Memory Path',
    network: 'Network Stack',
    database: 'Entities & Relations',
    biological: 'Anatomical / Physiological Flow',
  };

  for (const n of nodes) {
    const g = n.group.trim();
    if (!g || groupLabels[g]) continue;
    const lower = g.toLowerCase().replace(/[\s-]+/g, '_');
    groupLabels[g] =
      presetLabels[lower] ||
      g
        .replace(/[_-]+/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return groupLabels;
}

export const AUTO_REPAIRED_DIAGRAM_ISSUE_CODES = new Set<DiagramValidationIssue['code']>([
  'circuit_polarity',
  'duplicate_component',
  'flowchart_entry_exit',
  'self_loop',
  'boundary_violation',
  'cooling_mix',
]);

/**
 * Returns only unresolved structural/technical errors after automatic graph repairs.
 * Repaired issues (such as deduplicated aliases, reversed backwards polarity arrows,
 * pruned invalid cross-boundary edges, and removed self-loops) do not cause rejection.
 */
export function getUnresolvedDiagramErrors(outcome: DiagramValidationOutcome): string[] {
  return outcome.issues
    .filter((issue) => issue.severity === 'error' && !AUTO_REPAIRED_DIAGRAM_ISSUE_CODES.has(issue.code))
    .map((issue) => issue.message);
}

/**
 * Step 4–7 & 9 Unified Validator:
 * Validates strict nodes ({ id, label, group }) and explicit edges ({ from, to, label }),
 * enforces Rule A (no abstract non-entity headings), Rule B (strict deduplication & alias normalization),
 * Rule C (zero invented edges, zero group-based bus links, physical boundary & polarity enforcement),
 * flowchart/layer/ER checks, and bidirectional explanation cross-check without mutating valid
 * diagram edges to match faulty explanation prose.
 */
export function validateAndRepairDiagram(
  rawSpec: StructuredTutorDiagramSpec,
  context?: { question?: string; answerText?: string; rejectDuplicates?: boolean },
): DiagramValidationOutcome {
  const question = context?.question || '';
  const answerText = context?.answerText || '';
  const analysis = understandDiagramRequest(question || rawSpec.title, answerText);
  const issues: DiagramValidationIssue[] = [];
  const fixesApplied: string[] = [];
  const uncertainties: string[] = [...(rawSpec.uncertainties || [])];

  // Ensure every node is strictly { id, label, group }
  const strictInputNodes: StructuredDiagramNode[] = rawSpec.nodes.map((n) => ({
    id: String(n.id || '').trim(),
    label: String(n.label || '').replace(/\s+/g, ' ').trim(),
    group: String(n.group || 'main').trim() || 'main',
  }));
  const strictInputEdges: StructuredDiagramEdge[] = rawSpec.edges.map((e) => ({
    from: String(e.from || '').trim(),
    to: String(e.to || '').trim(),
    label: typeof e.label === 'string' ? e.label.replace(/\s+/g, ' ').trim() : '',
  }));

  // Check duplicate node IDs explicitly
  const seenRawIds = new Set<string>();
  for (const n of strictInputNodes) {
    if (seenRawIds.has(n.id)) {
      issues.push({
        code: 'duplicate_component',
        severity: 'error',
        message: `Duplicate node id "${n.id}" detected; every node ID must be unique.`,
      });
    }
    seenRawIds.add(n.id);
  }

  // Check invalid edge endpoints before any processing (never silently drop dangling edges without flagging!)
  for (const e of strictInputEdges) {
    if (!seenRawIds.has(e.from) || !seenRawIds.has(e.to)) {
      issues.push({
        code: 'invalid_edge_endpoint',
        severity: 'error',
        from: e.from,
        to: e.to,
        message: `Edge "${e.from} -> ${e.to}" references an unknown node ID.`,
      });
    }
  }

  if (strictInputNodes.length >= 2 && strictInputEdges.length === 0) {
    issues.push({
      code: 'missing_explicit_connections',
      severity: 'error',
      message: 'Diagram contains components without any explicit connections in "edges".',
    });
  }

  // Rule B: Detect duplicate/alias equipment conflicts & canonicalize unless rejectDuplicates=true keeps error
  const aliasConflicts = findDuplicateComponentConflicts(strictInputNodes);
  let nodes: StructuredDiagramNode[] = strictInputNodes;
  let edges: StructuredDiagramEdge[] = strictInputEdges.filter(
    (e) => seenRawIds.has(e.from) && seenRawIds.has(e.to),
  );

  if (aliasConflicts.length > 0) {
    if (context?.rejectDuplicates) {
      for (const conflict of aliasConflicts) {
        issues.push({
          code: 'duplicate_component',
          severity: 'error',
          message: `Duplicate component "${conflict.duplicateLabel}" duplicates "${conflict.keptLabel}" in the same diagram.`,
        });
      }
    } else {
      const deduped = normalizeDuplicateAliasNodes(nodes, edges);
      nodes = deduped.nodes;
      edges = deduped.edges;
      fixesApplied.push(...deduped.messages);
      if (deduped.mergedCount > 0) {
        issues.push({
          code: 'duplicate_component',
          severity: 'error',
          message: `Normalized and deduplicated ${deduped.mergedCount} duplicate/alias component(s).`,
        });
      }
    }
  }

  // Rule A: Reject abstract headings, loop titles, and working-principle labels as nodes
  for (const node of nodes) {
    const abstractCheck = isAbstractNonEntityNodeLabel(node.label, rawSpec.diagram_type || analysis.diagramType);
    if (abstractCheck.isAbstract) {
      issues.push({
        code: 'abstract_node',
        severity: 'error',
        message: abstractCheck.reason || `Node "${node.label}" is abstract.`,
      });
    }
  }

  const semanticsMap = new Map<string, { category: NodeSemanticCategory; medium: StructuredDiagramCircuitId }>();
  for (const n of nodes) {
    semanticsMap.set(n.id, classifyDiagramNodeSemantics(n, rawSpec.diagram_type || analysis.diagramType));
  }

  // 1. Validate self-loops (preserve ONLY explicitly validated feedback self-loops) and deduplicate edges
  const validatedSelfLoopSet = new Set(rawSpec.renderer_metadata?.validated_self_loop_keys || []);
  const seenEdgeKeys = new Set<string>();
  const cleanedEdges: StructuredDiagramEdge[] = [];
  for (const edge of edges) {
    const isSameNode =
      edge.from === edge.to ||
      edge.from.trim().toLowerCase() === edge.to.trim().toLowerCase();
    if (isSameNode) {
      const edgeKey = `${edge.from}->${edge.to}`;
      if (validatedSelfLoopSet.has(edgeKey) && edge.label.trim().length >= 3) {
        cleanedEdges.push(edge);
        continue;
      }
      issues.push({
        code: 'self_loop',
        severity: 'error',
        message: `Removed unvalidated self-loop on ${edge.from}.`,
        from: edge.from,
        to: edge.to,
      });
      fixesApplied.push(`Removed unvalidated self-loop on ${edge.from}`);
      continue;
    }
    const dedupeKey = `${edge.from}->${edge.to}::${edge.label.toLowerCase()}`;
    if (seenEdgeKeys.has(dedupeKey)) {
      issues.push({
        code: 'duplicate_edge',
        severity: 'warning',
        message: `Removed duplicate edge ${edge.from}->${edge.to}.`,
      });
      fixesApplied.push(`Removed duplicate edge ${edge.from} -> ${edge.to}`);
      continue;
    }
    seenEdgeKeys.add(dedupeKey);
    cleanedEdges.push(edge);
  }
  edges = cleanedEdges;

  // 2. Domain-agnostic Physical Boundary, Cooling Isolation, and Polarity Validation
  // NOTE (Rule C): Prune invalid cross-system links and reverse unambiguously backwards polarity arrows,
  // but NEVER fabricate brand-new edges between unconnected nodes.
  const boundaryFilteredEdges: StructuredDiagramEdge[] = [];
  for (const edge of edges) {
    const fromSem = semanticsMap.get(edge.from);
    const toSem = semanticsMap.get(edge.to);
    if (!fromSem || !toSem) continue;

    const boundaryErr = isPhysicalBoundaryViolation(fromSem.category, toSem.category);
    if (boundaryErr) {
      issues.push({
        code: boundaryErr.code,
        severity: 'error',
        message: boundaryErr.reason,
        from: edge.from,
        to: edge.to,
      });
      fixesApplied.push(`Removed invalid cross-system edge (${edge.from} -> ${edge.to})`);
      continue;
    }

    const isFeedback = inferEdgeIsFeedback(edge, fromSem.category, toSem.category);
    const polarityErr = checkCircuitPolarityViolation(fromSem.category, toSem.category);
    if (polarityErr && !isFeedback) {
      issues.push({
        code: 'circuit_polarity',
        severity: 'error',
        message: polarityErr,
        from: edge.from,
        to: edge.to,
      });
      const reversedKey = `${edge.to}->${edge.from}`;
      if (!boundaryFilteredEdges.some((e) => `${e.from}->${e.to}` === reversedKey)) {
        boundaryFilteredEdges.push({ from: edge.to, to: edge.from, label: edge.label });
        fixesApplied.push(`Corrected reversed directional arrow (${edge.to} -> ${edge.from})`);
      } else {
        fixesApplied.push(`Removed backward arrow (${edge.from} -> ${edge.to})`);
      }
      continue;
    }

    boundaryFilteredEdges.push(edge);
  }
  edges = boundaryFilteredEdges;

  // 3. Networking / OSI Stacked Layer Ordering Check (flag skips without inventing edges)
  if (analysis.domain === 'networking' || rawSpec.diagram_type === 'layered') {
    const layerNodes = nodes
      .map((n) => ({ node: n, rank: getOsiLayerRank(n.label) }))
      .filter((x): x is { node: StructuredDiagramNode; rank: number } => x.rank !== null);

    if (layerNodes.length >= 4) {
      const rankMap = new Map(layerNodes.map((item) => [item.node.id, item.rank]));
      const nonAdjacent = edges.some((e) => {
        const rA = rankMap.get(e.from);
        const rB = rankMap.get(e.to);
        return rA !== undefined && rB !== undefined && Math.abs(rA - rB) > 1;
      });
      if (nonAdjacent) {
        issues.push({
          code: 'layer_order',
          severity: 'error',
          message: 'Layered protocol stack connects non-adjacent layers directly.',
        });
      }
    }
  }

  // 4. Power & Energy Transducer & Boundary Missing-Relationship Check (flag, NEVER invent edges)
  if (analysis.domain === 'power_energy' || analysis.diagramType === 'engineering_block') {
    const categories = new Set([...semanticsMap.values()].map((s) => s.category));
    if (categories.has('cooling_device') && categories.has('heat_exchanger')) {
      const hxNodes = nodes.filter((n) => semanticsMap.get(n.id)?.category === 'heat_exchanger');
      const hasCoolLink = hxNodes.some((hx) =>
        edges.some(
          (e) =>
            (e.to === hx.id && semanticsMap.get(e.from)?.category === 'cooling_device') ||
            (e.from === hx.id && semanticsMap.get(e.to)?.category === 'cooling_device'),
        ),
      );
      if (!hasCoolLink) {
        issues.push({
          code: 'missing_transducer',
          severity: 'error',
          message: 'Cooling devices exist alongside a Condenser/Heat Exchanger without explicit cooling-water exchange edges.',
        });
      }
    }
    if (categories.has('prime_mover') && categories.has('electrical_generator')) {
      const hasMechCouple = edges.some(
        (e) =>
          semanticsMap.get(e.from)?.category === 'prime_mover' &&
          semanticsMap.get(e.to)?.category === 'electrical_generator',
      );
      if (!hasMechCouple) {
        issues.push({
          code: 'missing_transducer',
          severity: 'error',
          message: 'Turbine (Prime Mover) and Generator lack an explicit mechanical shaft connection.',
        });
      }
    }
  }

  // 5. Flowchart Entry/Exit Direction & Decision Branching Check (never invent fake branches)
  if (analysis.diagramType === 'flowchart' || rawSpec.diagram_type === 'flowchart') {
    // Fix Start incoming / End outgoing reversals
    for (const node of nodes) {
      const sem = semanticsMap.get(node.id);
      if (sem?.category === 'start_entry') {
        const incoming = edges.filter((e) => e.to === node.id && !inferEdgeIsFeedback(e, semanticsMap.get(e.from)!.category, sem.category));
        if (incoming.length > 0) {
          edges = edges.map((e) =>
            e.to === node.id && !inferEdgeIsFeedback(e, semanticsMap.get(e.from)!.category, sem.category)
              ? { from: e.to, to: e.from, label: e.label }
              : e,
          );
          issues.push({
            code: 'flowchart_entry_exit',
            severity: 'error',
            message: `Start node "${node.label}" had reversed incoming flow.`,
            to: node.id,
          });
          fixesApplied.push(`Corrected reversed incoming arrow on Start node "${node.label}"`);
        }
      }
      if (sem?.category === 'end_exit') {
        const outgoing = edges.filter((e) => e.from === node.id);
        if (outgoing.length > 0) {
          edges = edges.map((e) =>
            e.from === node.id ? { from: e.to, to: e.from, label: e.label } : e,
          );
          issues.push({
            code: 'flowchart_entry_exit',
            severity: 'error',
            message: `Terminal node "${node.label}" had reversed outgoing flow.`,
            from: node.id,
          });
          fixesApplied.push(`Corrected reversed outgoing arrow on End node "${node.label}"`);
        }
      }
    }

    for (const node of nodes) {
      const sem = semanticsMap.get(node.id);
      if (sem?.category === 'decision') {
        const outgoing = edges.filter((e) => e.from === node.id);
        if (outgoing.length < 2) {
          issues.push({
            code: 'flowchart_branching',
            severity: 'error',
            message: `Decision node "${node.label}" must have at least two explicit outgoing branches (currently has ${outgoing.length}).`,
            from: node.id,
          });
        } else if (outgoing.some((e) => !e.label.trim())) {
          // A binary predicate with one explicit truth value has a unique complement.
          const named=outgoing.find(e=>e.label.trim());
          const complement=new Map([['yes','No'],['no','Yes'],['true','False'],['false','True']]);
          const other=named&&complement.get(named.label.trim().toLowerCase());
          if(other&&outgoing.length===2&&outgoing[0].to!==outgoing[1].to&&/\?$/.test(node.label)){
            edges=edges.map(e=>e.from===node.id&&!e.label.trim()?{...e,label:other}:e);
            fixesApplied.push('Restored complementary decision label');
            continue;
          }
          issues.push({
            code: 'decision_missing_labels',
            severity: 'error',
            message: `Decision node "${node.label}" has an unlabeled outgoing branch.`,
            from: node.id,
          });
        }
      }
    }
  }

  // 5b. Database ER / UML relationship label check
  if (
    analysis.domain === 'database_er' ||
    analysis.domain === 'uml_software' ||
    rawSpec.diagram_type === 'er_diagram' ||
    rawSpec.diagram_type === 'uml'
  ) {
    if (edges.some((e) => !e.label.trim())) {
      issues.push({
        code: 'er_missing_relationship',
        severity: 'warning',
        message: 'ER/UML relationships must include explicit cardinality or association labels.',
      });
    }
  }

  // 6. Isolated node check
  if ((rawSpec.diagram_type !== 'biological' || analysis.diagramType !== 'biological') && edges.length > 0) {
    const connectedIds = new Set<string>();
    for (const e of edges) {
      connectedIds.add(e.from);
      connectedIds.add(e.to);
    }
    for (const iso of nodes.filter((n) => !connectedIds.has(n.id))) {
      issues.push({
        code: 'isolated_node',
        severity: 'warning',
        message: `Component "${iso.label}" has no explicit edges in the diagram.`,
      });
      uncertainties.push(`No verified edge was provided for "${iso.label}".`);
    }
  }

  // A pair of disconnected subgraphs can have no isolated vertices.
  if (rawSpec.diagram_type==='flowchart' || analysis.diagramType==='flowchart') {
    const start=nodes.find(n=>semanticsMap.get(n.id)?.category==='start_entry') ??
      nodes.find(n=>!edges.some(e=>e.to===n.id));
    if(start){
      const reachable=new Set([start.id]);
      for(const id of reachable)for(const edge of edges)if(edge.from===id)reachable.add(edge.to);
      if(nodes.some(n=>!reachable.has(n.id)))issues.push({
        code:'flowchart_branching',severity:'error',message:'Every flowchart step must be reachable from its entry.'
      });
    }
  }

  // 7. Step 9 Bidirectional Explanation <-> Diagram Cross-Check
  // NOTE (Section 6): Flag contradictions cleanly WITHOUT overriding valid diagram edges with flawed prose!
  const crossCheck = crossCheckExplanationAndDiagram(answerText, { ...rawSpec, nodes, edges }, question);
  for (const miss of crossCheck.issues) {
    issues.push(miss);
  }
  for (const contra of crossCheck.contradictions) {
    uncertainties.push(
      `Explanation states "${contra.explanationDirection}" whereas the diagram connects "${contra.diagramDirection}".`,
    );
  }

  // Build renderer metadata without polluting strict node/edge objects
  const decisionNodeIds = nodes
    .filter((n) => semanticsMap.get(n.id)?.category === 'decision')
    .map((n) => n.id);
  const terminalNodeIds = nodes
    .filter((n) => {
      const cat = semanticsMap.get(n.id)?.category;
      return cat === 'start_entry' || cat === 'end_exit';
    })
    .map((n) => n.id);
  const feedbackEdgeKeys = edges
    .filter((e) => {
      const fromCat = semanticsMap.get(e.from)?.category || 'generic';
      const toCat = semanticsMap.get(e.to)?.category || 'generic';
      return inferEdgeIsFeedback(e, fromCat, toCat);
    })
    .map((e) => `${e.from}->${e.to}`);
  const bidirectionalEdgeKeys = edges
    .filter((e) => inferEdgeIsBidirectional(e, analysis))
    .map((e) => `${e.from}->${e.to}`);
  const groupLabels = deriveGroupLabelsFromNodes(nodes);

  const survivingEdgeKeySet = new Set(edges.map((e) => `${e.from}->${e.to}`));
  const preservedSelfLoops = (rawSpec.renderer_metadata?.validated_self_loop_keys || []).filter((k) =>
    survivingEdgeKeySet.has(k),
  );
  const existingElementTypes = rawSpec.renderer_metadata?.element_types;
  const existingFlowTypes = rawSpec.renderer_metadata?.connection_flow_types;
  const mergedGroupLabels = {
    ...groupLabels,
    ...(rawSpec.renderer_metadata?.group_labels || {}),
  };

  const rendererMetadata: StructuredDiagramRendererMetadata = {
    ...(decisionNodeIds.length > 0 ? { decision_node_ids: decisionNodeIds } : {}),
    ...(terminalNodeIds.length > 0 ? { terminal_node_ids: terminalNodeIds } : {}),
    ...(feedbackEdgeKeys.length > 0 ? { feedback_edge_keys: feedbackEdgeKeys } : {}),
    ...(preservedSelfLoops.length > 0 ? { validated_self_loop_keys: preservedSelfLoops } : {}),
    ...(bidirectionalEdgeKeys.length > 0 ? { bidirectional_edge_keys: bidirectionalEdgeKeys } : {}),
    ...(rawSpec.renderer_metadata?.signal_edge_keys?.length
      ? { signal_edge_keys: rawSpec.renderer_metadata.signal_edge_keys }
      : {}),
    ...(Object.keys(mergedGroupLabels).length >= 2 ? { group_labels: mergedGroupLabels } : {}),
    ...(existingElementTypes && Object.keys(existingElementTypes).length > 0
      ? { element_types: existingElementTypes }
      : {}),
    ...(existingFlowTypes && Object.keys(existingFlowTypes).length > 0
      ? { connection_flow_types: existingFlowTypes }
      : {}),
  };

  const repaired = fixesApplied.length > 0;
  const finalStatus: 'verified' | 'repaired' | 'uncertain' =
    uncertainties.length > 0 ? 'uncertain' : repaired ? 'repaired' : 'verified';

  const validatedSpec: StructuredTutorDiagramSpec = {
    id: rawSpec.id || 'gen-diagram-1',
    title: rawSpec.title,
    diagram_type: rawSpec.diagram_type || analysis.diagramType,
    domain: rawSpec.domain || analysis.domain,
    layout: rawSpec.layout || analysis.layout,
    ...(rawSpec.caption ? { caption: rawSpec.caption } : {}),
    nodes,
    edges,
    ...(Object.keys(rendererMetadata).length > 0 ? { renderer_metadata: rendererMetadata } : {}),
    ...(uncertainties.length > 0 ? { uncertainties: [...new Set(uncertainties)].slice(0, 3) } : {}),
    verification: {
      status: finalStatus,
      issues_fixed: fixesApplied.slice(0, 6),
      ...(uncertainties.length > 0 ? { unverified_warnings: [...new Set(uncertainties)].slice(0, 3) } : {}),
    },
    source: 'ai_generated',
    ...(rawSpec.not_from_pdf ? { not_from_pdf: true } : {}),
  };

  return {
    valid: !issues.some((i) => i.severity === 'error'),
    repaired,
    spec: validatedSpec,
    issues,
    fixesApplied,
    uncertainties: [...new Set(uncertainties)],
    crossCheck,
  };
}
