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
