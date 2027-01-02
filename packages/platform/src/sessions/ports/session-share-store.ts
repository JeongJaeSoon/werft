import type {
  AdmissionState,
  APPROVAL_PLACE_VALUES,
  ListAuditTargetsResponse,
  PendingRequestKind,
  SessionShareAccess,
  SessionShareScope,
  SessionShareView,
  SessionStatus,
} from "@werft-ai/contracts";
import type {
  ApproverCandidate,
  Principal,
  SessionReachAct,
} from "../../access-control/index.ts";

/**
 * Who is looking at a session. A key no person stands behind (a service
 * key) is no member: it sees the ones it made and the workspace-wide
 * sessions of agents with no managing team (or every one, under axis B
 * `workspace`), and an agent key also its own agent's.
 */
export type SessionViewerIdentity = {
  userId: string | null;
  apiKeyId: string | null;
  /** The agent an agent key reaches; inside that agent. */
  keyAgentId?: string | null;
};

/**
 * The identity with what the policy judged for this request, as
 * ConversationViewer has it: the door of the conversation a session came
 * from. What is not named here is hidden.
 */
export type SessionViewer = SessionViewerIdentity & {
  /**
   * The agents the viewer may use, whose public channels are open to them.
   * Left empty, no public channel's session is seen: a caller says so.
   */
  agentIds: readonly string[];
  /**
   * The conversations of the private channels the viewer is in now; a key
   * never has any.
   */
  privateChannels?: readonly string[];
  guest?: GuestDoor;
};

/**
 * Set for a person held to the workspace's Slack guest setting, whose doors
 * are narrower than their use of the agents: of the public channels, only
 * those they are in now, and their own DMs only while the setting is on.
 */
export type GuestDoor = {
  /** The conversations of the public channels they are in now. */
  publicIn: readonly string[];
  dms: boolean;
};

/**
 * The channel a session came from: a private one behind its door, or for
 * `publicChannels` a public one.
 */
export type PrivateChannelPlace = {
  conversationId: string;
  agentId: string;
  channelId: string;
  /** No binding names the channel's kind: held private all the same. */
  kindUnknown?: true;
  /** Of a code channel: where its work came from, and is still heard. */
  openedFromChannelId?: string;
};

/** Where a request was asked, which decides who may answer it. */
export type ApprovalPlace = (typeof APPROVAL_PLACE_VALUES)[number];

/** A tool permission or question request as the approver table reads it. */
export type RequestPlace = {
  /** Null for a session from before workspaces. */
  workspaceId: string | null;
  agentId: string | null;
  place: ApprovalPlace;
  /**
   * The person who asked for the turn: its requester, a key's creator for a
   * key's turn, else whoever started the session or the key that did.
   */
  requesterUserId: string | null;
  /**
   * Whose a private_session request's session is: the person who started it or
   * took it over, whoever asked for the turn. Null where no person started
   * it, as for an agent key or a routine: no one answers there. Absent
   * elsewhere.
   */
  holderUserId?: string | null;
  /**
   * A routine's run asked, or the agent's own turn that carries one on, in
   * whatever place: no one waits on it, so a new request there is refused.
   */
  unattended?: true;
  /** The channels a private_channel request's session is in. */
  channels: readonly PrivateChannelPlace[];
};

/** Who made a session. A null user is a key's session. */
export type SessionOrigin = {
  creatorUserId: string | null;
  creatorApiKeyId: string | null;
};

/** `revision` is 0 for a session never re-shared, which reads `workspace`. */
export type SessionShare = {
  sessionId: string;
  scope: SessionShareScope;
  userIds: string[];
  teamIds: string[];
  /** Those of the two above chosen to only view it. */
  viewOnlyUserIds: string[];
  viewOnlyTeamIds: string[];
  revision: number;
  updatedBy: string | null;
  updatedAt: Date | null;
  /**
   * `workspace` would reach only those inside the session's agent, whatever
   * the scope is now; false for a session with no agent.
   */
  audienceLimited: boolean;
  /** As the contract's `audience_teams`. */
  audienceTeams?: string[];
  /** As the contract's `audience`. */
  audience?: SessionShareView["audience"];
};

export type SetSessionShareInput = {
  principal: Principal;
  ownerId: string;
  workspaceId: string;
  sessionId: string;
  scope: SessionShareScope;
  /** Only for `people`. */
  userIds: readonly string[];
  /** Only for `team`. */
  teamIds: readonly string[];
  /**
   * Which of them only view it. Not said, one already named stays as it is and
   * a new one goes on with it.
   */
  viewOnlyUserIds?: readonly string[];
  viewOnlyTeamIds?: readonly string[];
  expectedRevision?: number;
  updatedBy: string;
  receiptId: string;
  /** Whom the share is answered to, as in `get`. */
  viewer?: SessionViewer;
};

/**
 * `invalid_target`: a named person is not a live member of the workspace, or
 * a named team does not exist there. `actor_inactive`: the person changing it
 * left since the decision.
 */
export type SetSessionShareResult =
  | { outcome: "changed" | "unchanged"; share: SessionShare }
  | { outcome: "not_found" | "invalid_target" | "actor_inactive" }
  /** A preview session, which no one widens past its creator. */
  | { outcome: "preview_fixed" }
  /** Handed work, seen as the session that handed it on is. */
  | { outcome: "handed_fixed" }
  /** A private_channel session, whose channel alone says who sees it. */
  | { outcome: "channel_fixed" }
  /**
   * A private session, which goes on with the team in a new session, never
   * by widening this one.
   */
  | { outcome: "private_fixed" }
  /** Narrowed to `private`, but no person started it to keep it for. */
  | { outcome: "no_starter" }
  | { outcome: "revision_conflict"; currentRevision: number };

/** A session as a manager lists it: metadata only, never content. */
export type AdminSessionRow = {
  sessionId: string;
  createdByUserId: string | null;
  createdByApiKeyId: string | null;
  agentReleaseId: string | null;
  status: SessionStatus;
  admissionState: AdmissionState;
  shareScope: SessionShareScope;
  createdAt: Date;
  takeoverRequiredAt: Date | null;
};

export interface SessionShareStore {
  /**
   * Whether the viewer sees the session, or with `act` may do that to it.
   * Read now, never cached: a team's members are its members today.
   */
  visibleTo(
    ownerId: string,
    sessionId: string,
    viewer: SessionViewer,
    act?: SessionReachAct,
  ): Promise<boolean>;
  /**
   * When the cleanup of unused sessions hid the session (deleted, being
   * purged or purged); null for one it did not. Read now, never cached.
   */
  cleanedUp(ownerId: string, sessionId: string): Promise<Date | null>;
  /** Whether an owner hid it with its conversation. Read now, never cached. */
  hiddenByAdmin(sessionId: string): Promise<boolean>;
  /**
   * Whether the session's requester was disabled and the frozen list may
   * show it: false for one the cleanup hid. Read now, never cached.
   */
  frozen(ownerId: string, sessionId: string): Promise<boolean>;
  originOf(ownerId: string, sessionId: string): Promise<SessionOrigin | null>;
  /**
   * What `viewer`, who sees the session, may do there, its starter included:
   * `view` when anything about the session keeps them to reading it, whatever
   * its share says, else `continue`. Read now, never cached. Every rule that
   * makes a session view-only for someone belongs here, so the policy and the
   * session's detail follow it alike.
   *
   * The policy is asked before a write opens. A store that answers `view` also
   * owes that answer under the locks of the write (`lockSessionWriter`, a
   * message, a rename) and to input that waits or runs (`submitterStands`).
   */
  shareAccess?(
    ownerId: string,
    sessionId: string,
    viewer: SessionViewer,
  ): Promise<"view" | "continue">;
  /**
   * The private channels of the sessions behind one's door (a
   * `private_channel` share, or a parent conversation that is a private
   * channel, whatever the share): that session's, or with a null id every
   * one of the owner's.
   */
  privateChannels(
    ownerId: string,
    sessionId: string | null,
  ): Promise<PrivateChannelPlace[]>;
  /**
   * The public channels of the sessions behind no private door, as
   * privateChannels has it. Asked for a guest alone.
   */
  publicChannels(
    ownerId: string,
    sessionId: string | null,
  ): Promise<PrivateChannelPlace[]>;
  /**
   * The code channels the session's work went to and was not brought back
   * from, whatever channel it came from. Asked for an answer by someone who is
   * no member, or not known to be one.
   */
  codeChannels(
    ownerId: string,
    sessionId: string,
  ): Promise<PrivateChannelPlace[]>;
  /** The request as the approver table reads it; null when not the session's. */
  requestPlace(
    ownerId: string,
    sessionId: string,
    requestId: string,
  ): Promise<RequestPlace | null>;
  /**
   * Whether every turn of the session was asked for by someone the guest
   * setting holds. False when one was a member's, a key's or a routine's, when
   * whose it was is not known, and for a session with no turn. Asked only for
   * an approval by such a person.
   */
  guestsAlone(ownerId: string, sessionId: string): Promise<boolean>;
  /**
   * Whether the turn the request was asked in is this one person's work alone,
   * with every turn whose input it carries: false when anyone else's word is
   * in it, or whose it is cannot be told. Asked only for an answer by a person
   * of another organization.
   */
  requestAskedOnlyBy(
    ownerId: string,
    sessionId: string,
    requestId: string,
    userId: string,
  ): Promise<boolean>;
  /** What the request asks for; null when not the session's. */
  requestKind(
    ownerId: string,
    sessionId: string,
    requestId: string,
  ): Promise<PendingRequestKind | null>;
  /**
   * requestPlace for a request the turn is about to register, read by the
   * attempt running it; null when that turn is not the attempt's.
   */
  turnPlace(
    sessionId: string,
    attemptId: string,
    turnId: string,
  ): Promise<RequestPlace | null>;
  /**
   * The live members who are the workspace's owners, the agent's
   * managers, or the requester: everyone the table could name, a page at a
   * time, the requester first. Each is in one page only.
   */
  approverCandidatePages(
    workspaceId: string,
    agentId: string | null,
    requesterUserId: string | null,
  ): AsyncIterable<ApproverCandidate[]>;
  /**
   * Told to `viewer`, it has no `audience` for a session of a private channel
   * they do not see.
   */
  get(
    ownerId: string,
    sessionId: string,
    viewer?: SessionViewer,
  ): Promise<SessionShare | null>;
  /**
   * What each person and team named could do in the session were it shared with
   * them, as `shareAccess` and their use of the agent have it now: a team
   * continues only when everyone in it would. One that a share cannot name is
   * left out.
   */
  accessOf(
    ownerId: string,
    sessionId: string,
    of: { userIds: readonly string[]; teamIds: readonly string[] },
  ): Promise<SessionShareAccess>;
  /** Wakes the session's open streams so each re-checks what it may see. */
  set(input: SetSessionShareInput): Promise<SetSessionShareResult>;
  /** Newest first, whatever each session's share. */
  listForAdmin(ownerId: string, limit: number): Promise<AdminSessionRow[]>;
  /**
   * A person's DM conversations, the private channel conversations they
   * asked in, and their frozen sessions or those the viewer's share does
   * not reach. Newest activity first; no content.
   */
  auditTargets(input: {
    ownerId: string;
    workspaceId: string;
    userId: string;
    viewer: SessionViewer;
    cursor?: string;
    limit: number;
  }): Promise<ListAuditTargetsResponse>;
}
