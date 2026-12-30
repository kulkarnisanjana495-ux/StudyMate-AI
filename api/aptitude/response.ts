import { ApiError, json, readJson } from '../../server/pdfLearning/auth.ts';
import { aptitudeRpc, isUuid } from '../../server/aptitude/api.ts';

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await readJson(request);
    if (!isUuid(body.attemptId) || !isUuid(body.questionId)) throw new ApiError(400, 'A valid attempt and question are required.');
    if (body.selectedOption !== null && (!Number.isInteger(body.selectedOption) || Number(body.selectedOption) < 0 || Number(body.selectedOption) > 3)) throw new ApiError(400, 'Choose one of the available answers.');
    if (typeof body.flagged !== 'boolean') throw new ApiError(400, 'Invalid review status.');
    if (!Number.isInteger(body.timeSpentSeconds) || Number(body.timeSpentSeconds) < 0 || Number(body.timeSpentSeconds) > 3600) throw new ApiError(400, 'Invalid question time.');
    return aptitudeRpc(request, 'save_aptitude_response', {
      p_attempt_id: body.attemptId, p_question_id: body.questionId,
      p_selected_option: body.selectedOption, p_flagged: body.flagged,
      p_time_spent_seconds: body.timeSpentSeconds,
    }, 'save your answer');
  } catch (error) {
    return json({ error: error instanceof ApiError ? error.message : 'Could not save your answer.' }, error instanceof ApiError ? error.status : 500);
  }
}
