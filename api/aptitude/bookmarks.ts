import { ApiError, json, readJson } from '../../server/pdfLearning/auth.ts';
import { aptitudeRpc, isUuid } from '../../server/aptitude/api.ts';

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await readJson(request);
    if (body.action === 'list') return aptitudeRpc(request, 'list_aptitude_bookmarks', {}, 'load your bookmarked questions');
    if (!isUuid(body.questionId) || !['add','remove'].includes(String(body.action))) throw new ApiError(400, 'Choose a valid bookmark action.');
    return aptitudeRpc(request, 'set_aptitude_bookmark', {
      p_question_id: body.questionId,
      p_saved: body.action === 'add',
    }, 'update your bookmarks');
  } catch (error) {
    if (error instanceof ApiError) return json({ error: error.message }, error.status);
    console.error('[aptitude] Bookmark operation failed', { errorName: error instanceof Error ? error.name : 'UnknownError' });
    return json({ error: 'Could not update your bookmarks. Please retry.' }, 500);
  }
}
