import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let cached: Record<string, string> | undefined;

export function getServerEnv(): Record<string, string> {
  if (!cached) {
    const base = dotenv.config({ path: path.join(projectRoot, '.env'), quiet: true }).parsed || {};
    const local = dotenv.config({ path: path.join(projectRoot, '.env.local'), override: true, quiet: true }).parsed || {};
    cached = { ...base, ...local };
  }
  const result = { ...cached, ...process.env } as Record<string, string>;
  for (const key of ['GROQ_API_KEY_02', 'GROQ_API_KEY', 'GROQ_STUDY_PLAN_MODEL', 'GROQ_REFINEMENT_MODEL', 'NVIDIA_API_KEY', 'NVIDIA_MODEL', 'AI_PROVIDER_ORDER', 'AI_STUDY_PLAN_NVIDIA_TIMEOUT_MS', 'AI_STUDY_PLAN_GROQ_TIMEOUT_MS', 'AI_STUDY_PLAN_IMPROVE_NVIDIA_TIMEOUT_MS', 'AI_STUDY_PLAN_IMPROVE_GROQ_TIMEOUT_MS', 'AI_STUDY_PLAN_EVALUATE_NVIDIA_TIMEOUT_MS', 'AI_STUDY_PLAN_EVALUATE_GROQ_TIMEOUT_MS', 'AI_TIMETABLE_REFINEMENT_NVIDIA_TIMEOUT_MS', 'AI_TIMETABLE_REFINEMENT_GROQ_TIMEOUT_MS']) {
    if (!result[key]?.trim()) result[key] = cached[key]?.trim() ? cached[key] : '';
  }
  return result;
}

export function firstNonEmpty(...values: Array<string | undefined>): string {
  return values.map((value) => (value || '').trim().replace(/^['"]|['"]$/g, '').trim()).find(Boolean) || '';
}

export function firstNvidiaKey(...sources: Array<Record<string, string | undefined>>): string {
  return firstNonEmpty(...sources.map((source) => source.NVIDIA_API_KEY));
}

export function mergeServerEnv(...sources: Array<Record<string, string | undefined>>): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const source of sources) {
    for (const [key, value] of Object.entries(source)) {
      if (typeof value === 'string' && value.trim()) merged[key] = value;
    }
  }
  return merged;
}

export function firstGroqKey(...sources: Array<Record<string, string | undefined>>): string {
  for (const source of sources) {
    for (const name of ['GROQ_API_KEY_02', 'GROQ_API_KEY']) {
      const value = (source[name] || '').trim().replace(/^['"]|['"]$/g, '');
      if (value) return value;
    }
  }
  return '';
}
