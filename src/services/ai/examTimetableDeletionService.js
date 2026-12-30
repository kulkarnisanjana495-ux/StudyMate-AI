import { ownedPath, originalExists } from './timetableOriginal.js';
import { createClient } from '@supabase/supabase-js';

const pendingDeletions = new Map();
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STORAGE_BUCKET = 'exam-timetables';

const deletionError = (operation, message, status = 502, code = 'TIMETABLE_DELETE_FAILED') => (
  Object.assign(new Error(message), { operation, status, code })
);

const getStorageReference = (document, userId) => {
  if (!document || (!document.storage_path && !document.storage_bucket)) return null;
  try {
    return {bucket: STORAGE_BUCKET, path: ownedPath(document,userId,document.id)};
  } catch {
    throw deletionError('verify_storage_reference','Cannot verify ownership of this timetable file.',403,'STORAGE_OWNER_MISMATCH');
  }
};

const storageObjectExists = (storage,bucket,path) => originalExists(storage.from(bucket),path);

const removeStorageObject = async (storage, reference) => {
  if (!reference) return false;
  if (await storageObjectExists(storage, reference.bucket, reference.path)) {
    const { error } = await storage.from(reference.bucket).remove([reference.path]);
    if (error && await storageObjectExists(storage, reference.bucket, reference.path)) {
      throw Object.assign(error, { operation: 'remove_storage_object' });
    }
  }
  if (await storageObjectExists(storage, reference.bucket, reference.path)) {
    throw deletionError('verify_storage_removal', 'The uploaded file still exists in Storage.', 502, 'STORAGE_DELETE_UNVERIFIED');
  }
  return true;
};

const readQuery = async (query, operation) => {
  const { data, error } = await query;
  if (error) throw Object.assign(error, { operation });
  return data;
};

export async function handleExamTimetableDeletionRequest({
  body,
  authorization,
  env,
  requestId = 'untracked',
  clientFactory = createClient,
}) {
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return { status: 401, body: { error: 'AUTH_REQUIRED' } };
  const supabaseUrl = env.VITE_SUPABASE_URL;
  const supabaseAnonKey = env.VITE_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) return { status: 503, body: { error: 'AUTH_UNAVAILABLE' } };

  const timetableId = typeof body?.timetableId === 'string' && UUID_PATTERN.test(body.timetableId)
    ? body.timetableId
    : null;
  if (body?.timetableId != null && !timetableId) {
    return { status: 400, body: { error: 'INVALID_DELETE_REQUEST' } };
  }
  if (body?.examIds != null && (!Array.isArray(body.examIds)
    || body.examIds.some((id) => typeof id !== 'string' || !UUID_PATTERN.test(id)))) {
    return { status: 400, body: { error: 'INVALID_DELETE_REQUEST' } };
  }
  const examIds = Array.isArray(body?.examIds) ? [...new Set(body.examIds)] : [];
  if ((!timetableId && !examIds.length) || (timetableId && examIds.length) || examIds.length > 500) {
    return { status: 400, body: { error: 'INVALID_DELETE_REQUEST' } };
  }

  const authClient = clientFactory(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  let authResult;
  try {
    authResult = await authClient.auth.getUser(token);
  } catch {
    return { status: 502, body: { error: 'AUTH_VERIFICATION_FAILED' } };
  }
  if (authResult.error || !authResult.data?.user) {
    return { status: authResult.error?.status === 401 ? 401 : 502, body: { error: 'AUTH_REQUIRED' } };
  }

  const user = authResult.data.user;
  const client = clientFactory(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  // Coalesce duplicate requests only after authenticating the caller. Other
  // instances still rely on conditional updates and the locked deletion RPC.
  const key = timetableId && [supabaseUrl,user.id,timetableId,Boolean(body.retryOnly)].join(':');
  if (!key) return deleteOwned({client,user,timetableId,examIds,body,requestId});
  if (pendingDeletions.has(key)) return pendingDeletions.get(key);
  const work = deleteOwned({client,user,timetableId,examIds,body,requestId});
  pendingDeletions.set(key,work);
  try { return await work; }
  finally { pendingDeletions.delete(key); }
}

async function deleteOwned({client,user,timetableId,examIds,body,requestId}) {
  let operation = 'load_owned_timetable';
  let deletionAccepted = false;
  try {
    let document = null;
    if (timetableId) {
      document = await readQuery(
        client.from('exam_timetable_documents').select('id, user_id, storage_bucket, storage_path, deletion_requested_at, storage_delete_completed_at')
          .eq('id', timetableId).eq('user_id', user.id).maybeSingle(),
        operation,
      );
    }

    operation = 'load_owned_examinations';
    const examQuery = client.from('exam_timetable_exams')
      .select('id, timetable_id')
      .eq('user_id', user.id);
    const exams = await readQuery(
      timetableId ? examQuery.eq('timetable_id', timetableId) : examQuery.in('id', examIds),
      operation,
    ) || [];
    if (!timetableId && exams.length !== examIds.length) {
      throw deletionError(operation, 'One or more selected examinations are not owned by the authenticated student.', 404, 'TIMETABLE_NOT_FOUND');
    }

    operation = 'verify_storage_reference';
    const reference = getStorageReference(document, user.id);
    if (body.retryOnly && document && !document.deletion_requested_at && !document.storage_delete_completed_at) {
      throw deletionError(operation, 'The saved document reference could not be verified for this timetable.', 404, 'TIMETABLE_NOT_FOUND');
    }
    if (document && (document.user_id !== user.id || document.id !== timetableId)) {
      throw deletionError(operation, 'The timetable does not belong to the authenticated student.', 404, 'TIMETABLE_NOT_FOUND');
    }
    if (timetableId && !document && exams.length) {
      throw deletionError(operation, 'The timetable document record is missing; cleanup cannot be safely queued.', 409, 'TIMETABLE_DOCUMENT_MISSING');
    }

    if (timetableId && !document && !exams.length) {
      return {status:200,body:{accepted:true,complete:true,success:true,deletedCount:0,storageDeleted:false}};
    }
    deletionAccepted = Boolean(document?.deletion_requested_at);
    if (document && (!deletionAccepted || (reference && reference.path !== document.storage_path))) {
      operation = 'queue_timetable_cleanup';
      const queue = client.from('exam_timetable_documents')
        .update({
          ...(reference ? {storage_path:reference.path} : {}),
          deletion_requested_at: document.deletion_requested_at || new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', timetableId).eq('user_id', user.id);
      const {data,error} = await (reference ? queue.eq('storage_path', document.storage_path) : queue.is('storage_path',null))
        .select('id, deletion_requested_at').maybeSingle();
      if (error) throw Object.assign(error, { operation });
      if (!data?.id || !data.deletion_requested_at) {
        throw deletionError(operation, 'The cleanup request could not be verified.', 502, 'DELETE_QUEUE_UNVERIFIED');
      }
      deletionAccepted = true;
    }

    // Only remove storage object if deleting the complete timetable document,
    // or if cleaning up orphaned legacy exams where no parent document exists.
    const shouldRemoveStorage = Boolean(reference && (timetableId || !document));
    operation = 'remove_storage_object';
    const storageDeleted = shouldRemoveStorage && !document.storage_delete_completed_at
      ? await removeStorageObject(client.storage, reference)
      : false;

    if (storageDeleted && reference && document) {
      operation = 'persist_storage_removal_state';
      const { data, error } = await client.from('exam_timetable_documents')
        .update({ storage_delete_completed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', timetableId).eq('user_id', user.id)
        .eq('storage_bucket', reference.bucket).eq('storage_path', reference.path)
        .select('id').maybeSingle();
      if (error) throw Object.assign(error, { operation });
      if (data?.id !== timetableId) {
        throw deletionError(operation, 'Storage removal was verified, but its retry state could not be saved.', 502, 'DELETE_RETRY_STATE_UNVERIFIED');
      }
    }

    operation = 'delete_owned_timetable';
    const { data: rpcData, error: rpcError } = await client.rpc('delete_exam_timetable_owned', {
      p_timetable_id: timetableId,
      p_exam_ids: timetableId ? [] : examIds,
      p_storage_bucket: shouldRemoveStorage ? reference?.bucket || null : null,
      p_storage_path: shouldRemoveStorage ? reference?.path || null : null,
    });
    if (rpcError) throw Object.assign(rpcError, { operation });
    const result = (Array.isArray(rpcData) ? rpcData[0] : rpcData);
    if (!result || !Array.isArray(result.deleted_ids) || typeof result.deleted_count !== 'number'
      || result.deleted_count !== result.deleted_ids.length) {
      throw deletionError(operation, 'The database did not return a verified deletion result.', 502, 'DATABASE_DELETE_UNVERIFIED');
    }

    return {
      status: 200,
      body: {
        accepted: true,
        complete: true,
        success: true,
        deletedCount: result.deleted_count,
        storageDeleted,
      },
    };
  } catch (error) {
    const details = error && typeof error === 'object' ? error : {};
    console.error('[exam-timetable] Server timetable deletion failed', {
      requestId,
      operation: details.operation || operation,
      name: details.name,
      code: details.code,
      status: details.status,
      statusCode: details.statusCode,
      timetableId,
    });
    if (deletionAccepted) {
      return {
        status: 202,
        body: {
          accepted: true,
          complete: false,
          cleanupPending: true,
          error: details.code || 'TIMETABLE_DELETE_FAILED',
          message: 'Cleanup is temporarily incomplete. Retry Cleanup to resume.',
          operation: details.operation || operation,
          requestId,
        },
      };
    }
    return {
      status: details.status === 403 || details.status === 404 ? details.status : 502,
      body: {
        error: details.code || 'TIMETABLE_DELETE_FAILED',
        message: 'Check your account and connection, then retry deletion.',
        operation: details.operation || operation,
        requestId,
      },
    };
  }
}
