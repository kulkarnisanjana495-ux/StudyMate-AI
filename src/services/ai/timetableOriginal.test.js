import {it, expect, vi} from 'vitest';
import {File} from 'node:buffer';
import {originalPath,verifyOriginal,fingerprintFile,ownedPath} from './timetableOriginal.js';

async function fixture(name='Final TT.pdf') {
  const file=new File(['original'], name);
  const doc={id:'id',user_id:'student',storage_bucket:'exam-timetables',storage_path:'student/id/Final%20TT.pdf',
    original_filename:name,file_fingerprint:await fingerprintFile(file)};
  let blob=file;
  const bucket={
    info:vi.fn(async()=>blob ? {data:{bucketId:'exam-timetables'}} : {error:{status:400}}),
    list:vi.fn(async()=>({data:[]})),
    download:vi.fn(async()=>({data:blob})),
    upload:vi.fn(async(_,file)=>{blob=file;return {}}),
    update:vi.fn(async(_,file)=>{blob=file;return {}})
  };
  const client={from:()=>({
    select(){return this},eq(){return this},is(){return this},
    update(values){Object.assign(doc,values);return this},maybeSingle(){return {data:doc}}
  }),storage:{from:()=>bucket}};
  return {file,doc,bucket,set:value=>{blob=value},verify:(...args)=>verifyOriginal(client,'student','id',...args)};
}

it.each(['TT.docx','CIE 2.pdf','scan.pdf','camera.pdf','A ?#% हिंदी.jpg','B.jpeg','C.png','D.webp'])(
  'uses an opaque key and verifies the same bytes after reload for %s',async name=>{
    const {doc,verify,file}=await fixture(name);
    doc.storage_path=originalPath('student','id',name);
    expect(doc.storage_path).toMatch(/^student\/id\/[a-f0-9-]+\.[a-z]+$/);
    expect(await verify(file)).toEqual(await verify());
  });

it('repairs the original key only after successful authenticated download and reuses it',async()=>{
  const {doc,bucket,verify}=await fixture();
  bucket.download.mockResolvedValueOnce({error:new Error('offline')});
  await expect(verify()).rejects.toThrow('offline');
  expect(doc.storage_path).toContain('%20');
  expect((await verify()).path).toBe('student/id/Final TT.pdf');
  expect(doc.storage_path).toBe('student/id/Final TT.pdf');
  await verify();
  expect(bucket.upload).not.toHaveBeenCalled();
});

it.each([null,new File(['different'],'Final TT.pdf')])('restores only fingerprint-matching bytes',async value=>{
  const {file,verify,set,bucket}=await fixture();
  set(value);
  await expect(verify()).rejects.toThrow(value?'STORAGE_CONTENT_MISMATCH':'STORAGE_OBJECT_MISSING');
  await expect(verify(new File(['wrong'],file.name),true)).rejects.toThrow('WRONG_ORIGINAL');
  await verify(file,true);
  await verify(file,true);
  expect(value?bucket.update:bucket.upload).toHaveBeenCalledTimes(1);
});

it('rejects another owner, another document, traversal and pending deletion before Storage',async()=>{
  const {doc,bucket,verify}=await fixture();
  expect(()=>ownedPath(doc,'other','id')).toThrow();
  expect(()=>ownedPath(doc,'student','other')).toThrow();
  expect(()=>ownedPath({...doc,storage_path:'student/id/..%2Fother'},'student','id')).toThrow();
  doc.deletion_requested_at='now';
  await expect(verify()).rejects.toThrow('DOCUMENT_DELETE_IN_PROGRESS');
  expect(bucket.info).not.toHaveBeenCalled();
});
