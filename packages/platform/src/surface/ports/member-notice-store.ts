import type {
  ConversationDeleteReason,
  MemoryFolderKind,
  UserLocale,
} from "@werft-ai/contracts";
import type { Notice } from "@werft-ai/contracts/notices";
import type { NewAdminFacts } from "../../access-control/ports/identity-store.ts";
import type { MemberAccessNotice } from "../../access-control/ports/member-store.ts";

/**
 * What the workspace's own Slack app tells one person in a direct message.
 * `facts` is all the message says beyond its fixed words: names, never a
 * secret, a key's prefix, or a reason somebody typed. The ids beside the names
 * are absent from what an earlier release wrote; `noticeOf` turns the kinds and
 * facts here, which that release reads too, into the notice that is shown.
 */
export type MemberNotice =
  /** An owner revoked the person's own API key, which may have no name. */
  | { kind: "api_key_revoked"; facts: { key_name: string | null } }
  /**
   * Null `from_name`: the server's operator named them, not a person;
   * `from_id` is who was it before, then too.
   */
  | {
      kind: "primary_owner_received";
      facts: { from_name: string | null; from_id?: string | null };
    }
  /** `by`: the person themselves, or the server's operator. */
  | {
      kind: "primary_owner_given";
      facts: { to_name: string; to_id?: string; by: "self" | "operator" };
    }
  /**
   * A way to sign in was connected to the person's account, or removed from
   * it. `method`: the sign-in service's name, null for the password.
   */
  | { kind: "login_method_linked"; facts: { method: string | null } }
  | { kind: "login_method_unlinked"; facts: { method: string | null } }
  /** The server's operator gave the account a password; `changed`: another. */
  | { kind: "password_by_operator"; facts: { changed: boolean } }
  /** To every owner but the one who changed the role, or joined by an invite. */
  | { kind: "admin_added"; facts: NewAdminFacts }
  /** To the other owners: what Slack did to a member's access. */
  | {
      kind: "member_access_ended";
      facts: MemberAccessNotice & { member_name: string; member_id?: string };
    }
  /**
   * To the other owners: what a sign-in provider's word did to members' access.
   * One gathers what it said within a few minutes.
   */
  | {
      kind: "company_accounts_off";
      facts: {
        provider_id: string;
        provider_name: string;
        /** The members' names. */
        disabled: string[];
        /** Only their sign-ins ended: the workspace cannot do without them. */
        blocked: string[];
        /** The one of `blocked` who is so only as the primary owner. */
        blocked_primary_owner?: string;
        /** Accounts with the addresses of several members: nobody was changed. */
        unmatched: string[];
        /** Addresses that stay with another account here: nobody was joined. */
        held: string[];
        /** The same of accounts that are off: nobody was changed. */
        held_off: string[];
        /**
         * Members whose account was given another id and is theirs no more, by
         * their address here: those who are in, and those who are not.
         */
        unlinked: string[];
        unlinked_off: string[];
        /** The primary owner's address, for `held` and the two above. */
        primary_owner: string[];
        /**
         * Members, by their address here, who stay as they are: their account
         * is on again with another address than it went off with.
         */
        renamed: string[];
        /** The same, where the provider sent no id for it then or now. */
        unnumbered: string[];
        /** Addresses whose own account signs in by another id than before. */
        sign_in_changed: string[];
        /**
         * Those of the addresses above whose member has no way to sign in and
         * connect the account, and may have none to sign in at all.
         */
        stuck: string[];
        /** The pending invites that ended with those disabled. */
        invites: number;
        /** The agents left with no active manager. */
        agents: string[];
        /** The ids of `disabled`, `blocked` and `agents`, each in its order. */
        disabled_ids?: string[];
        blocked_ids?: string[];
        blocked_primary_owner_id?: string;
        agent_ids?: string[];
        /** The member whose each address above is, by the address. */
        address_ids?: Record<string, string>;
      };
    }
  /** To the owners: a provider's accounts have not been read since `since`. */
  | {
      kind: "company_accounts_unread";
      facts: { provider_id: string; provider_name: string; since: string };
    }
  /**
   * Another person took the app out: its last notice, to the primary owner.
   * Null `by_name`: Slack no longer took its token, which the console alone can
   * still say.
   */
  | {
      kind: "app_disconnected";
      facts: { by_name: string | null; by_id?: string | null };
    }
  /** To who spoke in a conversation somebody else hid. */
  | { kind: "conversation_hidden_yours"; facts: NoticedConversation }
  /**
   * To the primary owner: another owner booked a conversation's deletion.
   * `reason_written`: they wrote one, which stays in the audit log. An earlier
   * release that sends it reads `reason` and `requester_name` all the same.
   */
  | {
      kind: "conversation_deletion_scheduled";
      facts: NoticedConversation & {
        hidden_id: string;
        booker_name: string;
        booker_id?: string;
        requester_name: null;
        reason: ConversationDeleteReason;
        reason_written: boolean;
        delete_after: string;
      };
    }
  /** To who spoke in one whose deletion somebody else booked. */
  | {
      kind: "conversation_deletion_scheduled_yours";
      facts: NoticedConversation & { delete_after: string };
    }
  /**
   * To who was told of a deletion, and the owner who booked it: it was called
   * off. `hidden_id` for those who have it in their list; `returned` where it
   * is hidden no more. `told_as`: why they are told. Who spoke in it is not
   * told who called it off.
   */
  | {
      kind: "conversation_deletion_cancelled";
      facts: {
        hidden_id: string | null;
        short_id: string;
        returned?: true;
        told_as?: "booker" | "primary_owner" | "speaker";
        by_id?: string;
        agent_id?: string;
        agent_name?: string | null;
      };
    }
  /** To the primary owner: booked deletions were let go, all told at once. */
  | { kind: "conversation_deletions_released"; facts: { count: number } }
  /**
   * To who may approve agents' apps in Slack: a new version asks for more
   * permissions. `count`: theirs to approve, counted as it is sent.
   */
  | { kind: "slack_apps_to_approve"; facts: { count: number } }
  /**
   * Sessions installed a package before it was known to be malicious: `found`
   * to each owner, `taken` to who started one of them and is no owner. An
   * owner is not told whose sessions they are.
   */
  | {
      kind: "malicious_package_found" | "malicious_package_taken";
      facts: { name: string; version: string };
    }
  /**
   * To who may change them: memory files with lines that look like a secret,
   * never the lines themselves. Counted and judged anew as it is sent.
   */
  | {
      kind: "memory_secrets_found";
      facts: {
        files: MemorySecretFile[];
        /** How many files there are beside those. */
        more: number;
      };
    }
  /** An owner's own trial, from the settings screen. */
  | { kind: "test"; facts: Record<string, never> };

export type MemorySecretFile = {
  agent_id: string;
  agent_name: string;
  document_id: string;
  /** Null where the name or the description may be what was found. */
  name: string | null;
  folder: {
    /** Null for a file in no folder. */
    kind: MemoryFolderKind | null;
    /** The team's or the channel's. */
    name: string | null;
  };
  lines: number[];
};

/** A conversation by nothing that was said in it, its title included. */
export type NoticedConversation = {
  agent_id: string;
  /** Null for a person who may not see the agent as it is sent. */
  agent_name: string | null;
  place: "dm" | "thread" | "web";
  /** What they wrote may stand in Slack; absent on one an earlier release made. */
  in_slack?: boolean;
  /** The start of a session's id, as the console shows it. */
  short_id: string;
};

/**
 * What the person has to be as a message goes out: `self`, whom it is about;
 * `approver`, who may still approve one of the apps it counts. Each is an
 * active member who may sign in besides.
 */
export type MemberNoticeTo = "self" | "owner" | "primary_owner" | "approver";

/**
 * To whom each kind goes, looked at anew at every try and before a sent one is
 * edited. None tells a person that their own sign-in is blocked.
 */
export const MEMBER_NOTICE_TO = {
  api_key_revoked: "self",
  primary_owner_received: "self",
  primary_owner_given: "self",
  login_method_linked: "self",
  login_method_unlinked: "self",
  password_by_operator: "self",
  admin_added: "owner",
  member_access_ended: "owner",
  company_accounts_off: "owner",
  company_accounts_unread: "owner",
  app_disconnected: "primary_owner",
  conversation_hidden_yours: "self",
  conversation_deletion_scheduled: "primary_owner",
  conversation_deletion_scheduled_yours: "self",
  conversation_deletion_cancelled: "self",
  conversation_deletions_released: "primary_owner",
  slack_apps_to_approve: "approver",
  malicious_package_found: "owner",
  malicious_package_taken: "self",
  // Which of the files they may change is asked of each file besides.
  memory_secrets_found: "self",
  test: "owner",
} as const satisfies Record<MemberNotice["kind"], MemberNoticeTo>;
/**
 * The kinds this build has words for. One a newer build queued waits, as it
 * is, for a build that has them.
 */
export const MEMBER_NOTICE_KINDS: readonly string[] =
  Object.keys(MEMBER_NOTICE_TO);

/**
 * One notice to one person. `sourceKey` names what happened: with the kind
 * and the person it is sent at most once, so it must come from the event
 * itself (`receipt:<id>`), never from the moment of asking; only a trial is
 * its own event.
 */
export type MemberNoticeInput = Exclude<
  MemberNotice,
  // Found by `collectMemorySecrets`, which keeps no name of theirs.
  { kind: "memory_secrets_found" }
> & {
  workspaceId: string;
  userId: string;
  sourceKey: string;
  /** Not sent before this long; left out, on the next pass. */
  delayMs?: number;
};

/**
 * - `queued`: goes out on the `slack` role's next pass.
 * - `skipped`: the person cannot be reached now, and is not told later.
 * - `duplicate`: this event already has its notice to this person.
 * - `not_connected`: the workspace's app is not installed; nothing is kept.
 */
export type MemberNoticeQueued =
  | "queued"
  | "skipped"
  | "duplicate"
  | "not_connected";

/** How far back an event is still told, should the `slack` role have been down. */
export const MEMBER_NOTICE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Why a notice was not sent, or not known to be. */
export type MemberNoticeSkip =
  /** Out of the workspace, disabled, or kept from signing in. */
  | "not_a_member"
  /** An owner's, to a person who is no owner any more. */
  | "not_an_admin"
  /** The primary owner's, to a person who is that no more. */
  | "not_primary_owner"
  | "not_linked"
  | "account_changed"
  /** No app is left that this person may approve. */
  | "nothing_to_approve"
  /** What it is about was settled before it was sent. */
  | "already_settled";

/** A notice taken for sending, its person checked in the same transaction. */
export type MemberNoticeClaim = MemberNotice & {
  id: string;
  workspaceId: string;
  workspaceName: string;
  /** The app's row id, which its bot token is kept under. */
  slackAppId: string;
  slackUserId: string;
  locale: UserLocale;
  /** What it says, with what its people and agents are called now. */
  notice: Notice;
  /** The Slack account of each person it names, by their id here. */
  accounts: Readonly<Record<string, string>>;
  /** Tries so far, this one included. */
  attempts: number;
};

export type MemberNoticeSettle =
  /** `channelId`: where Slack put it, which an edit of it must name. */
  | { status: "sent"; slackTs: string; channelId?: string }
  | { status: "pending"; errorCode: string; retryInMs: number }
  /** `disconnected`: Slack no longer takes the app's token. */
  | { status: "failed"; errorCode: string; disconnected?: boolean }
  | { status: "uncertain"; errorCode: string };

/** A sent notice of a booked deletion, which was called off or done since. */
export type MemberNoticeOver = Omit<
  MemberNoticeClaim,
  "kind" | "facts" | "slackUserId"
> & {
  channelId: string;
  slackTs: string;
};

export type MemberNoticeStore = {
  /** Queues what the receipts since each app's install still owe; answers how many. */
  collect(limit: number): Promise<number>;
  /**
   * Queues, once for the permissions this build is the first to ask Slack
   * for, a notice to each person who may approve an app that lacks one. Who
   * cannot be reached then is not told later.
   */
  collectScopeAsks(): Promise<void>;
  /**
   * Queues, one for each person, a notice of the lines of memory files that
   * look like a secret and nobody was told of, and lists it in the console for
   * those Slack does not reach. Files nobody can be sent a notice of are looked
   * at again a day later.
   */
  collectMemorySecrets(): Promise<void>;
  /**
   * Takes the next notice that is due, or null. Those whose person no longer
   * passes the checks are closed on the way, as are those an install that
   * ended left behind, and one a pass died on mid-send is left `uncertain`.
   */
  claim(): Promise<MemberNoticeClaim | null>;
  settle(
    claim: Pick<MemberNoticeClaim, "id" | "attempts">,
    result: MemberNoticeSettle,
  ): Promise<void>;
  /**
   * Takes the next message about a deletion that is called off or done by now,
   * or null. One whose person it would not go to now is passed over for good and
   * stays as it was. One whose pass dies is taken again: an edit may be
   * repeated.
   */
  claimOver(): Promise<MemberNoticeOver | null>;
  /** `retryInMs` null: the message says what became of it, or takes no edit. */
  settleOver(
    over: Pick<MemberNoticeOver, "id" | "attempts">,
    retryInMs: number | null,
  ): Promise<void>;
};
