import { ENDING_CAUSE_VALUES } from "../domain/unconfirmed-work.ts";
import type { Notice, NoticeFacts, NoticeKind } from "./index.ts";
import type { NoticedMemoryFile } from "./memory.ts";

// Every notice in every state it has, with made-up facts: what the tests of
// each place draw. A notice without one does not compile.

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const SEOYUN = { user: id(1), name: "정서윤" };
const DOHYUN = { user: id(2), name: "김도현" };
const HARIN = { user: id(3), name: "박하린" };
const JIWOO = { user: id(4), name: "한지우", off: true };
const AGENT = { agent: id(21), name: "배포 지기" };
const UNSEEN_AGENT = { agent: id(22), name: null };
const SETTLER = { agent: id(23), name: "정산 도우미" };
const TALK = { id: "43f1a80e", agent: AGENT };
const AT = "2026-12-23T05:02:00.000Z";
const SESSION = {
  session: "43f1a80e-0000-4000-8000-000000000000",
  title: "결제 오류 원인 찾기",
  opens: true,
};
const UNSEEN_SESSION = { ...SESSION, title: null, opens: false };

const NO_ACCOUNTS = {
  from: "Okta",
  disabled: [],
  blocked: [],
  unmatched: [],
  held: [],
  held_off: [],
  unlinked: [],
  unlinked_off: [],
  primary_owner: [],
  renamed: [],
  unnumbered: [],
  sign_in_changed: [],
  stuck: [],
  invites: 0,
  agents: [],
} satisfies NoticeFacts<"company_accounts_off">;
const FILE = {
  agent: AGENT,
  document: id(51),
  name: "deploy.md",
  folder: { kind: "team", name: "플랫폼 팀" },
  lines: [3],
} satisfies NoticedMemoryFile;
const MAIL = { holder: JIWOO.user, mail: "jiwoo@example.com" };

const booked = {
  talk: TALK,
  hidden: id(31),
  by: HARIN,
  reason: "requested",
  at: AT,
} as const;
const asked = { talk: TALK, in_slack: true, at: AT };
const ending = {
  as: "requester",
  agent: AGENT,
  session: SESSION,
  work: ["push", "tool"],
  urls: ["https://github.com/example/shop/tree/fix"],
  at: AT,
} as const;

export const NOTICE_SAMPLES: {
  readonly [K in NoticeKind]: Readonly<Record<string, NoticeFacts<K>>>;
} = {
  conversation_deletion: {
    booked: { ...booked, state: "booked" },
    booked_written: { ...booked, state: "booked", reason: "written" },
    cancelled: {
      ...booked,
      state: "cancelled",
      over: SEOYUN,
      returned: false,
    },
    cancelled_returned: {
      ...booked,
      state: "cancelled",
      over: null,
      returned: true,
    },
    deleted: { ...booked, state: "deleted" },
  },
  your_conversation_deletion: {
    booked: { ...asked, state: "booked" },
    booked_web: { ...asked, state: "booked", in_slack: false },
    cancelled: { ...asked, state: "cancelled", returned: false },
    cancelled_returned: { ...asked, state: "cancelled", returned: true },
    deleted: { ...asked, state: "deleted" },
  },
  your_conversation_hidden: {
    slack: { talk: TALK, in_slack: true },
    web: { talk: { id: "43f1a80e", agent: UNSEEN_AGENT }, in_slack: false },
  },
  your_deletion_cancelled: {
    hidden: { talk: TALK, hidden: id(31), by: SEOYUN },
    returned: { talk: TALK, hidden: null, by: null },
  },
  deletions_released: { one: { count: 1 }, many: { count: 2 } },
  owner_added: {
    role_change: {
      person: DOHYUN,
      by: HARIN,
      via: "role_change",
      you: false,
    },
    invite: { person: DOHYUN, by: HARIN, via: "invite", you: false },
    own_invite: { person: DOHYUN, by: SEOYUN, via: "own_invite", you: false },
    operator: { person: DOHYUN, by: null, via: "role_change", you: false },
    you: { person: SEOYUN, by: HARIN, via: "role_change", you: true },
    you_by_operator: {
      person: SEOYUN,
      by: null,
      via: "role_change",
      you: true,
    },
  },
  primary_owner_received: {
    handed: { from: HARIN, by_operator: false, deletions: 0, still: false },
    handed_with_deletions: {
      from: HARIN,
      by_operator: false,
      deletions: 2,
      still: true,
    },
    operator: { from: HARIN, by_operator: true },
    first: { from: null, by_operator: true },
  },
  primary_owner_given: {
    self: { to: DOHYUN, by_operator: false, still: false },
    operator: { to: DOHYUN, by_operator: true, still: false },
    back: { to: DOHYUN, by_operator: false, still: true },
  },
  member_access_ended: {
    disabled: {
      person: JIWOO,
      how: "disabled",
      agents: [SETTLER],
      waiting: [SETTLER],
      invites: 2,
    },
    disabled_alone: { person: JIWOO, how: "disabled", agents: [], invites: 0 },
    blocked: { person: JIWOO, how: "blocked", waiting: true },
    blocked_primary_owner: {
      person: JIWOO,
      how: "blocked",
      primary_owner: true,
      waiting: true,
    },
    unblocked: { person: JIWOO, how: "blocked", waiting: false },
    still_in: { person: DOHYUN, how: "still_in" },
  },
  company_accounts_off: {
    disabled: {
      ...NO_ACCOUNTS,
      disabled: [JIWOO],
      agents: [SETTLER],
      invites: 1,
      waiting: { agents: [SETTLER], blocked: false },
    },
    several: {
      ...NO_ACCOUNTS,
      disabled: [JIWOO, DOHYUN],
      blocked: [HARIN],
      unmatched: [MAIL],
      held: [MAIL],
      stuck: [MAIL],
      waiting: { agents: [], blocked: true },
    },
    blocked: { ...NO_ACCOUNTS, blocked: [HARIN] },
    blocked_two: { ...NO_ACCOUNTS, blocked: [HARIN, DOHYUN] },
    blocked_primary_owner: {
      ...NO_ACCOUNTS,
      blocked: [HARIN],
      blocked_primary_owner: HARIN,
    },
    unmatched: { ...NO_ACCOUNTS, unmatched: [MAIL] },
    held_off: { ...NO_ACCOUNTS, held_off: [MAIL] },
    unlinked: { ...NO_ACCOUNTS, unlinked: [MAIL] },
    unlinked_off: { ...NO_ACCOUNTS, unlinked_off: [MAIL] },
    held: {
      ...NO_ACCOUNTS,
      held: [MAIL, { holder: DOHYUN.user, mail: "dohyun@example.com" }],
    },
    primary_owner: { ...NO_ACCOUNTS, primary_owner: [MAIL] },
    renamed: { ...NO_ACCOUNTS, renamed: [MAIL] },
    unnumbered: { ...NO_ACCOUNTS, unnumbered: [MAIL] },
    sign_in_changed: { ...NO_ACCOUNTS, sign_in_changed: [MAIL] },
  },
  company_accounts_unread: {
    unread: { from: "Google", provider: id(41), since: AT, waiting: true },
    read_again: { from: "Google", provider: id(41), since: AT, waiting: false },
  },
  login_method_changed: {
    linked: { method: "Google", change: "linked" },
    unlinked: { method: "Google", change: "unlinked" },
    password_linked: { method: null, change: "linked" },
    password_unlinked: { method: null, change: "unlinked" },
    operator_set: { method: null, change: "operator_set" },
    operator_changed: { method: null, change: "operator_changed" },
  },
  api_key_revoked: {
    named: { name: "배포 스크립트" },
    unnamed: { name: null },
  },
  slack_app_disconnected: { person: { by: HARIN }, slack: { by: null } },
  slack_apps_to_approve: { one: { count: 1 }, many: { count: 3 } },
  malicious_package: {
    workspace: { name: "sample-log-color", version: "2.1.4", mine: false },
    mine: { name: "sample-log-color", version: "2.1.4", mine: true },
  },
  memory_secrets_found: {
    one: { files: [FILE], more: 0 },
    several: {
      files: [
        FILE,
        {
          ...FILE,
          name: null,
          folder: { kind: "channel", name: "운영" },
          lines: [1, 2, 3, 4, 5, 6],
        },
        { ...FILE, folder: { kind: "person", name: null }, lines: [7, 9] },
        { ...FILE, folder: { kind: "everyone", name: null } },
        { ...FILE, folder: { kind: "shared_channel", name: null } },
        { ...FILE, agent: SETTLER, folder: { kind: null, name: null } },
      ],
      more: 2,
    },
    one_more: { files: [FILE], more: 1 },
  },
  test: { test: {} as Record<string, never> },
  approval_waiting: {
    waiting: {
      state: "waiting",
      agent: AGENT,
      session: SESSION,
      channel: "C0123456789",
      at: AT,
    },
    waiting_unseen: {
      state: "waiting",
      agent: UNSEEN_AGENT,
      session: UNSEEN_SESSION,
      channel: null,
      at: AT,
    },
    over: { state: "over", agent: AGENT },
  },
  session_ended: {
    ...Object.fromEntries(
      ENDING_CAUSE_VALUES.map((cause) => [cause, { ...ending, cause }]),
    ),
    unseen: {
      ...ending,
      cause: "closed",
      session: UNSEEN_SESSION,
      urls: [],
    },
    unseen_by_manager: {
      ...ending,
      as: "agent_admin",
      cause: "cut_off",
      session: UNSEEN_SESSION,
      urls: [],
    },
    unpushable: { ...ending, cause: "saves_failing", unpushable: true },
    came_out: {
      ...ending,
      cause: "closed",
      late: {
        came_out: [
          { work: "merge", result: "done" },
          { work: "comment", result: "not_done" },
          { work: "workflow_run", result: "done" },
        ],
        left: true,
      },
    },
    came_out_whole: {
      ...ending,
      cause: "cut_off",
      late: {
        came_out: [
          { work: "merge", result: "not_done" },
          { work: "comment", result: "done" },
          { work: "workflow_run", result: "not_done" },
        ],
        left: false,
      },
    },
  },
  work_finished: {
    finished: {
      agent: AGENT,
      url: "https://example.slack.com/archives/C0123456789/p1",
    },
    unseen_agent: {
      agent: UNSEEN_AGENT,
      url: "https://example.slack.com/archives/C0123456789/p1",
    },
  },
  agent_published: { published: { agent: AGENT, team: "플랫폼 팀" } },
  channel_outsiders: {
    guests: { agent: AGENT, state: "guests" },
    shared: { agent: AGENT, state: "shared" },
    left: { agent: AGENT, state: "left" },
  },
  docker_requested: { requested: { agent: AGENT, repository: "example/shop" } },
  isolation_lowered: { lowered: { agent: AGENT } },
  session_signals: {
    opens: {
      agent: AGENT,
      session: SESSION,
      connections: 12,
      tools: 3,
      masked: 2,
      since: AT,
    },
    unseen: {
      agent: AGENT,
      session: UNSEEN_SESSION,
      connections: 12,
      tools: 0,
      masked: 0,
      since: AT,
    },
  },
  address_requests_settled: {
    allowed: {
      agent: AGENT,
      addresses: ["api.example.com:443"],
      state: "allowed",
    },
    refused: {
      agent: AGENT,
      addresses: ["api.example.com:443"],
      state: "refused",
      reason: "내부 주소라서 열 수 없음",
    },
    cancelled: {
      agent: AGENT,
      addresses: ["api.example.com:443", "files.example.com:443"],
      state: "cancelled",
    },
  },
};

/** Every sample as a notice, by its kind and state. */
export const everyNotice = (): { state: string; notice: Notice }[] =>
  Object.entries(NOTICE_SAMPLES).flatMap(([kind, states]) =>
    Object.entries(states).map(([state, facts]) => ({
      state,
      notice: { kind, facts } as Notice,
    })),
  );
