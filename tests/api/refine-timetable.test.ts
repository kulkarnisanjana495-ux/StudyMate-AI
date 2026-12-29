import { expect, it, vi, afterEach } from 'vitest';
import handler from '../../api/refine-timetable';
import * as providers from '../../server/aiProviderService';

afterEach(() => { vi.restoreAllMocks(); });
it('retires legacy draft enrichment including web searches', () => {
  const fetchSpy = vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('offline'));
  const provider = vi.spyOn(providers,'callAiWithFailover').mockRejectedValue(Error('offline'));
  const status = vi.fn(() => ({json:vi.fn()}));
  handler({method:'POST',body:{draftPlan:[{}],enableWebSearch:true}}, {status});
  expect(status).toHaveBeenCalledWith(410);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(provider).not.toHaveBeenCalled();
});
