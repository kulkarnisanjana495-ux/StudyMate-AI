const fail = code => { throw Object.assign(new Error(code), { code }); };

export async function fingerprintFile(file) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function originalPath(owner, id, filename) {
  const extension = filename.split('.').pop().toLowerCase();
  if (!/^[a-z0-9]{1,10}$/.test(extension)) fail('UNSUPPORTED_FILE');
  return owner + '/' + id + '/' + crypto.randomUUID() + '.' + extension;
}

// Storage URL requests decode once. JSON remove() and SQL use literal object keys.
export function ownedPath(doc, owner, id) {
  const path = doc.storage_path;
  if (doc.id !== id || doc.user_id !== owner || doc.storage_bucket !== 'exam-timetables'
      || !(path?.startsWith(owner + '/' + id + '/') || path?.startsWith(owner + '/' + id + '-'))) {
    fail('STORAGE_OWNER_MISMATCH');
  }
  const prefix = path.startsWith(owner + '/' + id + '/') ? owner + '/' + id + '/' : owner + '/';
  let name;
  try { name = decodeURIComponent(path.slice(prefix.length)); }
  catch { fail('STORAGE_PATH_INVALID'); }
  if (!name || name === '.' || name === '..' || /[\\/\x00-\x1f?#%]/.test(name)) fail('STORAGE_PATH_INVALID');
  return prefix + name;
}

export async function originalExists(bucket, path) {
  const {data, error} = await bucket.info(path);
  if (!error) {
    if ((data?.bucketId ?? data?.bucket_id) !== 'exam-timetables' || (data.name && data.name !== path && data.name !== path.split("/").pop()))
      fail('STORAGE_METADATA_MISMATCH');
    return true;
  }
  if ([401,403].includes(Number(error.status ?? error.statusCode))) fail('STORAGE_OWNER_MISMATCH');
  if (error.code === 'NoSuchKey' || error.code === 'NotFound') return false;
  // Some Storage versions return 400 for a missing object. A failed request
  // alone cannot establish absence. Check the owner's exact folder.
  if (![400,404].includes(Number(error.status ?? error.statusCode))) throw error;
  const split = path.lastIndexOf('/');
  const name = path.slice(split+1);
  const result = await bucket.list(path.slice(0,split), {search:name,limit:100});
  if (result.error) throw result.error;
  if (!Array.isArray(result.data) || result.data.length >= 100) fail('STORAGE_LIST_INCOMPLETE');
  return result.data.some(item => item.name === name && item.id);
}

/** @param {File | null} selected */
export async function verifyOriginal(client, owner, id, selected = null, restore = false) {
  const table = () => client.from('exam_timetable_documents');
  const {data:doc,error} = await table().select('id,user_id,storage_path,storage_bucket,file_fingerprint,original_filename,content_type,deletion_requested_at,storage_delete_completed_at')
    .eq('user_id',owner).eq('id',id).maybeSingle();
  if (error) throw error;
  if (!doc) fail('STORAGE_OWNER_MISMATCH');
  if (doc.deletion_requested_at || doc.storage_delete_completed_at) fail('DOCUMENT_DELETE_IN_PROGRESS');
  const path = ownedPath(doc,owner,id);
  const bucket = client.storage.from(doc.storage_bucket);
  const hash = selected && await fingerprintFile(selected);
  if (hash && doc.file_fingerprint && hash !== doc.file_fingerprint) fail('WRONG_ORIGINAL');
  const expected = doc.file_fingerprint || hash;
  if (!expected) fail('ORIGINAL_HASH_REQUIRED');
  const read = async () => {
    const result = await bucket.download(path, {}, {cache:'no-store'});
    if (result.error) throw result.error;
    return result.data && await fingerprintFile(result.data);
  };
  const present = await originalExists(bucket,path);
  if (!present || await read() !== expected) {
    if (!restore || !selected || !doc.file_fingerprint) fail(present ? 'STORAGE_CONTENT_MISMATCH' : 'STORAGE_OBJECT_MISSING');
    const options = {contentType:doc.content_type,cacheControl:'0',metadata:{timetable_id:id}};
    const result = present ? await bucket.update(path,selected,options) : await bucket.upload(path,selected,options);
    if (result.error) throw result.error;
    if (await read() !== expected) fail('STORAGE_CONTENT_MISMATCH');
  }
  if (path !== doc.storage_path || !doc.file_fingerprint) {
    const saved = await table().update({storage_path:path,file_fingerprint:expected})
      .eq('id',id).eq('user_id',owner).eq('storage_path',doc.storage_path)
      .is('deletion_requested_at',null).is('storage_delete_completed_at',null).select('id').maybeSingle();
    if (saved.error) throw saved.error;
    if (saved.data?.id !== id) fail('DOCUMENT_CHANGED');
  }
  return {bucket:doc.storage_bucket,path,name:doc.original_filename};
}
