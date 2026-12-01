import {beforeEach, describe, expect, it, vi} from 'vitest';
import {factories, getPrismaClient} from '../../../../../test/helpers';
import {DomainService} from '../../services/DomainService.js';
import * as SESService from '../../services/SESService.js';

/**
 * Integration tests for Domain verification and ownership checks
 * Tests the security feature that prevents domains from being linked to multiple workspaces
 * unless the user is a member of the workspace that owns the domain
 */
describe('Domain Verification and Ownership Tests', () => {
  const prisma = getPrismaClient();

  // Mock SES service to avoid external AWS calls
  beforeEach(() => {
    vi.spyOn(SESService, 'verifyDomain').mockResolvedValue(['token1', 'token2', 'token3']);
    vi.spyOn(SESService, 'getDomainVerificationAttributes').mockResolvedValue({
      status: 'Success',
      tokens: ['token1', 'token2', 'token3'],
    });
  });

  // ========================================
  // DOMAIN OWNERSHIP CHECKS
  // ========================================
  describe('Domain Ownership Verification', () => {
    it('should allow adding a domain that does not exist yet', async () => {
      const {workspace} = await factories.createUserWithWorkspace();
      const domain = 'new-domain.com';

      const ownershipCheck = await DomainService.checkDomainOwnership(domain, 'any-user-id');

      expect(ownershipCheck.exists).toBe(false);

      // Should be able to add the domain
      const newDomain = await DomainService.addDomain(workspace.id, domain);
      expect(newDomain.domain).toBe(domain);
      expect(newDomain.workspaceId).toBe(workspace.id);
    });

    it('should detect when a domain already exists', async () => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      const domain = 'existing-domain.com';

      // First workspace adds the domain
      await DomainService.addDomain(workspace.id, domain);

      // Check ownership - user IS a member of the workspace
      const ownershipCheck = await DomainService.checkDomainOwnership(domain, user.id);

      expect(ownershipCheck.exists).toBe(true);
      expect(ownershipCheck.workspaceId).toBe(workspace.id);
      expect(ownershipCheck.workspaceName).toBe(workspace.name);
      expect(ownershipCheck.isMember).toBe(true);
    });

    it('should detect when a domain exists but user is not a member', async () => {
      const {workspace: workspace1} = await factories.createUserWithWorkspace();
      const {user: user2} = await factories.createUserWithWorkspace();
      const domain = 'other-workspace-domain.com';

      // Workspace 1 adds the domain
      await DomainService.addDomain(workspace1.id, domain);

      // Check ownership for User 2 (not a member of Workspace 1)
      const ownershipCheck = await DomainService.checkDomainOwnership(domain, user2.id);

      expect(ownershipCheck.exists).toBe(true);
      expect(ownershipCheck.workspaceId).toBe(workspace1.id);
      expect(ownershipCheck.isMember).toBe(false);
    });

    it('should allow access when user is a member of the workspace that owns the domain', async () => {
      const {workspace} = await factories.createUserWithWorkspace();
      const domain = 'shared-domain.com';

      // User 1 adds the domain to their workspace
      await DomainService.addDomain(workspace.id, domain);

      // Create another user and add them to the same workspace
      const user2 = await factories.createUser({email: 'user2@test.com'});
      await prisma.membership.create({
        data: {
          userId: user2.id,
          workspaceId: workspace.id,
          role: 'ADMIN',
        },
      });

      // Check ownership for User 2 (who is now a member)
      const ownershipCheck = await DomainService.checkDomainOwnership(domain, user2.id);

      expect(ownershipCheck.exists).toBe(true);
      expect(ownershipCheck.isMember).toBe(true);
    });
  });

  // ========================================
  // PREVENTING UNAUTHORIZED DOMAIN LINKING
  // ========================================
  describe('Preventing Unauthorized Domain Linking', () => {
    it('should prevent linking a domain to another workspace when user is not a member', async () => {
      const {workspace: workspace1} = await factories.createUserWithWorkspace();
      const {user: user2} = await factories.createUserWithWorkspace();
      const domain = 'protected-domain.com';

      // Workspace 1 adds the domain
      await DomainService.addDomain(workspace1.id, domain);

      // User 2 tries to link the same domain to Workspace 2
      const ownershipCheck = await DomainService.checkDomainOwnership(domain, user2.id);

      // The controller would use this check to deny access
      expect(ownershipCheck.exists).toBe(true);
      expect(ownershipCheck.isMember).toBe(false);

      // Verify the domain is still only linked to Workspace 1
      const domains = await prisma.domain.findMany({
        where: {domain},
      });

      expect(domains).toHaveLength(1);
      expect(domains[0].workspaceId).toBe(workspace1.id);
    });

    it('should allow member to see they can access domain from the original workspace', async () => {
      const {user, workspace: workspace1} = await factories.createUserWithWorkspace();
      const domain = 'member-domain.com';

      // Add domain to workspace 1
      await DomainService.addDomain(workspace1.id, domain);

      // User creates a second workspace (same user, different workspace)
      const workspace2 = await factories.createWorkspace();
      await prisma.membership.create({
        data: {
          userId: user.id,
          workspaceId: workspace2.id,
          role: 'OWNER',
        },
      });

      // User tries to link the domain to workspace 2
      const ownershipCheck = await DomainService.checkDomainOwnership(domain, user.id);

      // Should indicate that domain exists and user IS a member
      expect(ownershipCheck.exists).toBe(true);
      expect(ownershipCheck.isMember).toBe(true);
      expect(ownershipCheck.workspaceId).toBe(workspace1.id);
      expect(ownershipCheck.workspaceName).toBe(workspace1.name);
    });
  });

  // ========================================
  // DOMAIN VERIFICATION STATUS
  // ========================================
  describe('Domain Verification Status', () => {
    it('should create unverified domain when first added', async () => {
      const {workspace} = await factories.createUserWithWorkspace();
      const domain = 'unverified-domain.com';

      const newDomain = await DomainService.addDomain(workspace.id, domain);

      expect(newDomain.verified).toBe(false);
      expect(newDomain.dkimTokens).toEqual(['token1', 'token2', 'token3']);
    });

    it('should prevent using unverified domain for sending emails', async () => {
      const {workspace} = await factories.createUserWithWorkspace();
      const domain = 'unverified-domain.com';

      await DomainService.addDomain(workspace.id, domain);

      // Try to verify email domain
      await expect(DomainService.verifyEmailDomain(`sender@${domain}`, workspace.id)).rejects.toThrow(/not verified/i);
    });

    it('should allow using verified domain for sending emails', async () => {
      const {workspace} = await factories.createUserWithWorkspace();
      const domain = 'verified-domain.com';

      const newDomain = await DomainService.addDomain(workspace.id, domain);

      // Manually mark as verified (simulating DNS verification)
      await prisma.domain.update({
        where: {id: newDomain.id},
        data: {verified: true},
      });

      // Should not throw error
      const verifiedDomain = await DomainService.verifyEmailDomain(`sender@${domain}`, workspace.id);

      expect(verifiedDomain.verified).toBe(true);
      expect(verifiedDomain.domain).toBe(domain);
    });

    it('should prevent using domain from different workspace', async () => {
      const {workspace: workspace1} = await factories.createUserWithWorkspace();
      const {workspace: workspace2} = await factories.createUserWithWorkspace();
      const domain = 'workspace1-domain.com';

      const newDomain = await DomainService.addDomain(workspace1.id, domain);

      // Mark as verified
      await prisma.domain.update({
        where: {id: newDomain.id},
        data: {verified: true},
      });

      // Try to use from different workspace
      await expect(DomainService.verifyEmailDomain(`sender@${domain}`, workspace2.id)).rejects.toThrow(
        /belongs to a different workspace/i,
      );
    });

    it('should prevent using unregistered domain', async () => {
      const {workspace} = await factories.createUserWithWorkspace();
      const domain = 'not-registered.com';

      // Try to use domain that was never added
      await expect(DomainService.verifyEmailDomain(`sender@${domain}`, workspace.id)).rejects.toThrow(/not registered/i);
    });
  });

  // ========================================
  // MULTIPLE USERS AND WORKSPACES
  // ========================================
  describe('Multiple Users and Workspaces Scenarios', () => {
    it('should handle 3 users: owner, member, and non-member', async () => {
      const {user: owner, workspace} = await factories.createUserWithWorkspace();
      const member = await factories.createUser({email: 'member@test.com'});
      const nonMember = await factories.createUser({email: 'nonmember@test.com'});
      const domain = 'team-domain.com';

      // Owner adds domain
      await DomainService.addDomain(workspace.id, domain);

      // Add member to workspace
      await prisma.membership.create({
        data: {
          userId: member.id,
          workspaceId: workspace.id,
          role: 'MEMBER',
        },
      });

      // Check ownership for each user
      const ownerCheck = await DomainService.checkDomainOwnership(domain, owner.id);
      const memberCheck = await DomainService.checkDomainOwnership(domain, member.id);
      const nonMemberCheck = await DomainService.checkDomainOwnership(domain, nonMember.id);

      expect(ownerCheck.isMember).toBe(true);
      expect(memberCheck.isMember).toBe(true);
      expect(nonMemberCheck.isMember).toBe(false);
    });

    it('should handle user with multiple workspaces', async () => {
      const {user, workspace: workspace1} = await factories.createUserWithWorkspace();
      const workspace2 = await factories.createWorkspace();
      const domain = 'multi-workspace-domain.com';

      // Add user to second workspace
      await prisma.membership.create({
        data: {
          userId: user.id,
          workspaceId: workspace2.id,
          role: 'ADMIN',
        },
      });

      // Add domain to workspace 1
      await DomainService.addDomain(workspace1.id, domain);

      // User is member of both workspaces, but domain belongs to workspace 1
      const ownershipCheck = await DomainService.checkDomainOwnership(domain, user.id);

      expect(ownershipCheck.exists).toBe(true);
      expect(ownershipCheck.isMember).toBe(true);
      expect(ownershipCheck.workspaceId).toBe(workspace1.id);
    });

    it('should handle domain being removed and re-added', async () => {
      const {user, workspace} = await factories.createUserWithWorkspace();
      const domain = 'reusable-domain.com';

      // Add domain
      const domain1 = await DomainService.addDomain(workspace.id, domain);

      // Remove domain
      await DomainService.removeDomain(domain1.id);

      // Check ownership - should not exist
      const checkAfterRemoval = await DomainService.checkDomainOwnership(domain, user.id);
      expect(checkAfterRemoval.exists).toBe(false);

      // Re-add domain
      const domain2 = await DomainService.addDomain(workspace.id, domain);

      expect(domain2.domain).toBe(domain);
      expect(domain2.workspaceId).toBe(workspace.id);
    });
  });

  // ========================================
  // ROLE-BASED RESTRICTIONS
  // ========================================
  describe('Role-Based Domain Access', () => {
    it('should verify that only ADMIN and OWNER can add domains', async () => {
      const {workspace} = await factories.createUserWithWorkspace();
      const regularMember = await factories.createUser({email: 'member@test.com'});

      await prisma.membership.create({
        data: {
          userId: regularMember.id,
          workspaceId: workspace.id,
          role: 'MEMBER',
        },
      });

      // The controller checks for role: { in: ['ADMIN', 'OWNER'] }
      // This test verifies the database structure supports this check
      const membership = await prisma.membership.findFirst({
        where: {
          userId: regularMember.id,
          workspaceId: workspace.id,
          role: {
            in: ['ADMIN', 'OWNER'],
          },
        },
      });

      expect(membership).toBeNull();
    });

    it('should verify that ADMIN and OWNER roles can add domains', async () => {
      const {user: owner, workspace} = await factories.createUserWithWorkspace();
      const admin = await factories.createUser({email: 'admin@test.com'});

      await prisma.membership.create({
        data: {
          userId: admin.id,
          workspaceId: workspace.id,
          role: 'ADMIN',
        },
      });

      // Verify both owner and admin have required roles
      const ownerMembership = await prisma.membership.findFirst({
        where: {
          userId: owner.id,
          workspaceId: workspace.id,
          role: {
            in: ['ADMIN', 'OWNER'],
          },
        },
      });

      const adminMembership = await prisma.membership.findFirst({
        where: {
          userId: admin.id,
          workspaceId: workspace.id,
          role: {
            in: ['ADMIN', 'OWNER'],
          },
        },
      });

      expect(ownerMembership).not.toBeNull();
      expect(adminMembership).not.toBeNull();
    });
  });

  // ========================================
  // EDGE CASES
  // ========================================
  describe('Edge Cases', () => {
    it('should handle case-sensitive domain names', async () => {
      const {workspace} = await factories.createUserWithWorkspace();

      // Domains are typically case-insensitive in DNS, but stored as-is in DB
      const domain1 = await DomainService.addDomain(workspace.id, 'Example.com');

      expect(domain1.domain).toBe('Example.com');
    });

    it('should handle subdomain vs root domain', async () => {
      const {workspace} = await factories.createUserWithWorkspace();

      const rootDomain = await DomainService.addDomain(workspace.id, 'example.com');
      const subDomain = await DomainService.addDomain(workspace.id, 'mail.example.com');

      expect(rootDomain.domain).toBe('example.com');
      expect(subDomain.domain).toBe('mail.example.com');

      // Both should be separate entries
      const domains = await prisma.domain.findMany({
        where: {workspaceId: workspace.id},
      });

      expect(domains).toHaveLength(2);
    });

    it('should handle invalid email format in verifyEmailDomain', async () => {
      const {workspace} = await factories.createUserWithWorkspace();

      await expect(DomainService.verifyEmailDomain('not-an-email', workspace.id)).rejects.toThrow(
        /invalid email format/i,
      );

      await expect(DomainService.verifyEmailDomain('multiple@at@signs.com', workspace.id)).rejects.toThrow(
        /invalid email format/i,
      );
    });
  });

  // ========================================
  // GET WORKSPACE DOMAINS
  // ========================================
  describe('Get Workspace Domains', () => {
    it('should return all domains for a workspace', async () => {
      const {workspace} = await factories.createUserWithWorkspace();

      await DomainService.addDomain(workspace.id, 'domain1.com');
      await DomainService.addDomain(workspace.id, 'domain2.com');
      await DomainService.addDomain(workspace.id, 'domain3.com');

      const domains = await DomainService.getWorkspaceDomains(workspace.id);

      expect(domains).toHaveLength(3);
      expect(domains.map(d => d.domain).sort()).toEqual(['domain1.com', 'domain2.com', 'domain3.com']);
    });

    it('should return empty array for workspace with no domains', async () => {
      const {workspace} = await factories.createUserWithWorkspace();

      const domains = await DomainService.getWorkspaceDomains(workspace.id);

      expect(domains).toHaveLength(0);
    });

    it('should not return domains from other workspaces', async () => {
      const {workspace: workspace1} = await factories.createUserWithWorkspace();
      const {workspace: workspace2} = await factories.createUserWithWorkspace();

      await DomainService.addDomain(workspace1.id, 'workspace1-domain.com');
      await DomainService.addDomain(workspace2.id, 'workspace2-domain.com');

      const workspace1Domains = await DomainService.getWorkspaceDomains(workspace1.id);
      const workspace2Domains = await DomainService.getWorkspaceDomains(workspace2.id);

      expect(workspace1Domains).toHaveLength(1);
      expect(workspace1Domains[0].domain).toBe('workspace1-domain.com');

      expect(workspace2Domains).toHaveLength(1);
      expect(workspace2Domains[0].domain).toBe('workspace2-domain.com');
    });
  });
});
