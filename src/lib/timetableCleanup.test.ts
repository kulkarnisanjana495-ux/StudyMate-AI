// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanupRetry} from './timetableCleanup';

afterEach(()=>{localStorage.clear();vi.useRealTimers();});

it('persists retries per owner and document and limits duplicate attempts across refreshes',async()=>{
  vi.useFakeTimers();
  const work = vi.fn(async()=>{});
  const retry = cleanupRetry('student','document');
  expect(retry.read()).toBeNull();
  retry.schedule();
  expect(cleanupRetry('other','document').read()).toBeNull();
  expect(cleanupRetry('student','other').read()).toBeNull();
  for (const delay of [5000,30000,120000]) {
    const refreshed = cleanupRetry('student','document');
    expect(refreshed.read()?.due).toBe(Date.now()+delay);
    await refreshed.run(work);
    vi.advanceTimersByTime(delay);
    await Promise.all([refreshed.run(work),retry.run(work)]);
  }
  expect(work).toHaveBeenCalledTimes(3);
  expect(retry.read()).toBeNull();
  retry.schedule();
  retry.clear();
  expect(retry.read()).toBeNull();
});
