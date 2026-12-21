/**
 * Minimum length for a NEW password (sign-up). Existing shorter passwords keep
 * working for sign-in. The same number must be set in the Firebase password
 * policy so that the password-reset page enforces it too.
 */
export const MIN_NEW_PASSWORD_LENGTH = 12;
