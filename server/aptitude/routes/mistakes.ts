import { aptitudeRpc } from '../api.ts';
export async function POST(request: Request): Promise<Response> {
  return aptitudeRpc(request, 'list_aptitude_mistakes', {}, 'load your mistake notebook');
}
