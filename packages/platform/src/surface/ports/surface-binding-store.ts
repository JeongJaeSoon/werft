import type {
  BindingListen,
  BindingMode,
  MemoryWritePolicy,
  ReportModeChoice,
  SessionShareScope,
  SlackChannelSharing,
  SurfaceBindingStatus,
  SurfaceCeiling,
  SurfaceChannelKind,
  SurfaceMembership,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";

/** A Slack channel an agent has sessions or a conversation of. */
export type ChannelSessionPlace = {
  workspaceId: string;
  agentId: string;
  installationId: string;
  teamId: string;
  channelId: string;
};

/** What Slack says a channel is now. */
export type ChannelKindNow = "public_channel" | "private_channel";

/** What `kindNow` may read inside the move, under its lock on the channel. */
export type ChannelKindInside = {
  /**
   * The kind the channel's bindings record, as the private channel's door
   * reads them; null when none knows it.
   */
  bindingKind(): Promise<ChannelKindNow | null>;
};

/**
 * Why a session of a private channel is not moved: its channel's
 * conversation cannot be decided (the link names no usable channel, or the
 * session's parent is another conversation), or it has no workspace to
 * share in, or its share changed while it was being moved (run again).
 */
export type ChannelSessionSkip =
  | "no_channel_conversation"
  | "no_workspace"
  | "share_changed";

export type ChannelScopeMove = {
  sessionId: string;
  from: SessionShareScope;
  to: SessionShareScope;
};

/** How a channel's sessions follow its kind. */
export type ChannelScopePlan = {
  moves: ChannelScopeMove[];
  /** Narrowed to their creator: kept private, never widened to the channel. */
  keptPrivate: string[];
  /** Shared with the people or team chosen, who stay so whatever the kind. */
  keptChosen: string[];
  unchanged: string[];
  skipped: { sessionId: string; reason: ChannelSessionSkip }[];
};

export type ChannelKindChanged = ChannelScopePlan & {
  binding: "now_private" | "now_public" | "unchanged";
  /** Whether a line telling the channel of the widening was queued. */
  told: boolean;
};

/**
 * Who changed a channel's kind. With it, every session the move writes gets a
 * `share_session` receipt in the move's transaction, and the binding's
 * receipt carries the same `ref`.
 */
export type ChannelScopeChange = {
  /**
   * The scheduled check's run or the answer Slack gave (`run_id`), or the
   * Slack event (`event_id`).
   */
  ref: { run_id: string } | { event_id: string };
  reason:
    | "slack_channel_converted"
    | "slack_message_channel_kind"
    | "slack_answered_private"
    | "daily_channel_kind_check";
  by: "slack_event" | "slack_answer" | "scheduled_check";
  /** Read after `kindNow`: the kind did not come from Slack (no install or no bot token). */
  noInstall(): boolean;
};

export type SurfaceBindingRecord = {
  id: string;
  workspaceId: string;
  agentId: string;
  installationId: string | null;
  /** The Slack channel id; null on the install's DM binding. */
  channelId: string | null;
  channelKind: SurfaceChannelKind | null;
  mode: BindingMode;
  listen: BindingListen;
  m1JudgmentsPerHour: number;
  /** Null until a person picks one: the agent's rollout then says. */
  reportMode: ReportModeChoice | null;
  ceiling: SurfaceCeiling;
  home: boolean;
  memoryWritePolicy: MemoryWritePolicy;
  /**
   * Whether the channel's MCP calls may use the agent's own account: as an
   * owner set the channel, or as the agent's "every public channel" says of a
   * public channel no one set. Never where another organization shares it.
   */
  agentAccount: boolean;
  /**
   * When a guest in the channel paused `agentAccount`; null while not. Only
   * an owner's turn-on ends it.
   */
  agentAccountGuestPausedAt: Date | null;
  status: SurfaceBindingStatus;
  approvedAt: Date | null;
  /** Null until Slack was asked; always null on the DM binding. */
  membership: SurfaceMembership | null;
  muted: boolean;
  /**
   * Whether Slack last said another organization shares the channel. Absent
   * where a store does not read it.
   */
  externalShared?: boolean;
  /**
   * When Slack last said whether another organization shares the channel;
   * null until it was asked. Absent where a store does not read it.
   */
  sharingObservedAt?: Date | null;
  /**
   * While another organization shares the channel: whether an agent's manager
   * turned on connected tools and posting files there, and whether the
   * workspace lets agents be called there. Absent where a store does not read
   * them.
   */
  sharedTools?: boolean;
  sharedFiles?: boolean;
  sharedCalls?: boolean;
  /** The emergency stop the channel is under; null when there is none. */
  emergencyStop?: SurfaceEmergencyStop | null;
  /** When, by whom and where `listen` last changed; null until it did. */
  listenChanged?: SurfaceListenChange | null;
  /** Whether it was opened for one session's work. Only `list` reads it. */
  codeChannel?: boolean;
  revision: number;
  createdAt: Date;
  revokedAt: Date | null;
};

export type SurfaceListenChange = {
  at: Date;
  /** Null once the person is no longer a user. */
  by: { userId: string; name: string } | null;
  via: "slack" | "web";
};

export type SurfaceEmergencyStop = {
  stoppedAt: Date;
  /** Null once the person is no longer a user. */
  stoppedBy: { userId: string; name: string } | null;
  reason: string;
};

export type EmergencyStopCounts = {
  /** Open task sessions of the channel paused. */
  sessions: number;
  /** Task and conversation turns cut off while running. */
  turns: number;
  /** Posts to the channel that had not gone yet, cancelled. */
  posts: number;
};

export type EmergencyStopResult =
  | {
      outcome: "stopped";
      binding: SurfaceBindingRecord;
      receiptId: string;
      stopped: EmergencyStopCounts;
    }
  | { outcome: "not_found" }
  // The install's DM binding: no channel to stop.
  | { outcome: "not_channel" }
  | { outcome: "already_stopped" }
  | { outcome: "actor_inactive" }
  | { outcome: "outranked" };

export type SetSurfaceBindingResult =
  | {
      outcome: "set";
      binding: SurfaceBindingRecord;
      receiptId: string;
      /** Messages the channel held for judgment that the save dropped. */
      droppedBuffered: number;
    }
  | { outcome: "agent_not_found" }
  // The agent has no live identity, so no install to bind a channel of.
  | { outcome: "not_installed" }
  // A concurrent write took the channel, the DM row or the home first.
  | { outcome: "conflict" }
  | { outcome: "pending_home" }
  // Turning an emergency-stopped channel on again names no reason.
  | { outcome: "reason_required" }
  // The agent's account asked for where Slack last said another organization
  // shares the channel.
  | { outcome: "external_shared" }
  // Tools or files asked for in a channel not shared, in one Slack did not
  // say who shares, or while the workspace has them off.
  | { outcome: "not_shared" }
  | { outcome: "sharing_unknown" }
  | { outcome: "workspace_off" }
  | { outcome: "actor_inactive" }
  | { outcome: "outranked" };

/** As `set` takes them; what is absent keeps the channel's. */
export type ChangeSurfaceBindingInput = {
  principal: Principal;
  workspaceId: string;
  agentId: string;
  channelId: string;
  channelKind: SurfaceChannelKind;
  mode?: BindingMode;
  listen?: BindingListen;
  reportMode?: ReportModeChoice | null;
  agentAccount?: boolean;
  sharedTools?: boolean;
  sharedFiles?: boolean;
  home?: boolean;
  reason?: string;
  /** When the stop the caller ends began: another one held is a `conflict`. */
  emergencyStoppedAt?: Date;
};

export type EndEmergencyStopResult =
  | { outcome: "ended"; bindingId: string; receiptId: string }
  | { outcome: "not_stopped"; bindingId: string }
  | { outcome: "not_found" }
  | { outcome: "actor_inactive" };

export type RemoveGoneBindingResult =
  | { outcome: "removed"; bindingId: string; receiptId: string }
  // Off the list already.
  | { outcome: "replayed"; bindingId: string }
  | { outcome: "not_found" }
  // Not `gone`, or no longer. The channel, null for the DM row.
  | { outcome: "conflict"; channelId: string | null }
  | { outcome: "actor_inactive" }
  | { outcome: "outranked" };

export type ResolveSurfaceBindingInput = {
  principal: Principal;
  workspaceId: string;
  agentId: string;
  bindingId: string;
  revision: number;
};

export type ResolveSurfaceBindingResult =
  | { outcome: "resolved"; binding: SurfaceBindingRecord; receiptId: string }
  | { outcome: "replayed"; binding: SurfaceBindingRecord }
  | { outcome: "not_found" }
  | { outcome: "conflict" }
  | { outcome: "actor_inactive" }
  | { outcome: "outranked" };

export interface SurfaceBindingStore {
  /**
   * Replaces the live binding of one channel of the agent's install, or its
   * DM binding when `channelId` is null, and moves the agent's home here
   * when `home` is set. Re-reads the caller's right in the same transaction
   * and writes a `set_surface_binding` receipt. A private channel not yet
   * bound, or bound as a public one, waits for approval
   * (`request_surface_binding` receipt); one already approved stays so.
   * A DM binding's mode is the agent's one-to-one setting: saving it sets
   * that, with its own receipt and what turning it off ends.
   */
  set(input: {
    principal: Principal;
    workspaceId: string;
    agentId: string;
    channelId: string | null;
    channelKind: SurfaceChannelKind;
    /**
     * The revision of the live binding this was decided on, null for none. A
     * save that would change another one is a `conflict`; absent, none is.
     */
    expectedRevision?: number | null;
    mode: BindingMode;
    /**
     * Absent keeps the channel's; a new channel then listens as
     * `newListen` says, or to all.
     */
    listen?: BindingListen;
    newListen?: BindingListen;
    /** Absent keeps the channel's; a new channel then has the starting cap. */
    m1JudgmentsPerHour?: number;
    /** Absent keeps the channel's; null, or a new channel, picks none. */
    reportMode?: ReportModeChoice | null;
    /**
     * Absent keeps the channel's; a new channel follows the agent's "every
     * public channel". True is refused on a channel seen shared with another
     * organization.
     */
    agentAccount?: boolean;
    home: boolean;
    ceiling: SurfaceCeiling;
    /**
     * Why an emergency-stopped channel is turned on: required then, kept in
     * the receipt with the stop it ends. Ignored on any other save.
     */
    reason?: string;
  }): Promise<SetSurfaceBindingResult>;
  /**
   * `set` for a channel already bound, writing only what is named: the rest
   * is kept as the locked row has it. A channel with no live binding is
   * `not_found`.
   */
  change(
    input: ChangeSurfaceBindingInput,
  ): Promise<SetSurfaceBindingResult | { outcome: "not_found" }>;
  /**
   * Ends the stop on this one live binding and nothing else: it goes back
   * on only when the stop found it on, its settings and the channel's
   * bindings in other installs (whose stop still holds the channel) stay,
   * and no binding is made. What the stop held back stays unsent, sessions
   * it paused stay paused, and the `set_surface_binding` receipt keeps the
   * reason, the stop it ended and `ended_by`. Who may is decided before;
   * only the caller's live membership is re-read here. A binding
   * no stop holds is left as it is (`not_stopped`); a revoked one is
   * `not_found`.
   */
  endEmergencyStop(input: {
    principal: Principal;
    workspaceId: string;
    agentId: string;
    bindingId: string;
    reason: string;
  }): Promise<EndEmergencyStopResult>;
  /** The binding, live or revoked with a stop it still marks; never cached. */
  findBinding(
    workspaceId: string,
    bindingId: string,
  ): Promise<SurfaceBindingRecord | null>;
  /**
   * Stops the agent in one of its channels at once, in one transaction that
   * re-reads the caller's right: the binding goes off and records who stopped
   * it and why; its open task sessions are stopped as far as each one's state
   * allows, and those that can pause go to `pausing` or `paused`
   * (`emergency_stopped`); every running conversation turn there ends; every
   * post to the channel not yet sent is cancelled; the channel's one line
   * (`text`) is queued; an `emergency_stop_surface_binding` receipt keeps the
   * reason and the counts.
   */
  emergencyStop(input: {
    principal: Principal;
    workspaceId: string;
    agentId: string;
    bindingId: string;
    reason: string;
  }): Promise<EmergencyStopResult>;
  /**
   * Revokes the binding of a channel Slack deleted (`gone`) or, when the
   * caller has Slack's word that it is `archived`, one in any other status.
   * That takes it off the agent's list, with a `set_surface_binding` receipt. What was said
   * there and its sessions stay; a join of the bot binds the channel anew.
   */
  removeGone(input: {
    principal: Principal;
    workspaceId: string;
    agentId: string;
    bindingId: string;
    archived?: boolean;
  }): Promise<RemoveGoneBindingResult>;
  /**
   * The agent's live bindings, home first, then oldest first. A code channel
   * archived with its work is left out until it is opened again, unless it is
   * home or stopped.
   */
  list(
    workspaceId: string,
    agentId: string,
    limit: number,
  ): Promise<SurfaceBindingRecord[]>;
  /**
   * The live binding of a channel of an install, or of its DMs when
   * `channelId` is null. Read for every event; never cached.
   */
  resolveSlackChannel(
    installationId: string,
    channelId: string | null,
  ): Promise<SurfaceBindingRecord | null>;
  /**
   * The install's DM binding, made on its first DM when it has none
   * (`mention`, the default ceiling, no receipt: no person set it), its
   * mode read from the agent's one-to-one setting. Two
   * first DMs at once make one row. Null when the install has no live agent
   * identity or its DM row is not ready.
   */
  ensureDmBinding(installationId: string): Promise<SurfaceBindingRecord | null>;
  /**
   * The live binding of a channel the install's bot was invited to, made
   * when it has none (in use with the agent's default mode, the default
   * ceiling, `joined`; a private channel starts `pending_approval`, with a
   * `request_surface_binding` receipt for the installation, since no person
   * set it). A binding already there is returned as it is whatever its
   * status, so a channel someone switched off stays off. Null when the
   * install has no live agent identity.
   */
  ensureInvitedChannel(
    installationId: string,
    channelId: string,
    channelKind: "public_channel" | "private_channel",
  ): Promise<SurfaceBindingRecord | null>;
  /**
   * The live binding of a channel whatever its status, for the membership
   * record and the receive-time privacy guard; input is only ever resolved
   * through `resolveSlackChannel`.
   */
  findLiveSlackChannel(
    installationId: string,
    channelId: string,
  ): Promise<SurfaceBindingRecord | null>;
  /**
   * Whether the channel's last binding was a private one rejected before it
   * was ever approved; for a channel with no live binding.
   */
  wasRejected(installationId: string, channelId: string): Promise<boolean>;
  /**
   * The binding of a private channel that waits for approval, or null.
   * `revision` changes every time it waits again, so a notice can be sent
   * once per wait.
   */
  findPendingApproval(
    installationId: string,
    channelId: string,
  ): Promise<{ id: string; revision: number } | null>;
  /**
   * A ready binding set for a public channel whose channel Slack now says
   * is private: kind `private_channel`, `pending_approval`, no longer home,
   * a `request_surface_binding` receipt for the installation. Null when
   * the binding is no longer ready.
   */
  requireApproval(bindingId: string): Promise<SurfaceBindingRecord | null>;
  /**
   * Notes that Slack reported a join of the bot to a channel at `at`
   * (microseconds since the epoch). False when a later join or leave of that
   * channel was already noted, so the join is old news and must change
   * nothing. An equal time passes, since a retried event runs its effect
   * again. A null `at` (no time in the event) cannot be ordered and passes
   * without being noted.
   * Also, before any Slack call: a join newer than anything noted (or with no
   * time) of an approved private channel recorded as `joined` means a leave was
   * missed (Slack sends no join to a member), so the binding waits for approval
   * again at once, as after a leave; mentions are not served until the late
   * leave arrives.
   */
  observeLifecycle(
    installationId: string,
    channelId: string,
    at: number | null,
  ): Promise<boolean>;
  /**
   * The join's last write: the binding's membership becomes `joined`, in one
   * transaction with the order check of `observeLifecycle`, so a leave noted
   * after the join was first seen is not overwritten. False, and nothing
   * written, when the join has been overtaken. A `left` or `gone` binding
   * goes to `pending_approval` (a public `gone` one to `ready`) here (reason `rejoined_channel`) only for a join
   * stamped strictly after the last noted leave; a tie, or a join with no
   * time, cannot be ordered against that leave, so the binding stays `left`
   * and the call is false. `kind` is what Slack says the channel is now: a
   * public `gone` binding whose channel turned private waits for approval as
   * a private channel (reason `channel_now_private`) instead.
   */
  recordJoin(
    installationId: string,
    channelId: string,
    bindingId: string,
    at: number | null,
    kind?: "public_channel" | "private_channel",
  ): Promise<boolean>;
  /**
   * The bot left a channel, or was removed from it, at `at`. When this is
   * the newest event noted for the channel, a private channel's `ready` or
   * `pending_approval` binding becomes `left`: inactive (no input, nothing
   * sent), no longer home, its approval cleared, membership
   * `awaiting_invite`, a `set_surface_binding` receipt (reason
   * `bot_left_channel`) for the installation; its mode and ceiling stay. A
   * binding already `left` is not written again. A leave older than a noted
   * join means the bot is back in: the binding is not `left`, and a `ready`
   * one waits for approval (`request_surface_binding`) unless its approval
   * already knew of this leave (`at` not after the newest event noted when
   * it was given). A public channel's binding keeps its status and approval;
   * its membership becomes `awaiting_invite` when the leave is the newest
   * event noted. False when the leave is older than a noted event.
   */
  botLeft(
    installationId: string,
    channelId: string,
    at: number | null,
  ): Promise<boolean>;
  /**
   * What the channel is now, as `kindNow` asks Slack inside the transaction
   * after a lock on the channel, so of two conversions racing the later read
   * is the one written (a conversion event, or the operator command). Null
   * when `kindNow` cannot tell: nothing changes. In one transaction: a live
   * binding still of the other kind follows, a public one turned private waiting for
   * approval (reason `channel_now_private`), a private one turned public
   * ready (a `left` one stays, its kind checked by the table); the channel's
   * revoked bindings, of any agent, take the kind, as reads of the channel go
   * by them once none is live; then the channel's sessions follow
   * (`ChannelScopePlan`). Running it again with
   * the same kind changes nothing. A failed receipt write undoes it all.
   */
  channelKindChanged(
    place: ChannelSessionPlace,
    kindNow: (inside: ChannelKindInside) => Promise<ChannelKindNow | null>,
    change?: ChannelScopeChange,
  ): Promise<ChannelKindChanged | null>;
  /**
   * Slack deleted the channel (`channel_deleted`, `group_deleted`) at `at`.
   * Its `ready`, `pending_approval` or `left` binding becomes `gone`:
   * inactive, no longer home, its approval cleared, a `set_surface_binding`
   * receipt (reason `channel_deleted`); mode, ceiling and kind stay. The
   * deletion is noted as the channel's leave whatever its order, so a join
   * stamped before it changes nothing; a join noted after it (a retried
   * deletion arriving late) keeps the binding as that join left it. Every
   * deletion but that late one also deletes the channel's summary, with its
   * history, whatever the binding. False when no binding changed.
   */
  channelDeleted(
    installationId: string,
    channelId: string,
    at: number | null,
  ): Promise<boolean>;
  /**
   * Slack answered `channel_not_found` for a bound channel. A public
   * channel is visible to a bot outside it, so its binding becomes `gone`.
   * A private channel hides from a bot outside it, deleted or not: a `ready`
   * binding recorded as `joined` becomes `left`, as if its `group_left`
   * was lost, and any other one stays. Both are noted as a leave with no
   * time. Receipts say `channel_not_found`. `askedAt` is when the caller
   * asked Slack, in microseconds: a join noted after it means the bot came in
   * since, so the answer is out of date, nothing changes and the result is
   * `stale`; the caller records nothing from that answer either.
   */
  channelNotFound(
    installationId: string,
    channelId: string,
    askedAt?: number,
  ): Promise<"gone" | "left" | "unchanged" | "stale">;
  /**
   * Whether the newest join or leave noted for the channel is a leave (a
   * tie counts as the leave, as in `recordJoin`). The channel's event record,
   * not the binding's membership, which a later Slack answer or error writes
   * over. False for a channel with nothing noted.
   */
  botRemovedFrom(installationId: string, channelId: string): Promise<boolean>;
  /**
   * The time of the newest leave noted for the channel, null when none: read
   * before Slack is asked, it is the mark `setMembership` checks the answer
   * against.
   */
  lastLeaveNoted(
    installationId: string,
    channelId: string,
  ): Promise<number | null>;
  approve(
    input: ResolveSurfaceBindingInput,
  ): Promise<ResolveSurfaceBindingResult>;
  reject(
    input: ResolveSurfaceBindingInput,
  ): Promise<ResolveSurfaceBindingResult>;
  /**
   * Records whether Slack said another organization shares the channel, as of
   * `at`, on the agent's live binding of it: observed state, not a setting, so no revision
   * and no receipt. An answer older than the one recorded changes nothing. A
   * share at an equal time passes, so a retried channel_shared runs again; an
   * unshare at an equal time does not undo a share. Shared, the channel's
   * held posts are removed in the same transaction, and no post of it is held
   * until an answer says otherwise. Newly shared, or with an organization
   * `organizations` did not name before: connected tools and files are off
   * there again, the agent's routines that post there are paused, and the
   * threads of its sessions there are detached, with whoever asked for each
   * open one told. `organizations` is left out where Slack did not say who
   * shares it, which is taken as one more organization.
   * What the binding holds then: this answer, or a newer one it kept; null
   * with no live binding.
   */
  recordExternalShared(
    agentId: string,
    channelId: string,
    shared: boolean,
    at: Date,
    organizations?: readonly string[],
  ): Promise<SlackChannelSharing | null>;
  /**
   * Slack could not say, as of `at`, whether another organization shares the
   * channel: an "internal" recorded before then is no longer taken as known,
   * so the channel's place is unconfirmed until Slack answers again. A share
   * recorded stays, and so does an answer newer than `at`.
   */
  unconfirmExternalShared(
    agentId: string,
    channelId: string,
    at: Date,
  ): Promise<void>;
  /**
   * Records what Slack said about the bot's place in a live binding's
   * channel. Observed state, not a setting: no revision, no receipt.
   * With `expected`, only while the binding still holds it, so a slow
   * answer does not undo an invite recorded meanwhile. With `leaveNoted`
   * (`lastLeaveNoted` before Slack was asked), only while no newer leave was
   * noted: a leave can leave the membership as it was, and the value alone
   * would not show it. Hands back what the binding holds then, recorded here
   * or not.
   */
  setMembership(
    bindingId: string,
    membership: SurfaceMembership,
    expected?: SurfaceMembership | null,
    leaveNoted?: number | null,
  ): Promise<SurfaceMembership | null>;
}

export interface UnjoinedBindings {
  /**
   * Revokes a binding just made for a channel the bot then could not join,
   * with a `set_surface_binding` receipt. One the bot is in by now, or that
   * was saved again since `revision`, stays.
   */
  dropUnjoined(input: {
    principal: Principal;
    bindingId: string;
    revision: number;
  }): Promise<void>;
}

// The binding store as each of its users sees it. A user depends on the
// narrow port it needs; only the store's implementation and the wiring name
// the whole.

/**
 * A person's or an owner's settings for bindings: set, stop, turn on again,
 * take off, list and decide.
 */
export type SurfaceBindingAdmin = Pick<
  SurfaceBindingStore,
  | "set"
  | "change"
  | "emergencyStop"
  | "endEmergencyStop"
  | "removeGone"
  | "list"
  | "approve"
  | "reject"
>;

/** The lookups for one read, dropped with it: many go together. */
export interface SurfaceBindingReads {
  forOneRead(): Pick<SurfaceBindingStore, "findLiveSlackChannel">;
}

/**
 * The binding a place resolves to, as a message or an event finds it, and
 * the one an authorization decision reads by id.
 */
export type SurfaceBindingLookup = Pick<
  SurfaceBindingStore,
  | "findBinding"
  | "resolveSlackChannel"
  | "findLiveSlackChannel"
  | "findPendingApproval"
  | "wasRejected"
  | "ensureDmBinding"
>;

/** A channel's life as the app sees it: joined, left, renamed in kind, gone. */
export type SurfaceChannelLifecycle = Pick<
  SurfaceBindingStore,
  | "recordJoin"
  | "botLeft"
  | "channelDeleted"
  | "channelKindChanged"
  | "channelNotFound"
  | "botRemovedFrom"
  | "lastLeaveNoted"
  | "setMembership"
  | "observeLifecycle"
  | "ensureInvitedChannel"
  | "requireApproval"
>;

/** Whether a channel is shared outside its workspace. */
export type SurfaceExternalShares = Pick<
  SurfaceBindingStore,
  "recordExternalShared" | "unconfirmExternalShared"
>;
