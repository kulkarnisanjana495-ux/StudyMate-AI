import type { Exam, StudyTask } from '../src/lib/examPreparation';
import { getDateKey } from '../src/lib/examPreparation';
import { generateLocalFirstStudyPlan } from '../src/lib/studyPlanGenerationFlow';

type Input = { mode?: string; exams: Exam[]; tasks?: StudyTask[]; uploadDate?: string; firstStudyDate: string; today?: string };
type Response = { status(code: number): { json(payload: unknown): void } };
const dateKey = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s))
  && new Date(s).toISOString().startsWith(s);

export default function handler(req: { method?: string; body?: unknown }, res: Response) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const body = (req.body || {}) as Input;
  if (body.mode && body.mode !== 'generate') return res.status(400).json({ error: 'Unsupported mode' });
  const { exams, tasks = [], firstStudyDate, uploadDate = firstStudyDate } = body;
  const today = body.today ?? getDateKey();
  if (!dateKey(today) || !dateKey(firstStudyDate) || typeof uploadDate !== 'string' || !Array.isArray(tasks)
    || !Array.isArray(exams) || !exams.length || exams.length > 500
    || exams.some(e => !e || !dateKey(e.date) || !e.id || typeof e.subject !== 'string' || !e.subject.trim())
    || Math.min(...exams.map(e => Date.parse(e.date))) - Date.parse(today) > 3660 * 86400000) {
    return res.status(400).json({ error: 'A valid preparation start and dated exams are required.' });
  }
  try {
    const plan = generateLocalFirstStudyPlan(exams, tasks, uploadDate, today);
    return res.status(200).json({ ...plan, providerUsed: 'local', callCount: 0 });
  } catch (error) {
    return res.status(422).json({ error: error instanceof Error ? error.message : 'Invalid plan.' });
  }
}
