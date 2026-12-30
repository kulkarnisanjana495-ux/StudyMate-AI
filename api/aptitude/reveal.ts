import { ApiError, json, readJson } from '../../server/pdfLearning/auth.ts';
import { aptitudeRpc, isUuid } from '../../server/aptitude/api.ts';

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await readJson(request);
    if (!isUuid(body.attemptId) || !isUuid(body.questionId)) throw new ApiError(400, 'A valid attempt and question are required.');
    return aptitudeRpc(request, 'reveal_aptitude_answer', { p_attempt_id: body.attemptId, p_question_id: body.questionId }, 'reveal the learning solution');
  } catch (error) {
    return json({ error: error instanceof ApiError ? error.message : 'Could not reveal the solution.' }, error instanceof ApiError ? error.status : 500);
  }
}
