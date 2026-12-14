import { describe, expect, it } from 'vitest';
import { MAX_OWNED_WORKSPACES, canCreateWorkspace } from './workspace-limit';

describe('canCreateWorkspace (OMA-029)', () => {
  it('allows a second workspace for agency/client separation', () => {
    expect(canCreateWorkspace({ ownedWorkspaceCount: 0 })).toBe(true);
    expect(canCreateWorkspace({ ownedWorkspaceCount: 1 })).toBe(true);
    expect(canCreateWorkspace({ ownedWorkspaceCount: MAX_OWNED_WORKSPACES - 1 })).toBe(true);
  });

  it('caps owned workspaces but platform creators bypass the cap', () => {
    expect(canCreateWorkspace({ ownedWorkspaceCount: MAX_OWNED_WORKSPACES })).toBe(false);
    expect(
      canCreateWorkspace({
        ownedWorkspaceCount: MAX_OWNED_WORKSPACES,
        hasPlatformTenantCreate: true,
      }),
    ).toBe(true);
  });
});
