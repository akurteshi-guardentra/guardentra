import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const flags = vi.hoisted(() => ({ partnerWorkspaces: true }));
const auth = vi.hoisted(() => ({ uid: 'u-1', organizationId: 'org-home' }));
vi.mock('../lib/featureFlags', () => ({ FEATURES: flags }));
vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({ user: { uid: auth.uid }, profile: { organizationId: auth.organizationId, role: 'member' } }),
}));

import {
  activeWorkspaceFor,
  enterWorkspace,
  leaveWorkspace,
  resetActiveWorkspaceForTests,
  useWorkspace,
  workspaceHeaders,
} from '../lib/partner/activeWorkspace';

beforeEach(() => {
  flags.partnerWorkspaces = true;
  auth.uid = 'u-1';
  auth.organizationId = 'org-home';
  window.sessionStorage.clear();
  resetActiveWorkspaceForTests();
});

describe('active workspace', () => {
  it('is the home organization, with no header, until a workspace is chosen', () => {
    const { result } = renderHook(() => useWorkspace());
    expect(result.current).toMatchObject({ organizationId: 'org-home', acting: false, headers: {} });
    expect(workspaceHeaders('u-1')).toEqual({});
  });

  it('switches to the chosen client and back', () => {
    const { result } = renderHook(() => useWorkspace());
    act(() => {
      expect(enterWorkspace('u-1', 'org-client', 'Acme Ltd')).toBe(true);
    });
    expect(result.current).toMatchObject({
      organizationId: 'org-client',
      homeOrganizationId: 'org-home',
      acting: true,
      name: 'Acme Ltd',
      headers: { 'X-Guardentra-Workspace': 'org-client' },
    });
    expect(workspaceHeaders('u-1')).toEqual({ 'X-Guardentra-Workspace': 'org-client' });
    act(() => leaveWorkspace());
    expect(result.current).toMatchObject({ organizationId: 'org-home', acting: false, headers: {} });
    expect(window.sessionStorage.length).toBe(0);
  });

  it('survives a reload in the same tab', () => {
    enterWorkspace('u-1', 'org-client', 'Acme Ltd');
    resetActiveWorkspaceForTests();
    expect(activeWorkspaceFor('u-1')).toMatchObject({ organizationId: 'org-client' });
  });

  it('never carries one person\'s choice over to another person', () => {
    enterWorkspace('u-1', 'org-client', 'Acme Ltd');
    auth.uid = 'u-2';
    const { result } = renderHook(() => useWorkspace());
    expect(result.current).toMatchObject({ organizationId: 'org-home', acting: false, headers: {} });
    expect(workspaceHeaders('u-2')).toEqual({});
    expect(workspaceHeaders(null)).toEqual({});
  });

  it('refuses anything that is not an id, and ignores a tampered stored value', () => {
    expect(enterWorkspace('u-1', 'org/../x', 'x')).toBe(false);
    expect(enterWorkspace('', 'org-client', 'x')).toBe(false);
    window.sessionStorage.setItem('guardentra_active_workspace', '{"uid":"u-1","organizationId":"a b"}');
    resetActiveWorkspaceForTests();
    expect(activeWorkspaceFor('u-1')).toBeNull();
    window.sessionStorage.setItem('guardentra_active_workspace', 'not json');
    resetActiveWorkspaceForTests();
    expect(activeWorkspaceFor('u-1')).toBeNull();
  });

  it('treats a choice of the home organization as no choice', () => {
    enterWorkspace('u-1', 'org-home', 'Home');
    const { result } = renderHook(() => useWorkspace());
    expect(result.current).toMatchObject({ organizationId: 'org-home', acting: false, headers: {} });
  });

  it('does nothing while the flag is off, even with a stored value', () => {
    enterWorkspace('u-1', 'org-client', 'Acme Ltd');
    flags.partnerWorkspaces = false;
    resetActiveWorkspaceForTests();
    expect(activeWorkspaceFor('u-1')).toBeNull();
    expect(workspaceHeaders('u-1')).toEqual({});
    expect(enterWorkspace('u-1', 'org-client', 'Acme Ltd')).toBe(false);
    const { result } = renderHook(() => useWorkspace());
    expect(result.current).toMatchObject({ organizationId: 'org-home', acting: false, headers: {} });
  });
});
