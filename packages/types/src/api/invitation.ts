/**
 * Workspace invitation types (invite by link)
 */

import type {Role} from '@plunk/db';

export type InvitationRole = Exclude<Role, 'OWNER'>;

/** Item of GET /workspaces/:id/invitations and result of POST /workspaces/:id/invitations */
export interface WorkspaceInvitationSummary {
  id: string;
  email: string;
  role: InvitationRole;
  status: 'PENDING' | 'ACCEPTED' | 'REVOKED' | 'EXPIRED';
  expiresAt: Date;
  createdAt: Date;
  /** Link to copy: `<DASHBOARD_URI>/auth/signup?invite=<token>` */
  inviteUrl: string;
}

export interface WorkspaceInvitationPage {
  invitations: WorkspaceInvitationSummary[];
  cursor: string | null;
  hasMore: boolean;
}

/** GET /invitations/:token: the only fields the public lookup reveals */
export interface InvitationPreview {
  email: string;
  workspaceName: string;
  role: InvitationRole;
}

/** POST /invitations/accept */
export interface AcceptedInvitation {
  workspaceId: string;
  workspaceName: string;
  role: Role;
}
