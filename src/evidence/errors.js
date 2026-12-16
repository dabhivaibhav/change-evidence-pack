/**
 * Forge signals "this user has not granted the app access yet" by throwing
 * NeedsAuthenticationError from asUser() calls. The platform turns that error
 * into its consent prompt (issue panel) or consent card (Rovo), so it must
 * reach the platform instead of being converted into an ordinary error message.
 */
export const isNeedsAuthentication = (error) => error?.name === 'NEEDS_AUTHENTICATION_ERR';

export function rethrowIfNeedsAuthentication(error) {
  if (isNeedsAuthentication(error)) throw error;
}
