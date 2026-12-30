import { ApiError, json, readJson } from '../../server/pdfLearning/auth.ts';
import { aptitudeRpc, isUuid } from '../../server/aptitude/api.ts';

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await readJson(request);
    if (!isUuid(body.attemptId)) throw new ApiError(400, 'A valid attempt id is required.');
    return aptitudeRpc(request, 'get_aptitude_attempt', { p_attempt_id: body.attemptId }, 'load the aptitude attempt');
  } catch (error) {
    return json({ error: error instanceof ApiError ? error.message : 'Could not load the aptitude attempt.' }, error instanceof ApiError ? error.status : 500);
  }
}
