export type QuizMockDeleteResult =
  | { ok: true }
  | { ok: false; reason: 'invalid_session_id' | 'not_found' | 'ownership_check_failed' | 'delete_failed' };

export async function deleteOwnedQuizMockSession(
  sessionId: unknown,
  userId: string,
  dependencies: {
    isOwnedByUser: (sessionId: string, userId: string) => Promise<boolean>;
    deleteOwnedSession: (sessionId: string, userId: string) => Promise<boolean>;
  },
): Promise<QuizMockDeleteResult> {
  if (typeof sessionId !== 'string' || !/^[0-9a-f-]{36}$/i.test(sessionId) || !userId) {
    return { ok: false, reason: 'invalid_session_id' };
  }

  let owned: boolean;
  try {
    owned = await dependencies.isOwnedByUser(sessionId, userId);
  } catch {
    return { ok: false, reason: 'ownership_check_failed' };
  }
  if (!owned) return { ok: false, reason: 'not_found' };

  try {
    if (!await dependencies.deleteOwnedSession(sessionId, userId)) {
      return { ok: false, reason: 'delete_failed' };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'delete_failed' };
  }
}
