export interface DepartmentCatalogItem {
  id: string;
  name: string;
  keywords: readonly string[];
}

export const OTHER_DEPARTMENT_ID = 'other';
export const OTHER_DEPARTMENT_LABEL = 'Other / Custom Department';

export const DEPARTMENT_CATALOG: readonly DepartmentCatalogItem[] = [
  {
    id: 'cse',
    name: 'Computer Science and Engineering (CSE)',
    keywords: ['CSE', 'Computer Science', 'CS'],
  },
  {
    id: 'ise',
    name: 'Information Science and Engineering (ISE)',
    keywords: ['ISE', 'Information Science', 'IS'],
  },
  {
    id: 'aiml',
    name: 'Artificial Intelligence and Machine Learning (AI & ML)',
    keywords: ['AI & ML', 'AIML', 'AI/ML', 'Artificial Intelligence', 'Machine Learning'],
  },
  {
    id: 'aids',
    name: 'Artificial Intelligence and Data Science (AI & DS)',
    keywords: ['AI & DS', 'AIDS', 'AI/DS', 'Artificial Intelligence', 'Data Science'],
  },
  {
    id: 'csbs',
    name: 'Computer Science and Business Systems (CSBS)',
    keywords: ['CSBS', 'Computer Science', 'Business Systems'],
  },
  {
    id: 'csd',
    name: 'Computer Science and Design (CSD)',
    keywords: ['CSD', 'Computer Science', 'Design'],
  },
  {
    id: 'cse-cs',
    name: 'Computer Science and Engineering (Cyber Security)',
    keywords: ['Cyber Security', 'CYS', 'Security', 'CSE'],
  },
  {
    id: 'cse-iot',
    name: 'Computer Science and Engineering (Internet of Things)',
    keywords: ['Internet of Things', 'IoT', 'CSE'],
  },
  {
    id: 'ece',
    name: 'Electronics and Communication Engineering (ECE)',
    keywords: ['ECE', 'Electronics', 'Communication'],
  },
  {
    id: 'eee',
    name: 'Electrical and Electronics Engineering (EEE)',
    keywords: ['EEE', 'Electrical', 'Electronics'],
  },
  {
    id: 'me',
    name: 'Mechanical Engineering (ME)',
    keywords: ['ME', 'Mech', 'Mechanical'],
  },
  {
    id: 'ce',
    name: 'Civil Engineering (CE)',
    keywords: ['CE', 'Civil'],
  },
  {
    id: 'bt',
    name: 'Biotechnology (BT)',
    keywords: ['BT', 'Biotech', 'Biotechnology'],
  },
  {
    id: 'che',
    name: 'Chemical Engineering',
    keywords: ['CHE', 'Chemical'],
  },
  {
    id: 'bme',
    name: 'Biomedical Engineering',
    keywords: ['BME', 'Biomedical'],
  },
  {
    id: 'au',
    name: 'Automobile Engineering',
    keywords: ['AU', 'Automobile', 'Automotive'],
  },
  {
    id: 'ae',
    name: 'Aeronautical Engineering',
    keywords: ['AE', 'Aeronautical'],
  },
  {
    id: 'ase',
    name: 'Aerospace Engineering',
    keywords: ['ASE', 'Aerospace'],
  },
  {
    id: 'rob',
    name: 'Robotics and Automation',
    keywords: ['ROB', 'Robotics', 'Automation'],
  },
  {
    id: 'mct',
    name: 'Mechatronics Engineering',
    keywords: ['MCT', 'Mechatronics'],
  },
  {
    id: 'ie',
    name: 'Industrial Engineering',
    keywords: ['IE', 'Industrial'],
  },
  {
    id: 'ice',
    name: 'Instrumentation and Control Engineering',
    keywords: ['ICE', 'Instrumentation', 'Control'],
  },
  {
    id: 'env',
    name: 'Environmental Engineering',
    keywords: ['ENV', 'Environmental'],
  },
  {
    id: 'min',
    name: 'Mining Engineering',
    keywords: ['MIN', 'Mining'],
  },
  {
    id: 'pet',
    name: 'Petroleum Engineering',
    keywords: ['PET', 'Petroleum'],
  },
  {
    id: 'agr',
    name: 'Agricultural Engineering',
    keywords: ['AGR', 'Agricultural', 'Agriculture'],
  },
  {
    id: 'tex',
    name: 'Textile Engineering',
    keywords: ['TEX', 'Textile'],
  },
  {
    id: 'ft',
    name: 'Food Technology',
    keywords: ['FT', 'Food', 'Food Technology'],
  },
  {
    id: 'ee',
    name: 'Electronics Engineering',
    keywords: ['EE', 'Electronics'],
  },
  {
    id: 'met',
    name: 'Metallurgical Engineering',
    keywords: ['MET', 'Metallurgical', 'Metallurgy'],
  },
] as const;

export function filterDepartments(query: string): DepartmentCatalogItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...DEPARTMENT_CATALOG];
  return DEPARTMENT_CATALOG.filter(
    (dept) =>
      dept.name.toLowerCase().includes(q) ||
      dept.keywords.some((kw) => kw.toLowerCase().includes(q))
  );
}

export function findDepartmentCatalogMatch(value?: string | null): DepartmentCatalogItem | null {
  const trimmed = (value || '').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();

  // 1. Exact full name match
  const exact = DEPARTMENT_CATALOG.find((item) => item.name.toLowerCase() === lower);
  if (exact) return exact;

  // 2. Match base name (e.g. "Computer Science and Engineering" -> CSE, "AIML" -> AI & ML)
  const stripped = lower.replace(/\s*\([^)]*\)$/, '').trim();
  for (const item of DEPARTMENT_CATALOG) {
    const itemBase = item.name.toLowerCase().replace(/\s*\([^)]*\)$/, '').trim();
    const hasParenSpec = item.id === 'cse-cs' || item.id === 'cse-iot';
    if (!hasParenSpec && itemBase === stripped && !/\(/.test(lower)) {
      return item;
    }
    if (
      item.keywords.some((kw) => kw.toLowerCase() === lower) &&
      !(item.id === 'cse-cs' || item.id === 'cse-iot')
    ) {
      return item;
    }
  }

  return null;
}

export function formatShortAdminName(fullName?: string | null, email?: string | null): string {
  const cleanName = (fullName || '').trim().replace(/\s+/g, ' ');
  if (cleanName) {
    const parts = cleanName.split(' ');
    if (parts.length === 1) return parts[0];
    const lastInitial = parts[parts.length - 1]?.[0];
    return lastInitial ? `${parts[0]} ${lastInitial.toUpperCase()}` : parts[0];
  }
  const emailPrefix = (email || '').trim().split('@')[0];
  return emailPrefix || 'Admin';
}
