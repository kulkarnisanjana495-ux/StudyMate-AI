// Stale clients must never forward a saved draft to an inference provider.
export default function handler(_req: unknown, res: { status(code: number): { json(payload: unknown): void } }) {
  return res.status(410).json({ error: 'Timetable refinement has been retired.' });
}
