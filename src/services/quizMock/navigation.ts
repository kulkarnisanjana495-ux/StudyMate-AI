export async function advanceAfterSuccessfulSave(
  save: () => Promise<boolean>,
  advance: () => boolean | void | Promise<boolean | void>,
): Promise<boolean> {
  if (!await save()) return false;
  return await advance() !== false;
}
