export function canAccessAdminAccount(input: {
  emailVerified: boolean;
  isStudent: boolean;
  hasAdminAccountRecord: boolean;
}): boolean {
  return input.emailVerified && !input.isStudent && input.hasAdminAccountRecord;
}
