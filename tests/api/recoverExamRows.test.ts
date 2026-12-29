import { expect, it, vi, afterEach } from 'vitest';
import { recoverExamRows } from '../../server/recoverExamRows';
afterEach(()=>{vi.restoreAllMocks()});

it('uses the configured fallback only for extraction and returns reviewable document fields',async()=>{
  const row={subject:'Physics',date:'2035-01-18',examTime:'10 AM',subjectCode:'PHY101'};
  const network=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(new Response('offline',{status:503}))
    .mockResolvedValueOnce(Response.json({choices:[{message:{content:JSON.stringify({exams:[row]})}}]}));
  const source='Physics PHY101 18 January 2035 10 AM';
  expect(await recoverExamRows(source,{},'test')).toEqual([]);
  expect(network).not.toHaveBeenCalled();
  const rows=await recoverExamRows(source,{NVIDIA_API_KEY:'test',NVIDIA_MODEL:'test',GROQ_API_KEY:'test',GROQ_REFINEMENT_MODEL:'test'},'test');
  expect(rows[0]).toMatchObject(row);
  expect(network).toHaveBeenCalledTimes(2);
  expect(String(network.mock.calls[0][0])).toContain('nvidia');
  expect(String(network.mock.calls[1][0])).toContain('groq');
});
