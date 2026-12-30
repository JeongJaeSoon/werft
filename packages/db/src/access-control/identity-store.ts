import type { UserLocale, ViewMark, WebSessionId } from "@werft-ai/contracts";
import type {
  BootstrapInput,
  ConsumePasswordResetInput,
  ExternalSignInInput,
  IdentityStore,
  IssuePasswordResetInput,
  IssueSetupLinkInput,
  TransferPrimaryOwnerInput,
  ViewMarkOwner,
} from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import { keysRevokedByAdmin } from "./api-keys.ts";
import { findWorkspace } from "./find-workspace.ts";
import {
  bootstrapAdmin,
  consumePasswordReset,
  countLiveAdmins,
  createWebSession,
  findUserForLogin,
  issuePasswordReset,
  issueSetupLink,
  setUserLocale,
  setupLinkIsLive,
  signInWithExternalIdentity,
} from "./identity.ts";
import {
  listLoginSessions,
  renewWebSession,
  resolveWebSession,
  revokeLoginSession,
  revokeOtherLoginSessions,
  revokeWebSession,
} from "./login-sessions.ts";
import { findLiveMembership } from "./member-blocks.ts";
import { newAdminsToldTo } from "./new-admins.ts";
import { passwordResetIsLive } from "./password-reset-verdict.ts";
import {
  noticesEndedByOthers,
  primaryOwnerGivenBy,
  primaryOwnerNamedAt,
  teamManagersMadeAt,
  transferPrimaryOwner,
} from "./primary-owner.ts";
import { markViewSeen, readViewMark } from "./view-marks.ts";

export class DatabaseIdentityStore implements IdentityStore {
  constructor(private readonly db: Database) {}
  countLiveAdmins() {
    return countLiveAdmins(this.db);
  }
  bootstrap(input: BootstrapInput) {
    return bootstrapAdmin(this.db, input);
  }
  issueSetupLink(input: IssueSetupLinkInput) {
    return issueSetupLink(this.db, input);
  }
  setupLinkIsLive(tokenHash: Uint8Array) {
    return setupLinkIsLive(this.db, tokenHash);
  }
  issuePasswordReset(input: IssuePasswordResetInput) {
    return issuePasswordReset(this.db, input);
  }
  transferPrimaryOwner(input: TransferPrimaryOwnerInput) {
    return transferPrimaryOwner(this.db, input);
  }
  primaryOwnerNamedAt(workspaceId: string, userId: string, since: Date) {
    return primaryOwnerNamedAt(this.db, workspaceId, userId, since);
  }
  teamManagersMadeAt(workspaceId: string, since: Date) {
    return teamManagersMadeAt(this.db, workspaceId, since);
  }
  keysRevokedByAdmin(workspaceId: string, userId: string, since: Date) {
    return keysRevokedByAdmin(this.db, workspaceId, userId, since);
  }
  primaryOwnerGivenBy(workspaceId: string, userId: string, since: Date) {
    return primaryOwnerGivenBy(this.db, workspaceId, userId, since);
  }
  noticesEndedByOthers(workspaceId: string, userId: string, since: Date) {
    return noticesEndedByOthers(this.db, workspaceId, userId, since);
  }
  newAdminsToldTo(workspaceId: string, userId: string, since: Date) {
    return newAdminsToldTo(this.db, workspaceId, userId, since);
  }
  passwordResetIsLive(tokenHash: Uint8Array) {
    return passwordResetIsLive(this.db, tokenHash);
  }
  consumePasswordReset(input: ConsumePasswordResetInput) {
    return consumePasswordReset(this.db, input);
  }
  findUserForLogin(email: string) {
    return findUserForLogin(this.db, email);
  }
  findLiveMembership(userId: string) {
    return findLiveMembership(this.db, userId);
  }
  findWorkspace(workspaceId: string) {
    return findWorkspace(this.db, workspaceId);
  }
  createWebSession(input: {
    id: string;
    userId: string;
    verifiedPasswordHash: string;
    tokenHash: Uint8Array;
    ttlMs: number;
    userAgent: string | null;
    maxLive: number;
  }) {
    return createWebSession(this.db, input);
  }
  signInWithExternalIdentity(input: ExternalSignInInput) {
    return signInWithExternalIdentity(this.db, input);
  }
  resolveWebSession(tokenHash: Uint8Array) {
    return resolveWebSession(this.db, tokenHash);
  }
  renewWebSession(sessionId: string, ttlMs: number, renewAfterMs: number) {
    return renewWebSession(this.db, sessionId, ttlMs, renewAfterMs);
  }
  revokeWebSession(tokenHash: Uint8Array) {
    return revokeWebSession(this.db, tokenHash);
  }
  listLoginSessions(userId: string) {
    return listLoginSessions(this.db, userId);
  }
  revokeLoginSession(userId: string, sessionId: WebSessionId) {
    return revokeLoginSession(this.db, userId, sessionId);
  }
  revokeOtherLoginSessions(userId: string, keep: WebSessionId) {
    return revokeOtherLoginSessions(this.db, userId, keep);
  }
  setUserLocale(userId: string, locale: UserLocale) {
    return setUserLocale(this.db, userId, locale);
  }
  readViewMark(owner: ViewMarkOwner, view: ViewMark) {
    return readViewMark(this.db, owner, view);
  }
  markViewSeen(owner: ViewMarkOwner, view: ViewMark, seenAt: Date) {
    return markViewSeen(this.db, owner, view, seenAt);
  }
}
