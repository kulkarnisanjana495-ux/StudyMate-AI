import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTutorPromptComponents} from '../supabase/functions/ai-tutor/answerGeneration.ts';
import {academicDepth,tutorOutputBudget} from '../supabase/functions/_shared/academicDepth.ts';
import {buildAskTutorRequest} from '../supabase/functions/_shared/aiTutorRequestContract.ts';

const question = 'Explain how a transformer works';
for (const [marks,range] of [[2,'30-70'],[5,'100-180'],[7,'150-250'],[10,'250-400'],[15,'400-600'],[6,'125-215']] as const) {
  test('academic coverage at '+marks+' marks',()=>{
    for (const expertise of ['beginner','intermediate','expert'] as const) {
      for (const hasPdf of [true,false]) {
        const prompt=buildTutorPromptComponents({question,expertise,marks,hasPdf,pageNumbers:[]});
        assert.ok(prompt.metadataHeader.includes(range));
        assert.match(prompt.metadataHeader,/subpart weights/);
      }
      const body=buildAskTutorRequest({conversationId:'10000000-0000-4000-8000-000000000001',
        question,difficulty:expertise,marks:marks===6?'custom':String(marks),customMarks:marks});
      assert.equal(body.difficulty,expertise);
      assert.equal(body.custom_marks??Number(body.marks),marks);
    }
  });
}
test('no essay target for other formats or auto, no clipping long technical work',()=>{
  for(const prompt of ['Create 5 flashcards','Write 10 MCQs'])assert.doesNotMatch(academicDepth(10,prompt),/250-400/);
  assert.doesNotMatch(buildTutorPromptComponents({question,expertise:'expert',marks:null,hasPdf:false,pageNumbers:[]}).metadataHeader,/words total/);
  assert.ok(tutorOutputBudget(2,'Write code',false)>tutorOutputBudget(2,question,false));
  assert.ok(tutorOutputBudget(15,question,true)>tutorOutputBudget(5,question,true));
});
