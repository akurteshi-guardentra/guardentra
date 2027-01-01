// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { onAuthStateChanged } from 'firebase/auth';
import { AuthProvider } from '../lib/AuthContext';
import {
  __resetSupportIdentityForTests,
  getSupportIdentity,
  loadChatSession,
  saveChatSession,
} from '../lib/support/supportChatClient';

vi.mock('../lib/orgBootstrap', () => ({
  bootstrapUserProfile: vi.fn(async () => undefined),
  claimInviteSeat: vi.fn(async () => undefined),
  inviteWorkspaceIsFull: vi.fn(() => false),
}));

/** The sign-in code tells the support chat who is signed in (#531). */
describe('support chat follows the real sign-in listener', () => {
  let authCb: (user: unknown) => void = () => {};
  beforeEach(() => {
    window.sessionStorage.clear();
    __resetSupportIdentityForTests();
    vi.mocked(onAuthStateChanged).mockImplementation(((_auth: unknown, cb: (user: unknown) => void) => {
      authCb = cb;
      return vi.fn();
    }) as never);
  });
  afterEach(() => cleanup());

  const session = { conversationId: 'a'.repeat(32), secret: 'b'.repeat(48), messages: [{ role: 'visitor' as const, text: 'private' }] };

  it('sign-in, sign-out and a change of account each reach the chat and drop the other person\'s chat', async () => {
    render(<AuthProvider><div /></AuthProvider>);
    expect(getSupportIdentity()).toBeUndefined();
    await act(async () => authCb({ uid: 'user-1', email: 'one@example.com' }));
    expect(getSupportIdentity()).toBe('user-1');
    saveChatSession(session);
    await act(async () => authCb(null));
    expect(getSupportIdentity()).toBeNull();
    expect(loadChatSession()).toBeNull();
    expect(window.sessionStorage.getItem('guardentra.supportChat.v1')).toBeNull();

    await act(async () => authCb({ uid: 'user-1', email: 'one@example.com' }));
    saveChatSession(session);
    await act(async () => authCb({ uid: 'user-2', email: 'two@example.com' }));
    expect(getSupportIdentity()).toBe('user-2');
    expect(window.sessionStorage.getItem('guardentra.supportChat.v1')).toBeNull();
  });

  it('a vendor questionnaire session counts as nobody', async () => {
    render(<AuthProvider><div /></AuthProvider>);
    await act(async () => authCb({ uid: 'portal_asm-1', email: null }));
    expect(getSupportIdentity()).toBeNull();
  });
});
