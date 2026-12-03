/**
 * Workspace membership types
 */

import type {Role} from '@plunk/db';

/**
 * Workspace member with user email
 */
export interface MemberWithEmail {
  userId: string;
  email: string;
  role: Role;
  createdAt: Date;
  /** Stage 6: a member who needs approval writes posts, but scheduling or publishing waits for an approver. */
  requiresApproval?: boolean;
}

/**
 * Workspace owner information
 */
export interface OwnerInfo {
  userId: string;
  email: string;
}

/**
 * Information about disabled workspaces for a user
 */
export interface DisabledWorkspaceInfo {
  hasDisabledWorkspace: boolean;
  disabledWorkspaceNames: string[];
}
