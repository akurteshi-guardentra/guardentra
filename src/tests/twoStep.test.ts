import { describe, expect, it } from 'vitest';
import { normalizeTwoStepCode, twoStepErrorMessage, twoStepSettingsEnabled } from '../lib/twoStep';
import { MIN_NEW_PASSWORD_LENGTH } from '../lib/passwordPolicy';

describe('two-step sign-in helpers', () => {
  it('accepts a six-digit code however it is typed, and nothing else', () => {
    expect(normalizeTwoStepCode('123456')).toBe('123456');
    expect(normalizeTwoStepCode(' 123 456 ')).toBe('123456');
    expect(normalizeTwoStepCode('123-456')).toBe('123456');
    for (const bad of ['', '12345', '1234567', '12345a', 'abcdef', '１２３４５６', '123.456']) {
      expect(normalizeTwoStepCode(bad), bad).toBe('');
    }
  });

  it('shows the Settings card only when the flag is on', () => {
    expect(twoStepSettingsEnabled('1')).toBe(true);
    expect(twoStepSettingsEnabled('true')).toBe(true);
    for (const off of [undefined, '', '0', 'false', 'yes', 1, true]) {
      expect(twoStepSettingsEnabled(off), String(off)).toBe(false);
    }
  });

  it('turns every error into a plain sentence without internal codes', () => {
    for (const code of [
      'auth/invalid-verification-code', 'auth/code-expired', 'auth/requires-recent-login', 'auth/unverified-email',
      'auth/operation-not-allowed', 'auth/too-many-requests', 'auth/network-request-failed', 'auth/internal-error', '',
    ]) {
      const message = twoStepErrorMessage({ code, message: `Firebase: Error (${code}).` });
      expect(message).not.toMatch(/auth\/|Firebase/);
      expect(message.length).toBeGreaterThan(10);
    }
    expect(twoStepErrorMessage(null)).toBe('That did not work. Try again.');
    expect(twoStepErrorMessage({ code: 'auth/operation-not-allowed' })).toBe('Two-step sign-in is not available yet.');
  });

  it('new passwords need 12 characters', () => {
    expect(MIN_NEW_PASSWORD_LENGTH).toBe(12);
  });
});
