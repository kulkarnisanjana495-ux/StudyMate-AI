import {test} from 'node:test';
import assert from 'node:assert/strict';
import {shareUrl} from '../src/services/pdfLearning/shareUrl';

test('production share URLs keep only the HTTPS app origin and opaque token',()=>{
  const token='ab'.repeat(32);
  assert.equal(shareUrl(token,new URL('https://study.example/pdf?private=id#old'),true),
    'https://study.example/#/pdf-share/'+token);
  for(const origin of ['https://localhost','https://127.0.0.1','http://study.example','https://[::1]']){
    assert.throws(()=>shareUrl(token,new URL(origin),true));
  }
  assert.throws(()=>shareUrl(token+'?edit=true',new URL('https://study.example'),true));
});
