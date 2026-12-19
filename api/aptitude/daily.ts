import { ApiError, json, readJson } from '../../server/pdfLearning/auth.ts';
import { aptitudeRpc } from '../../server/aptitude/api.ts';

export async function POST(request: Request): Promise<Response> {
  try {
    const body = await readJson(request);
    if (body.action === 'submit') {
      if (!Number.isInteger(body.selectedOption) || Number(body.selectedOption) < 0 || Number(body.selectedOption) > 3) throw new ApiError(400, 'Choose one of the available answers.');
      return aptitudeRpc(request, 'submit_aptitude_daily_challenge', { p_selected_option: body.selectedOption }, 'submit the daily challenge');
    }
    return aptitudeRpc(request, 'get_aptitude_daily_challenge', {}, 'load the daily challenge');
  } catch (error) {
    return json({ error: error instanceof ApiError ? error.message : 'Could not load the daily challenge.' }, error instanceof ApiError ? error.status : 500);
  }
}
