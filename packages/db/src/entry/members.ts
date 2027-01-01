import type { MemberStore } from "@werft-ai/platform";
import { createPostgresMemberStore as createMemberStoreWith } from "../access-control/members.ts";
import type { Database } from "../queries.ts";
import { confirmTokenRevoked } from "../secrets/token-revocations.ts";
import { releaseSharedTakeoverMarks as releaseSharedTakeoverMarksWith } from "../sessions/departed-turns.ts";
import { cancelAddressRequestsOfPerson } from "../sessions/egress-allow-requests.ts";
import { accessEndsStores } from "../surface/access-ends-stores.ts";
import { slackSessionStopParticipation } from "../surface/channel-stop.ts";
import { endDepartedAsks } from "../surface/departed-asks.ts";
import { slackOutsideStopNotices } from "../surface/outside-stop-notices.ts";
import { continuationSources } from "./parts.ts";

export * from "../access-control/auth-attempts.ts";
export { departedMembers } from "../access-control/departed-members.ts";
export { deleteDepartedTraces } from "../access-control/departed-traces.ts";
export * from "../access-control/identity.ts";
export * from "../access-control/identity-reader.ts";
export * from "../access-control/identity-store.ts";
export * from "../access-control/invites.ts";
export * from "../access-control/linked-accounts.ts";
export {
  createPostgresLinkedSlackAccountStore,
  createPostgresOutsiderReads,
  type LinkedSlackTeam,
  linkedSlackTeams,
} from "../access-control/linked-slack-accounts.ts";
export * from "../access-control/login-methods.ts";
export * from "../access-control/login-providers.ts";
export * from "../access-control/login-sessions.ts";
export * from "../access-control/login-settings.ts";
export { signInBlocked } from "../access-control/member-blocks.ts";
export * from "../access-control/member-teams.ts";
export * from "../access-control/primary-owner.ts";
export { createPostgresProfileStore } from "../access-control/profiles.ts";
export { createPostgresLoginDirectoryAdminStore } from "../surface/access-ends-stores.ts";
export * from "../surface/member-notices.ts";

/** A departed person's turns stop as their own interrupt and stop would. */
const departedTurnsSurface = {
  ...continuationSources,
  queuedInputCancelled: slackSessionStopParticipation.queuedInputCancelled,
  ...slackOutsideStopNotices,
};

const onAccessCut: Parameters<typeof createMemberStoreWith>[2] = (
  tx,
  userId,
  workspaceId,
) => endDepartedAsks(tx, userId, workspaceId, cancelAddressRequestsOfPerson);

export const createPostgresMemberStore = (db: Database): MemberStore => ({
  ...createMemberStoreWith(db, departedTurnsSurface, onAccessCut),
  confirmTokenRevoked: (input) => confirmTokenRevoked(db, input),
});

export const { createPostgresAccessEnds, createPostgresLoginDirectoryStore } =
  accessEndsStores(departedTurnsSurface, onAccessCut);

/** The upgrade pass over takeover marks, telling threads as a disable does. */
export const releaseSharedTakeoverMarks = (db: Database) =>
  releaseSharedTakeoverMarksWith(db, departedTurnsSurface);
