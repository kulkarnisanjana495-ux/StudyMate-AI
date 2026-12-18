export async function deleteQuizHistoryItem(
  sessionId: string,
  confirmed: boolean,
  deleteRequest: (sessionId: string) => Promise<unknown>,
  removeFromVisibleHistory: (sessionId: string) => void,
  refreshHistory: () => Promise<unknown>,
): Promise<boolean> {
  if (!confirmed) return false;
  await deleteRequest(sessionId);
  removeFromVisibleHistory(sessionId);
  await refreshHistory();
  return true;
}
