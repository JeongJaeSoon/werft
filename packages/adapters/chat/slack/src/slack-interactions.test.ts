import { beforeEach, describe, expect, test } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import {
  type LookBackStopResult,
  type PendingQuestion,
  parseAgentId,
  parseUserId,
  parseWorkspaceId,
  type RoutineLocalTime,
  type RoutinePauseResult,
  type RoutineResumeResult,
  SLACK_ASK_MENU_CALLBACKS,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTE_VIEW_CALLBACK,
  SLACK_NOTICE_MESSAGES,
  SLACK_QUESTION_VIEW_CALLBACK,
  scopesForRole,
  slackOwnAccountText,
  type TaskProposalStartResult,
  type WaitTurnOffResult,
  type WaitTurnOnResult,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import {
  type AskedRequest,
  createAuthorizationPolicy,
  createTaskClose,
  type DecisionEntry,
  type IdentityReader,
  type LinkedSubject,
  type McpAccountAskForPress,
  type RoutineProposalStartResult,
  SecretKey,
  SessionServiceError,
  type SurfaceCardClaim,
  type SurfacePostedCardKey,
  type SurfaceProgressLink,
  type SurfacePromptCard,
  viewNoteSeals,
} from "@werft-ai/platform";
import type { AddressAsker } from "./slack-address-ask.ts";
import type { DockerBlocker } from "./slack-docker-block.ts";
import {
  createSlackInteractionService,
  type SlackInteractionDeps,
} from "./slack-interactions.ts";
import {
  SLACK_PROMPT_MESSAGES,
  slackOwnershipLostNotice,
  slackPromptMessage,
} from "./slack-prompts.ts";
import { slackRoutineRunBlocks } from "./slack-routine-notice.ts";
import { slackRoutineProposalMessage } from "./slack-routine-proposal.ts";
import type { startFreshPressNotice } from "./slack-stopped-work.ts";
import { slackTaskProposalMessage } from "./slack-task-proposal.ts";
import { SLACK_VIEW_UNREADABLE } from "./slack-view-note.ts";
import { openSlackEventsGate } from "./testing/slack-fakes.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const AGENT = "019a0000-0000-7000-8000-0000000000a2";
const INSTALLATION = "019a0000-0000-7000-8000-0000000000a3";
const SESSION = "019a0000-0000-7000-8000-0000000000a5";
const SLACK_APP = "019a0000-0000-7000-8000-0000000000a9";
const APP = "A0RESEARCH";
const TEAM = "T0OPS";
const CHANNEL = "C0OPS";
const CARD_TS = "1761300000.000200";
const THREAD_TS = "1761300000.000100";
const SECRET = "interaction-signing-fixture";
const LINKED = "U0LINKED";
const STRANGER = "U0STRANGER";
const USER = "019a0000-0000-7000-8000-000000000101";
const NOW = new Date("2026-11-03T00:00:00Z");
// SESSION's thread link, and a second channel whose ceiling leaves
// session.control out, with a task of its own.
const LINK = "019a0000-0000-7000-8000-0000000000b1";
const LOCKED_CHANNEL = "C0LOCKED";
const LOCKED_THREAD = "1761300000.000300";
const LOCKED_SESSION = "019a0000-0000-7000-8000-0000000000a6";
const LOCKED_LINK = "019a0000-0000-7000-8000-0000000000b2";
// A channel whose ceiling lets a person read and nothing more.
const NARROW_CHANNEL = "C0NARROW";
const NARROW_THREAD = "1761300000.000400";

const question: PendingQuestion = {
  question_id: "q-1",
  prompt: "Which database?",
  options: [
    { option_id: "pg", label: "Postgres" },
    { option_id: "sqlite", label: "SQLite" },
  ],
  multi_select: false,
  allow_free_text: true,
};

type Call = { method: string; args: unknown[] };

const viewSeals = viewNoteSeals(
  SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY"),
);

let calls: Call[];
let role: WorkspaceRole;
let answerError: Error | null;
let continueError: Error | null;
let sessionNow: Parameters<typeof startFreshPressNotice>[0];
let viewsOnly: boolean;
// What closing a task answers a press of its progress message's buttons.
let taskClose: "closed" | "not_permitted" | "already_closed" | "refused" =
  "closed";
// Set: the press reaches the platform's own close, judged by the policy.
let realTaskClose: boolean;
// What starting a proposal answers its [Start]; an Error is thrown.
let proposalStart: TaskProposalStartResult | Error;
// What starting a routine draft answers its [Start]; an Error is thrown.
let routineProposalStart: RoutineProposalStartResult | Error;
// What pausing a routine answers its run's [Pause]; an Error is thrown.
let routinePause: RoutinePauseResult | Error;
let dockerBlock: Awaited<ReturnType<DockerBlocker["block"]>> | Error;
let routineResume: RoutineResumeResult | Error;
let lookBackStop: LookBackStopResult | Error;
let waitTurnOff: WaitTurnOffResult | Error;
let waitTurnOn: WaitTurnOnResult | Error;
let presserLocale: "ko" | "ja" | "en";
let progressLinks: Record<string, SurfaceProgressLink>;
// The cards the outbox posted: a row with no `card` stands for any request.
let postedCards: {
  sessionId: string;
  channelId: string;
  slackTs: string;
  card?: SurfacePostedCardKey;
  link: SurfaceProgressLink | "earlier";
}[];
let recorded: DecisionEntry[];
let outcome: Awaited<ReturnType<SlackInteractionDeps["pending"]["outcome"]>>;
let listed: unknown[];
let deferred: Promise<void>[];
let results: string[];
let userDelayMs: number;
let deactivated: boolean;
let viewUpdateError: Error | null;
let channelLeft: boolean;
// null: derived from the request id; undefined: no card row found.
let posted: SurfacePromptCard["display"] | null | undefined;
let postedScope: SurfacePromptCard["conversationScope"];
let postedShared: boolean | undefined;
// What the card last looked up asks: the one a press then has redrawn.
let pressedCard: SurfacePostedCardKey | null;
// The request the Home tab's card reader finds in the thread.
let homeAsks: AskedRequest | null;

beforeEach(() => {
  calls = [];
  role = "owner";
  answerError = null;
  continueError = null;
  sessionNow = { admission_state: "active" };
  viewsOnly = false;
  viewUpdateError = null;
  channelLeft = false;
  outcome = { state: "open", kind: "permission" };
  listed = [];
  deferred = [];
  results = [];
  userDelayMs = 0;
  deactivated = false;
  posted = null;
  postedScope = undefined;
  postedShared = false;
  homeAsks = null;
  realTaskClose = false;
  proposalStart = "started";
  routineProposalStart = "started";
  routinePause = "paused";
  pressedCard = null;
  dockerBlock = { result: "blocked" };
  routineResume = "resumed";
  lookBackStop = "stopped";
  waitTurnOff = "turned_off";
  waitTurnOn = "turned_on";
  presserLocale = "en";
  recorded = [];
  postedCards = [
    {
      sessionId: SESSION,
      channelId: CHANNEL,
      slackTs: CARD_TS,
      link: {
        id: LINK,
        agentId: AGENT,
        channelId: CHANNEL,
        threadId: THREAD_TS,
      },
    },
    {
      sessionId: LOCKED_SESSION,
      channelId: LOCKED_CHANNEL,
      slackTs: CARD_TS,
      link: {
        id: LOCKED_LINK,
        agentId: AGENT,
        channelId: LOCKED_CHANNEL,
        threadId: LOCKED_THREAD,
      },
    },
  ];
  progressLinks = {
    [SESSION]: {
      id: LINK,
      agentId: AGENT,
      channelId: CHANNEL,
      threadId: THREAD_TS,
    },
    [LOCKED_SESSION]: {
      id: LOCKED_LINK,
      agentId: AGENT,
      channelId: LOCKED_CHANNEL,
      threadId: LOCKED_THREAD,
    },
  };
});

const OTHER_USER = "019a0000-0000-7000-8000-000000000102";

const toolDisplay = () =>
  displayFor("toolu_1") as Extract<
    SurfacePromptCard["display"],
    { kind: "permission" }
  >;

/**
 * The request as the database holds it once the press landed: what the
 * presser decided, by them.
 */
function displayFor(requestId: string): SurfacePromptCard["display"] {
  const base = {
    decidedByUserId: USER,
    closedReason: null,
    createdAt: NOW.toISOString(),
    expiresAt: NOW.toISOString(),
  };
  if (requestId.startsWith("q")) {
    return {
      ...base,
      kind: "question",
      questions: [question],
      answers: [{ question_id: "q-1", selected_option_ids: [], typed: true }],
      state: "answered",
      decision: null,
    };
  }
  return {
    ...base,
    kind: "permission",
    tool: "Bash",
    input: { command: "ls" },
    context: {},
    state: "answered",
    decision: "allow",
  };
}

/** The card's request as the store reads it, for a press and for a redraw. */
function cardAsStored(requestId: string): SurfacePromptCard | null {
  if (posted === undefined) return null;
  const display = posted ?? displayFor(requestId);
  return {
    // The card's language, not the presser's ("en"): it was posted so.
    locale: "ja",
    linkUrl: "https://console.example/sessions/x",
    decidedVia: display.decidedByUserId === null ? null : "slack",
    deciderSlackUserId: display.decidedByUserId === USER ? LINKED : null,
    display,
    ...(postedShared === undefined ? {} : { sessionShared: postedShared }),
    ...(postedScope === undefined ? {} : { conversationScope: postedScope }),
  };
}

/** The pressed card's outbox row: a request's card, or a cut-off turn's notice. */
function claimed(): Omit<SurfaceCardClaim, "channelId" | "messageTs"> {
  const [key, row] =
    pressedCard?.kind === "turn"
      ? [
          `failure:${LINK}:${pressedCard.turnId}`,
          {
            kind: "failure_notice" as const,
            body: {
              ...slackOwnershipLostNotice({
                locale: "en",
                sessionId: SESSION,
                turnId: pressedCard.turnId,
                reason: "worker_gone",
                linkUrl: `https://console.example/sessions/${SESSION}`,
              }),
              locale: "en" as const,
            },
          },
        ]
      : [
          `prompt:${LINK}:${pressedCard?.requestId}`,
          {
            kind: "input_notice" as const,
            body: { text: "asked", blocks: asked, locale: "ja" as const },
          },
        ];
  return {
    id: crypto.randomUUID(),
    claimToken: crypto.randomUUID(),
    workspaceId: WORKSPACE,
    appId: SLACK_APP,
    sessionId: SESSION,
    dedupeKey: key,
    ...row,
    surfaceUserId: null,
    rendered: "open",
    uncertainRev: 0,
    uncertain: false,
    inherited: false,
    attempts: 0,
    ...(postedScope === undefined ? {} : { conversationScope: postedScope }),
  };
}

const record =
  (method: string, result: unknown = undefined) =>
  async (...args: unknown[]) => {
    calls.push({ method, args });
    return result;
  };
const called = (method: string) => calls.filter((c) => c.method === method);

const identity: IdentityReader = {
  async reread(subject) {
    if (subject.actor_user_id !== USER) return { status: "unlinked" };
    return {
      status: "ok",
      principal: {
        kind: "user",
        id: USER,
        workspace_id: WORKSPACE,
        role,
        scopes: [...scopesForRole(role)],
      },
    };
  },
};

function deps(): SlackInteractionDeps {
  const authorization = createAuthorizationPolicy({
    identity,
    slackGuests: { enabled: async () => false },
    sessions: {
      visibleTo: async () => true,
      originOf: async () => ({ creatorUserId: USER, creatorApiKeyId: null }),
      cleanedUp: async () => null,
      hiddenByAdmin: async () => false,
      // Every request was asked by the person pressing, in a public channel.
      requestPlace: async () => ({
        workspaceId: WORKSPACE,
        agentId: AGENT,
        place: "public_channel",
        requesterUserId: USER,
        channels: [],
      }),
    },
    agents: {
      agentOf: async () => AGENT,
      agentOfRelease: async () => null,
      relationTo: async () => "team_member",
    },
    decisions: {
      record: async (entry) => {
        recorded.push(entry);
      },
    },
  });
  return {
    gate: openSlackEventsGate,
    signingSecrets: {
      known: () => true,
      async forAgent(agentId) {
        return agentId === AGENT
          ? {
              workspaceId: WORKSPACE,
              slackAppId: SLACK_APP,
              appId: APP,
              signingSecret: SECRET,
            }
          : null;
      },
    } as SlackInteractionDeps["signingSecrets"],
    authorization,
    agents: {
      async resolveSlackEvent(key) {
        return key.appId === APP && key.teamId === TEAM
          ? {
              status: "resolved",
              workspaceId: WORKSPACE,
              agentId: AGENT,
              identity: { id: "identity-1", revision: 1 },
              installationId: INSTALLATION,
              botUserId: "U0BOT",
              credentialRef: "slack_bot_token",
              allowedBotUserIds: [],
              werftBotUserIds: [],
            }
          : { status: "dropped", reason: "not_installed" };
      },
    },
    bindings: {
      async findPendingApproval() {
        return null;
      },
      async findLiveSlackChannel() {
        return channelLeft ? ({ status: "left" } as never) : null;
      },
      async resolveSlackChannel(installationId, channelId) {
        const locked = channelId === LOCKED_CHANNEL;
        const narrow = channelId === NARROW_CHANNEL;
        if (
          installationId !== INSTALLATION ||
          // A DM is looked up by null: its channel is the installation's own row.
          (channelId !== CHANNEL && channelId !== null && !locked && !narrow)
        ) {
          return null;
        }
        return {
          id: narrow
            ? "019a0000-0000-7000-8000-0000000000aa"
            : locked
              ? "019a0000-0000-7000-8000-0000000000a7"
              : "019a0000-0000-7000-8000-0000000000a4",
          workspaceId: WORKSPACE,
          agentId: AGENT,
          installationId: INSTALLATION,
          channelId: CHANNEL,
          channelKind: "public_channel",
          mode: "on",
          listen: "free",
          m1JudgmentsPerHour: 12,
          reportMode: null,
          ceiling: {
            actions: narrow
              ? ["session.read"]
              : locked
                ? ["session.read", "session.submit", "session.approve"]
                : [
                    "session.read",
                    "session.submit",
                    "session.control",
                    "session.approve",
                  ],
            disclosure: "full",
          },
          home: false,
          agentAccount: false,
          agentAccountGuestPausedAt: null,
          status: "ready",
          approvedAt: null,
          membership: null,
          muted: false,
          revision: 1,
          createdAt: new Date(0),
          revokedAt: null,
        };
      },
    },
    links: {
      async resolveLinkedSubject(ref): Promise<LinkedSubject> {
        if (ref.externalUserId !== LINKED) return { status: "unlinked" };
        return {
          status: "linked",
          linkedAccount: {
            id: "019a0000-0000-7000-8000-000000000201",
            revision: 1,
          },
          userId: USER,
          workspaceId: WORKSPACE,
          role,
        };
      },
    },
    pending: {
      async answer(...args) {
        calls.push({ method: "answer", args });
        if (answerError !== null) throw answerError;
        return undefined as never;
      },
      async listPendingRequests(...args) {
        calls.push({ method: "list", args });
        return { items: listed } as never;
      },
      async outcome() {
        return outcome;
      },
    },
    sessions: {
      continueTurn: (async (...args: unknown[]) => {
        calls.push({ method: "continue", args });
        if (continueError !== null) throw continueError;
        return undefined;
      }) as never,
      getSession: (async () => sessionNow) as never,
    },
    boundReplies: {
      viewsOnly: async (sessionId, userId) =>
        viewsOnly && sessionId === SESSION && userId === USER,
    },
    tasks: realTaskClose
      ? createTaskClose({
          authorization,
          closes: {
            close: async (input) => {
              calls.push({ method: "store_close", args: [input] });
              return "closing";
            },
          },
        })
      : {
          close: (async (...args: unknown[]) => {
            calls.push({ method: "task_close", args });
            return taskClose;
          }) as never,
        },
    proposals: {
      start: async (input) => {
        calls.push({ method: "proposal_start", args: [input] });
        if (proposalStart instanceof Error) throw proposalStart;
        return proposalStart;
      },
    },
    routineProposals: {
      start: async (input) => {
        calls.push({ method: "routine_proposal_start", args: [input] });
        if (routineProposalStart instanceof Error) throw routineProposalStart;
        return routineProposalStart;
      },
    },
    routines: {
      pause: async (input) => {
        calls.push({ method: "routine_pause", args: [input] });
        if (routinePause instanceof Error) throw routinePause;
        return routinePause;
      },
      resume: async (input) => {
        calls.push({ method: "routine_resume", args: [input] });
        if (routineResume instanceof Error) throw routineResume;
        return routineResume;
      },
      stopLookBack: async (input) => {
        calls.push({ method: "look_back_stop", args: [input] });
        if (lookBackStop instanceof Error) throw lookBackStop;
        return lookBackStop;
      },
    },
    waits: {
      turnOff: async (input) => {
        calls.push({ method: "wait_turn_off", args: [input] });
        if (waitTurnOff instanceof Error) throw waitTurnOff;
        return waitTurnOff;
      },
      turnOn: async (input) => {
        calls.push({ method: "wait_turn_on", args: [input] });
        if (waitTurnOn instanceof Error) throw waitTurnOn;
        return waitTurnOn;
      },
    },
    home: {
      work: async () => ({
        waiting: [],
        running: [],
        scheduled: [],
        unread: false,
      }),
      accounts: async () => ({
        slack: null,
        github: null,
        githubLinkable: false,
      }),
      codeChannels: async () => new Set(),
      answerAccount: async () => "taken",
      unlink: async (...args) => {
        calls.push({ method: "home_unlink", args });
        return "unlinked";
      },
      cardOf: async (...args) => {
        calls.push({ method: "home_card", args });
        return homeAsks === null
          ? null
          : {
              channelId: CHANNEL,
              threadTs: THREAD_TS,
              messageTs: CARD_TS,
              asked: homeAsks,
              conversationScope: null,
            };
      },
      move: async () => "refused",
      redraw: record("home_redraw") as never,
    },
    viewSeals,
    asked: async (request) => {
      calls.push({ method: "asked", args: [request] });
      return homeAsks;
    },
    docker: {
      block: async (input) => {
        calls.push({ method: "docker_block", args: [input] });
        if (dockerBlock instanceof Error) throw dockerBlock;
        return dockerBlock;
      },
    },
    slack: {
      userInfo: async (_token, id) => {
        if (userDelayMs > 0)
          await new Promise((r) => setTimeout(r, userDelayMs));
        return { id, team_id: TEAM, deleted: deactivated };
      },
      updateMessage: record("update") as never,
      openView: record("view", { viewId: "V1" }) as never,
      pushView: record("viewPush", { viewId: "V2" }) as never,
      updateView: async (...args: unknown[]) => {
        calls.push({ method: "viewUpdate", args });
        if (viewUpdateError !== null) throw viewUpdateError;
      },
      postEphemeral: record("ephemeral") as never,
    },
    botToken: async () => "xoxb-fixture",
    outbox: {
      progressLink: async (sessionId) => progressLinks[sessionId] ?? null,
      postedCard: async (input) => {
        pressedCard = input.card;
        return (
          postedCards.find(
            (row) =>
              row.sessionId === input.sessionId &&
              row.channelId === input.channelId &&
              row.slackTs === input.messageTs &&
              (row.card === undefined ||
                Bun.deepEquals(row.card, input.card)) &&
              // The store keeps "earlier" to the pressing agent's rows.
              (row.link !== "earlier" || input.agentId === AGENT),
          )?.link ?? null
        );
      },
      promptCard: async (input) => cardAsStored(input.requestId),
      cards: {
        markDueAt: async (only: unknown) => {
          calls.push({ method: "settle", args: [only] });
          return posted !== undefined && pressedCard !== null;
        },
        claim: async ({ only }: { only: unknown }) => [
          { ...claimed(), ...(only as object) },
        ],
        card: async ({ dedupeKey }: SurfaceCardClaim) =>
          cardAsStored(dedupeKey.split(":")[2] ?? ""),
        standing: async () => ({ standing: "went_on" }),
        beginSend: async () => NOW,
        finish: async () => true,
        skip: async () => true,
        abandon: async () => true,
      } as never,
      readerLocale: async () => presserLocale,
    },
    agentName: async () => "Payments Agent",
    connectUrl: "https://app.example/settings/linked-accounts",
    logger: {
      warn() {},
      info(message: string, fields?: Record<string, unknown>) {
        if (message === "Slack interaction handled") {
          results.push(String(fields?.result));
        }
      },
    },
    now: () => NOW,
    defer: (work) => {
      deferred.push(work());
    },
  };
}

function signed(body: string, at = Math.floor(NOW.getTime() / 1000)) {
  return {
    timestamp: String(at),
    signature: `v0=${createHmac("sha256", SECRET)
      .update(`v0:${at}:${body}`)
      .digest("hex")}`,
  };
}

function form(payload: unknown) {
  return `payload=${encodeURIComponent(JSON.stringify(payload))}`;
}

type Window = {
  callback_id: string;
  private_metadata: string;
  external_id?: string;
};

/** A submit of a window as the service fills it: its note signed for `id`. */
async function submission(view: Window & { state: unknown }, id = "V1") {
  const at = { viewId: id, callbackId: view.callback_id };
  return form({
    type: "view_submission",
    api_app_id: APP,
    team: { id: TEAM },
    user: { id: LINKED },
    trigger_id: "trigger-1",
    view: {
      ...view,
      id,
      external_id: await viewSeals.seal(at, view.private_metadata),
    },
  });
}

/** What a filled window notes. */
const noteOf = ({ private_metadata: note }: { private_metadata: string }) =>
  JSON.parse(note);

const asked = slackPromptMessage(
  {
    kind: "permission",
    sessionId: SESSION,
    requestId: "toolu_1",
    tool: "Bash",
    input: { command: "ls" },
    context: {},
    expiresAt: NOW.toISOString(),
  },
  { locale: "en", requesterSlackUserId: null },
).blocks;

function press(
  actionId: string,
  value: Record<string, string>,
  user = LINKED,
  at = { channel: CHANNEL, thread: THREAD_TS },
) {
  return form({
    type: "block_actions",
    api_app_id: APP,
    team: { id: TEAM },
    user: { id: user },
    channel: { id: at.channel },
    message: { ts: CARD_TS, thread_ts: at.thread, blocks: asked },
    trigger_id: "trigger-1",
    actions: [{ action_id: actionId, value: JSON.stringify(value) }],
  });
}

// Work deferred by deferred work lands in the list while it runs.
async function drain() {
  for (let i = 0; i < deferred.length; i += 1) await deferred[i];
}

// What Slack is answered, with the result of the work run after it.
async function send(
  sent: string | Promise<string>,
  headers?: ReturnType<typeof signed>,
  agentId = AGENT,
) {
  const body = await sent;
  const outcome = await createSlackInteractionService(deps()).receive({
    agentId,
    rawBody: new TextEncoder().encode(body),
    ...(headers ?? signed(body)),
  });
  await drain();
  return outcome.kind === "ok" && outcome.result === "accepted"
    ? { ...outcome, result: results.at(-1) ?? "accepted" }
    : outcome;
}

const settledText = () =>
  (called("update")[0]?.args[1] as { text: string } | undefined)?.text;

describe("Slack interactions", () => {
  test("an unsigned, stale or unknown-agent request is refused before anything runs", async () => {
    const body = press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
      s: SESSION,
      r: "toolu_1",
    });
    expect(await send(body, { timestamp: "1", signature: "v0=00" })).toEqual({
      kind: "unauthorized",
    });
    expect(
      await send(body, signed(body, Math.floor(NOW.getTime() / 1000) - 600)),
    ).toEqual({ kind: "unauthorized" });
    expect(
      await send(body, signed(body), "019a0000-0000-7000-8000-0000000000ff"),
    ).toEqual({ kind: "unauthorized" });
    expect(calls).toEqual([]);
  });

  test("a signed body that is not a form payload is a bad request", async () => {
    const body = "payload=not-json";
    expect(await send(body)).toEqual({ kind: "bad_request" });
  });

  test("a press by a person whose Slack account is deactivated answers nothing", async () => {
    deactivated = true;
    await send(
      press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
        s: SESSION,
        r: "toolu_1",
      }),
    );
    expect(called("answer")).toEqual([]);
    expect(called("ephemeral")).toEqual([]);
  });

  test("allow answers the request once and settles the card with who pressed", async () => {
    const outcome = await send(
      press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
        s: SESSION,
        r: "toolu_1",
      }),
    );
    expect(outcome).toEqual({
      kind: "ok",
      body: { ok: true },
      result: "answered",
    });
    const [answer] = called("answer");
    expect(answer?.args[1]).toBe(SESSION);
    expect(answer?.args[2]).toEqual({
      idempotencyKey: `slack:toolu_1:${LINKED}`,
      body: { request_id: "toolu_1", kind: "permission", decision: "allow" },
      channelId: CHANNEL,
    });
    // Redrawn from the stored request, not from the pressed message.
    expect(called("settle").map((call) => call.args[0])).toEqual([
      { channelId: CHANNEL, messageTs: CARD_TS },
    ]);
    const update = called("update")[0]?.args[1] as {
      ts: string;
      blocks: { type: string; elements: { text: string }[] }[];
    };
    expect(update.ts).toBe(CARD_TS);
    expect(update.blocks).toHaveLength(1);
    expect(update.blocks[0]?.type).toBe("context");
    // The presser reads English; the card was posted in Japanese.
    expect(update.blocks[0]?.elements.map((e) => e.text)).toEqual([
      // Decided in Slack, so the line names no "Web".
      `✅ *許可済み* · <@${LINKED}>`,
      "コマンド実行: ls",
      "<https://console.example/sessions/x|Webで開く>",
    ]);
    expect(settledText()).toContain(`<@${LINKED}>`);
    expect(settledText()).toContain("許可済み");
  });

  test("allow for the session answers allow with remember, through the same approval path", async () => {
    const outcome = await send(
      press(SLACK_INTERACTION_ACTIONS.permissionAllowSession, {
        s: SESSION,
        r: "toolu_1",
      }),
    );
    expect(outcome).toMatchObject({ kind: "ok", result: "answered" });
    const [answer] = called("answer");
    expect(answer?.args[1]).toBe(SESSION);
    expect(answer?.args[2]).toEqual({
      idempotencyKey: `slack:toolu_1:${LINKED}`,
      body: {
        request_id: "toolu_1",
        kind: "permission",
        decision: "allow",
        remember: "session",
      },
      channelId: CHANNEL,
    });
  });

  test.each([
    [SLACK_INTERACTION_ACTIONS.permissionAllow, "ALLOW_ONCE"],
    [
      `${SLACK_INTERACTION_ACTIONS.permissionAllowChoice}:1`,
      "ALLOW_RESOURCE_ALWAYS",
    ],
  ])(
    "%s on a call its MCP server asks about answers with the option it names",
    async (actionId, choice) => {
      const outcome = await send(
        press(actionId, { s: SESSION, r: "toolu_1", o: choice }),
      );
      expect(outcome).toMatchObject({ kind: "ok", result: "answered" });
      expect(called("answer")[0]?.args[2]).toMatchObject({
        body: {
          request_id: "toolu_1",
          kind: "permission",
          decision: "allow",
          choice,
        },
      });
    },
  );

  test("the agent an emoji is for, pressed in a direct message, is an ask in the channel it names", async () => {
    const recorded: unknown[] = [];
    const unasked = () => Promise.reject(new Error("not asked here"));
    const body = press(
      `${SLACK_INTERACTION_ACTIONS.emojiPick}:0`,
      { a: AGENT, p: THREAD_TS, e: "take", t: THREAD_TS, c: CHANNEL },
      LINKED,
      { channel: "D0PERSON", thread: undefined as never },
    );
    const outcome = await createSlackInteractionService({
      ...deps(),
      emoji: {
        asks: {
          agentsIn: (at) =>
            Promise.resolve([
              {
                agentId: AGENT,
                name: "Notes",
                callable: at.channelId === CHANNEL,
                bound: false,
                slackAppId: "app",
                appId: APP,
              },
            ]),
        },
        inbox: {
          record: (row) => {
            recorded.push(row);
            return Promise.resolve("recorded" as never);
          },
        },
        answer: unasked,
        slack: { channelKind: unasked },
      },
    }).receive({
      agentId: AGENT,
      rawBody: new TextEncoder().encode(body),
      ...signed(body),
    });
    await drain();
    expect(outcome).toMatchObject({ result: "accepted" });
    expect(recorded).toMatchObject([
      { payload: { event: { user: LINKED, item: { channel: CHANNEL } } } },
    ]);
  });

  test("a plain deny never carries remember", async () => {
    await send(
      press(SLACK_INTERACTION_ACTIONS.permissionDeny, {
        s: SESSION,
        r: "toolu_1",
      }),
    );
    expect(called("answer")[0]?.args[2]).toMatchObject({
      body: { decision: "deny" },
    });
    expect(JSON.stringify(called("answer")[0]?.args[2])).not.toContain(
      "remember",
    );
  });

  test("a card no outbox row posted is left as it is", async () => {
    posted = undefined;
    const outcome = await send(
      press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
        s: SESSION,
        r: "toolu_1",
      }),
    );
    expect(outcome).toMatchObject({ result: "answered" });
    expect(called("settle")).toHaveLength(1);
    expect(called("update")).toEqual([]);
  });

  test("[보안] a card in a code channel is left to the next pass, which asks who is there before it draws the answer", async () => {
    const leftToNextPass = async (inCodeChannel: boolean) => {
      const claim = {
        id: crypto.randomUUID(),
        claimToken: crypto.randomUUID(),
        workspaceId: WORKSPACE,
        appId: SLACK_APP,
        sessionId: SESSION,
        channelId: CHANNEL,
        messageTs: CARD_TS,
        dedupeKey: `prompt:${LINK}:toolu_1`,
        body: { text: "ls", blocks: [], locale: "en" as const },
        attempts: 0,
      };
      const due = [claim];
      const left: unknown[] = [];
      const given = deps();
      const body = press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
        s: SESSION,
        r: "toolu_1",
      });
      await createSlackInteractionService({
        ...given,
        outbox: {
          ...given.outbox,
          cards: {
            markDueAt: async () => true,
            markDue: async () => 0,
            expireInflight: async () => 0,
            claim: async () => due.splice(0),
            turnWaits: async () => false,
            standing: async () => ({ standing: "over" }),
            beginSend: async () => new Date(),
            finish: async () => true,
            defer: async (_claim: unknown, as: { failed: boolean }) => {
              left.push(as.failed);
              return true;
            },
          } as never,
        },
        codeChannels: {
          ask: async () => ({ outcome: "opening" }),
          isOpen: async () => inCodeChannel,
          audienceOfRow: async (id) =>
            inCodeChannel && id === claim.id ? ({} as never) : null,
        },
      }).receive({
        agentId: AGENT,
        rawBody: new TextEncoder().encode(body),
        ...signed(body),
      });
      await drain();
      return left;
    };
    expect(await leftToNextPass(true)).toEqual([false]);
    expect(called("update")).toEqual([]);
    expect(await leftToNextPass(false)).toEqual([]);
  });

  test("a request still open after the press keeps its buttons", async () => {
    posted = { ...toolDisplay(), state: "open", decision: null };
    await send(
      press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
        s: SESSION,
        r: "toolu_1",
      }),
    );
    expect(called("update")).toEqual([]);
  });

  test("Slack is answered within three seconds when the token, language, decision and card reads take longer", async () => {
    const slow = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const base = deps();
    const service = createSlackInteractionService({
      ...base,
      pending: {
        ...base.pending,
        answer: async (...args) => {
          calls.push({ method: "answer", args });
          await slow(4000);
          return undefined as never;
        },
      },
      botToken: async () => {
        calls.push({ method: "token", args: [] });
        await slow(1000);
        return "xoxb-fixture";
      },
      outbox: {
        ...base.outbox,
        readerLocale: async () => {
          await slow(1000);
          return "en";
        },
        cards: {
          ...base.outbox.cards,
          card: async () => {
            calls.push({ method: "card", args: [] });
            await slow(1000);
            return null;
          },
        } as never,
      },
    });
    const body = press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
      s: SESSION,
      r: "toolu_1",
    });
    const started = performance.now();
    const outcome = await service.receive({
      agentId: AGENT,
      rawBody: new TextEncoder().encode(body),
      ...signed(body),
    });
    const elapsed = performance.now() - started;
    expect(outcome).toMatchObject({ kind: "ok", result: "accepted" });
    // Only the signing secret and the token (1s) are awaited before the
    // answer: the language (1s), the decision (4s) and the card (1s) after.
    expect(elapsed).toBeLessThan(1500);
    expect(called("answer")).toEqual([]);
    expect(called("card")).toEqual([]);
    await drain();
    expect(called("answer")).toHaveLength(1);
    expect(called("card")).toHaveLength(1);
  }, 15_000);

  test("a press's language is read with the agent, so a presser with none gets the agent card's", async () => {
    const base = deps();
    const asked: unknown[] = [];
    const service = createSlackInteractionService({
      ...base,
      outbox: {
        ...base.outbox,
        readerLocale: async (reader) => {
          asked.push(reader);
          return "en";
        },
      },
    });
    const body = press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
      s: SESSION,
      r: "toolu_1",
    });
    await service.receive({
      agentId: AGENT,
      rawBody: new TextEncoder().encode(body),
      ...signed(body),
    });
    await drain();
    expect(asked).not.toEqual([]);
    for (const reader of asked) {
      expect(reader).toMatchObject({ agentId: AGENT });
    }
  });

  test("a press whose presser's language cannot be read still decides, in the default language", async () => {
    const base = deps();
    const service = createSlackInteractionService({
      ...base,
      outbox: {
        ...base.outbox,
        readerLocale: async () => {
          throw new Error("db down");
        },
      },
    });
    const body = press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
      s: SESSION,
      r: "toolu_1",
    });
    expect(
      await service.receive({
        agentId: AGENT,
        rawBody: new TextEncoder().encode(body),
        ...signed(body),
      }),
    ).toMatchObject({ kind: "ok", result: "accepted" });
    await drain();
    expect(called("answer")).toHaveLength(1);
    expect(called("update")).toHaveLength(1);
  });

  test("a press whose bot token cannot be read fails before Slack is answered", async () => {
    const base = deps();
    const service = createSlackInteractionService({
      ...base,
      botToken: async () => {
        throw new Error("secret store down");
      },
    });
    const body = press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
      s: SESSION,
      r: "toolu_1",
    });
    await expect(
      service.receive({
        agentId: AGENT,
        rawBody: new TextEncoder().encode(body),
        ...signed(body),
      }),
    ).rejects.toThrow("secret store down");
    await drain();
    expect(called("answer")).toEqual([]);
  });

  test("two presses of the same button decide once; the second sees it settled", async () => {
    const decided = new Map<string, unknown>();
    const base = deps();
    const service = createSlackInteractionService({
      ...base,
      pending: {
        ...base.pending,
        // As the store does: one decision per idempotency key, replayed.
        answer: async (...args) => {
          calls.push({ method: "answer", args });
          const key = (args[2] as { idempotencyKey: string }).idempotencyKey;
          if (!decided.has(key)) decided.set(key, args[2]);
          return undefined as never;
        },
      },
    });
    const body = press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
      s: SESSION,
      r: "toolu_1",
    });
    for (const _ of [1, 2]) {
      expect(
        await service.receive({
          agentId: AGENT,
          rawBody: new TextEncoder().encode(body),
          ...signed(body),
        }),
      ).toMatchObject({ kind: "ok", result: "accepted" });
    }
    await drain();
    expect(called("answer")).toHaveLength(2);
    expect(decided.size).toBe(1);
    expect(called("update")).toHaveLength(2);
    expect(settledText()).toContain("許可済み");
  });

  test("Slack is answered before a press's work runs", async () => {
    const service = createSlackInteractionService(deps());
    const body = press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
      s: SESSION,
      r: "toolu_1",
    });
    const outcome = await service.receive({
      agentId: AGENT,
      rawBody: new TextEncoder().encode(body),
      ...signed(body),
    });
    expect(outcome).toEqual({
      kind: "ok",
      body: { ok: true },
      result: "accepted",
    });
    expect(called("answer")).toEqual([]);
    await drain();
    expect(called("answer")).toHaveLength(1);
  });

  test("a press on a request someone already answered shows its result and answers nothing new", async () => {
    answerError = new SessionServiceError("REQUEST_STALE", "answered");
    outcome = { state: "answered", kind: "permission", decision: "deny" };
    posted = {
      ...toolDisplay(),
      decision: "deny",
      decidedByUserId: OTHER_USER,
    };
    const result = await send(
      press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
        s: SESSION,
        r: "toolu_1",
      }),
    );
    expect(result).toMatchObject({ result: "already" });
    expect(called("answer")).toHaveLength(1);
    expect(settledText()).not.toContain(`<@${LINKED}>`);
    // Decided elsewhere by someone with no Slack account here: the press
    // does not know the path, so the line names neither.
    expect(settledText()).toContain("拒否済み");
    expect(settledText()).not.toContain("Webで拒否");
    expect(called("ephemeral")).toEqual([]);
  });

  test("an unlinked Slack user answers nothing and is pointed at the link page", async () => {
    const result = await send(
      press(
        SLACK_INTERACTION_ACTIONS.permissionAllow,
        { s: SESSION, r: "toolu_1" },
        STRANGER,
      ),
    );
    expect(result).toMatchObject({ kind: "ok" });
    expect((result as { result: string }).result).toStartWith("refused:");
    expect(called("answer")).toEqual([]);
    expect(called("update")).toEqual([]);
    const [notice] = called("ephemeral");
    const sent = notice?.args[1] as {
      userId: string;
      text: string;
      username?: string;
      blocks?: unknown[];
    };
    expect(sent.userId).toBe(STRANGER);
    expect(sent.username).toBe("Werft · Payments Agent");
    expect(sent.text).toContain("https://app.example/settings/linked-accounts");
    // The grey line an outbox notice is, its words the same.
    expect(sent.blocks).toEqual([
      {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: `👉 ${sent.text}`,
            verbatim: true,
          },
        ],
      },
    ]);
  });

  test("a press the web would refuse answers nothing", async () => {
    answerError = new SessionServiceError("FORBIDDEN", "not yours");
    const result = await send(
      press(SLACK_INTERACTION_ACTIONS.permissionDeny, {
        s: SESSION,
        r: "toolu_1",
      }),
    );
    expect(result).toMatchObject({ result: "refused" });
    expect(called("update")).toEqual([]);
    expect(called("ephemeral")).toHaveLength(1);
  });

  test("a press refused for whose approval it is says so to the presser alone, and leaves the card", async () => {
    for (const [reason, words] of [
      ["member_approval_only", SLACK_NOTICE_MESSAGES.en.memberApprovalOnly],
      ["lasting_choice", SLACK_NOTICE_MESSAGES.en.lastingChoice],
      ["code_channel_only", SLACK_NOTICE_MESSAGES.en.codeChannelOnly],
      ["role", SLACK_NOTICE_MESSAGES.en.noApproveRight],
    ] as const) {
      calls.length = 0;
      answerError = new SessionServiceError("FORBIDDEN", "no", undefined, {
        reason_code: reason,
      });
      expect(
        await send(
          press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
            s: SESSION,
            r: "toolu_1",
          }),
        ),
      ).toMatchObject({ result: "refused" });
      expect(called("update")).toEqual([]);
      const sent = called("ephemeral");
      expect(sent).toHaveLength(1);
      expect(JSON.stringify(sent[0]?.args)).toContain(words);
    }
    expect(SLACK_NOTICE_MESSAGES.ko.memberApprovalOnly).toBe(
      "이 승인은 멤버만 할 수 있어요. 멤버에게 부탁해 주세요.",
    );
  });

  test("an option button answers a single question with that option", async () => {
    listed = [{ request_id: "q_1", kind: "question", questions: [question] }];
    await send(
      press(`${SLACK_INTERACTION_ACTIONS.questionOption}:1`, {
        s: SESSION,
        r: "q_1",
        o: "1",
      }),
    );
    expect(called("answer")[0]?.args[2]).toEqual({
      idempotencyKey: `slack:q_1:${LINKED}`,
      body: {
        request_id: "q_1",
        kind: "question",
        answers: [{ question_id: "q-1", selected_option_ids: ["sqlite"] }],
      },
      channelId: CHANNEL,
    });
  });

  test("an option index the request never offered answers nothing", async () => {
    listed = [{ request_id: "q_1", kind: "question", questions: [question] }];
    outcome = { state: "open", kind: "question" };
    const result = await send(
      press(`${SLACK_INTERACTION_ACTIONS.questionOption}:1`, {
        s: SESSION,
        r: "q_1",
        o: "7",
      }),
    );
    expect(result).toMatchObject({ result: "failed" });
    expect(called("answer")).toEqual([]);
  });

  test("answer opens a loading modal at once, then fills it with the request and the card", async () => {
    listed = [{ request_id: "q_1", kind: "question", questions: [question] }];
    const result = await send(
      press(SLACK_INTERACTION_ACTIONS.questionOpen, { s: SESSION, r: "q_1" }),
    );
    expect(result).toMatchObject({ result: "view_opened" });
    const opened = called("view")[0]?.args[1] as {
      triggerId: string;
      view: { callback_id?: string };
    };
    expect(opened.triggerId).toBe("trigger-1");
    expect(opened.view.callback_id).toBeUndefined();
    expect(JSON.stringify(opened.view)).not.toContain("Which database?");
    const filled = called("viewUpdate")[0]?.args[1] as {
      viewId: string;
      view: { callback_id: string; private_metadata: string };
    };
    expect(filled.viewId).toBe("V1");
    expect(filled.view.callback_id).toBe(SLACK_QUESTION_VIEW_CALLBACK);
    expect(noteOf(filled.view)).toEqual({
      s: SESSION,
      r: "q_1",
      c: CHANNEL,
      m: CARD_TS,
      t: THREAD_TS,
    });
  });

  // 94S-2213: the modal shows the card's questions in the scope the server
  // reads for the card's session, not the channel the press came from.
  describe("the question modal's links", () => {
    const link = (channel: string) =>
      `https://ops.slack.com/archives/${channel}/p1700000000000100`;
    const shown = async () => {
      listed = [
        {
          request_id: "q_1",
          kind: "question",
          questions: [
            {
              ...question,
              prompt: `Which database? @channel ${link(CHANNEL)} ${link("C0HOME0001")}`,
            },
          ],
        },
      ];
      await send(
        press(SLACK_INTERACTION_ACTIONS.questionOpen, { s: SESSION, r: "q_1" }),
      );
      return JSON.stringify(called("viewUpdate")[0]?.args[1]);
    };

    test("keep only the session's own channel", async () => {
      postedScope = { kind: "channel", teamId: TEAM, channelId: "C0HOME0001" };
      const view = await shown();
      expect(view).toContain("Which database?");
      expect(view).toContain(link("C0HOME0001"));
      expect(view).not.toContain(link(CHANNEL));
      expect(view).not.toContain("@channel");
    });

    test("keep none without a conversation", async () => {
      postedScope = null;
      const view = await shown();
      expect(view).toContain("Which database?");
      expect(view).not.toContain(link(CHANNEL));
      expect(view).not.toContain(link("C0HOME0001"));
    });
  });

  test("a modal that cannot be filled or told so leaves the presser an ephemeral", async () => {
    listed = [{ request_id: "q_1", kind: "question", questions: [question] }];
    viewUpdateError = new Error("view_not_found");
    const result = await send(
      press(SLACK_INTERACTION_ACTIONS.questionOpen, { s: SESSION, r: "q_1" }),
    );
    expect(result).toMatchObject({ result: "view_opened" });
    expect(called("viewUpdate")).toHaveLength(2);
    expect(called("answer")).toEqual([]);
    const told = called("ephemeral");
    expect(told).toHaveLength(1);
    expect((told[0]?.args[1] as { userId: string }).userId).toBe(LINKED);
  });

  test("the modal opens before a slow Slack user lookup, and an unlinked presser gets no question", async () => {
    listed = [{ request_id: "q_1", kind: "question", questions: [question] }];
    userDelayMs = 30;
    const service = createSlackInteractionService(deps());
    const body = press(
      SLACK_INTERACTION_ACTIONS.questionOpen,
      { s: SESSION, r: "q_1" },
      STRANGER,
    );
    const outcome = await service.receive({
      agentId: AGENT,
      rawBody: new TextEncoder().encode(body),
      ...signed(body),
    });
    expect(outcome).toMatchObject({ result: "view_opened" });
    expect(called("view")).toHaveLength(1);
    expect(called("viewUpdate")).toEqual([]);
    await drain();
    const shown = JSON.stringify(called("viewUpdate")[0]?.args[1]);
    expect(shown).not.toContain("Which database?");
    expect(shown).not.toContain(SLACK_QUESTION_VIEW_CALLBACK);
    expect(called("ephemeral")).toHaveLength(1);
  });

  const submit = (
    values: Record<string, Record<string, unknown>>,
    metadata: { c?: string } = {},
  ) =>
    submission({
      callback_id: SLACK_QUESTION_VIEW_CALLBACK,
      private_metadata: JSON.stringify({
        s: SESSION,
        r: "q_1",
        c: CHANNEL,
        m: CARD_TS,
        t: THREAD_TS,
        ...metadata,
      }),
      state: { values },
    });

  test("the window that asks before an account is unlinked closes at once, and unlinks it", async () => {
    const account = crypto.randomUUID();
    const result = await send(
      submission({
        callback_id: "home.unlink",
        private_metadata: JSON.stringify({ p: "slack", a: account }),
        state: { values: {} },
      }),
    );
    expect(result).toMatchObject({ body: { response_action: "clear" } });
    await drain();
    expect(called("home_unlink")[0]?.args.at(-1)).toBe(account);
  });

  test("a submitted modal answers the question, closes and settles its card", async () => {
    listed = [{ request_id: "q_1", kind: "question", questions: [question] }];
    const result = await send(
      submit({ "q0.text": { v: { value: "  MySQL, actually  " } } }),
    );
    expect(result).toEqual({
      kind: "ok",
      body: { response_action: "clear" },
      result: "answered",
    });
    expect(called("answer")[0]?.args[2]).toEqual({
      idempotencyKey: `slack:q_1:${LINKED}`,
      body: {
        request_id: "q_1",
        kind: "question",
        answers: [
          {
            question_id: "q-1",
            selected_option_ids: [],
            free_text: "MySQL, actually",
          },
        ],
      },
      channelId: CHANNEL,
    });
    const update = called("update")[0]?.args[1] as {
      ts: string;
      text: string;
      blocks: unknown[];
    };
    expect(update.ts).toBe(CARD_TS);
    // The typed answer was the presser's to see; the thread sees that one was given.
    expect(JSON.stringify(update)).not.toContain("MySQL");
    // The question stays whole, and says that it was answered in words.
    expect(JSON.stringify(update.blocks)).toContain('"text":"Which database?"');
    expect(JSON.stringify(update.blocks)).toContain("文章で回答");
  });

  describe("a question pressed in a DM, of a session others see", () => {
    const told = () => {
      const [only, ...more] = called("ephemeral");
      expect(more).toEqual([]);
      const said = JSON.stringify(only?.args);
      expect(said).toContain(SLACK_NOTICE_MESSAGES.en.sharedAnswerOnWeb);
      expect(said).toContain(`https://app.example/sessions/${SESSION}`);
      expect(said).toContain(LINKED);
    };
    beforeEach(() => {
      listed = [{ request_id: "q_1", kind: "question", questions: [question] }];
      const [card] = postedCards;
      if (card === undefined || card.link === "earlier") throw new Error();
      card.channelId = card.link.channelId = "D0PERSON";
      postedShared = true;
    });

    test("opens no form, and the presser is told where to answer", async () => {
      const open = () =>
        send(
          press(
            SLACK_INTERACTION_ACTIONS.questionOpen,
            { s: SESSION, r: "q_1" },
            LINKED,
            { channel: "D0PERSON", thread: THREAD_TS },
          ),
        );
      await open();
      expect(results).toEqual(["refused:session_shared"]);
      expect(JSON.stringify(called("viewUpdate"))).not.toContain(
        question.prompt,
      );
      told();
      // The person's own alone: the form as before.
      postedShared = false;
      await open();
      expect(results[1]).toBe("view_filled");
    });

    test.each(["no card", "a card that does not say"] as const)(
      "%s: the form neither opens nor answers",
      async (found) => {
        if (found === "no card") posted = undefined;
        postedShared = undefined;
        await send(
          press(
            SLACK_INTERACTION_ACTIONS.questionOpen,
            { s: SESSION, r: "q_1" },
            LINKED,
            { channel: "D0PERSON", thread: THREAD_TS },
          ),
        );
        expect(results).toEqual(["refused:session_shared"]);
        expect(
          await send(
            submit({ "q0.text": { v: { value: "MySQL" } } }, { c: "D0PERSON" }),
          ),
        ).toMatchObject({ result: "refused:session_shared" });
        expect(called("answer")).toEqual([]);
      },
    );

    test("an option or a form the session refuses leaves the card, and the presser is told where to answer", async () => {
      answerError = new SessionServiceError(
        "BAD_REQUEST",
        "shared",
        undefined,
        {
          reason_code: "session_shared",
        },
      );
      await send(
        press(
          `${SLACK_INTERACTION_ACTIONS.questionOption}:1`,
          { s: SESSION, r: "q_1", o: "1" },
          LINKED,
          { channel: "D0PERSON", thread: THREAD_TS },
        ),
      );
      expect(results).toEqual(["refused:session_shared"]);
      expect(called("answer")[0]?.args[2]).toMatchObject({
        channelId: "D0PERSON",
      });
      expect(called("update")).toEqual([]);
      told();
    });

    test("a form sent after the session was shared stays open and says why; sent again once it is the person's alone, it answers", async () => {
      const typed = () =>
        send(
          submit({ "q0.text": { v: { value: "MySQL" } } }, { c: "D0PERSON" }),
        );
      expect(await typed()).toEqual({
        kind: "ok",
        result: "refused:session_shared",
        body: {
          response_action: "errors",
          errors: { "q0.text": SLACK_NOTICE_MESSAGES.en.sharedAnswerOnWeb },
        },
      });
      expect(called("answer")).toEqual([]);
      told();
      postedShared = false;
      expect(await typed()).toMatchObject({
        body: { response_action: "clear" },
        result: "answered",
      });
      expect(called("answer")).toHaveLength(1);
      expect(called("answer")[0]?.args[2]).toMatchObject({
        channelId: "D0PERSON",
      });
    });
  });

  test("an empty or forged modal answer keeps the modal open with an error", async () => {
    listed = [{ request_id: "q_1", kind: "question", questions: [question] }];
    const empty = await send(submit({}));
    expect(empty).toMatchObject({
      body: { response_action: "errors", errors: { q0: expect.any(String) } },
    });
    const forged = await send(
      submit({ q0: { v: { selected_option: { value: "9" } } } }),
    );
    expect(forged).toMatchObject({ body: { response_action: "errors" } });
    expect(called("answer")).toEqual([]);
  });

  test("a form whose checks outrun Slack's window stays open and answers nothing", async () => {
    listed = [{ request_id: "q_1", kind: "question", questions: [question] }];
    userDelayMs = 40;
    const service = createSlackInteractionService({
      ...deps(),
      submitDeadlineMs: 5,
    });
    const body = await submit({ "q0.text": { v: { value: "MySQL" } } });
    const outcome = await service.receive({
      agentId: AGENT,
      rawBody: new TextEncoder().encode(body),
      ...signed(body),
    });
    expect(outcome).toMatchObject({
      body: {
        response_action: "errors",
        errors: { "q0.text": expect.any(String) },
      },
    });
    await new Promise((r) => setTimeout(r, 80));
    await drain();
    expect(called("answer")).toEqual([]);
  });

  describe("the retired allow with an instruction", () => {
    test("a press on a card posted before opens nothing, answers nothing and tells the presser to use Allow or Deny", async () => {
      listed = [{ request_id: "toolu_1", kind: "permission", tool: "Bash" }];
      const result = await send(
        press(SLACK_INTERACTION_ACTIONS.permissionAllowNote, {
          s: SESSION,
          r: "toolu_1",
        }),
      );
      expect(result).toMatchObject({ result: "note_retired" });
      expect(called("view")).toEqual([]);
      expect(called("viewUpdate")).toEqual([]);
      expect(called("answer")).toEqual([]);
      expect(called("update")).toEqual([]);
      const told = called("ephemeral");
      expect(told).toHaveLength(1);
      expect(told[0]?.args[1]).toMatchObject({ userId: LINKED });
      expect(JSON.stringify(told[0]?.args)).toContain(
        SLACK_NOTICE_MESSAGES.en.noteRetired,
      );
    });

    test("a note modal still open submits nothing and closes", async () => {
      listed = [{ request_id: "toolu_1", kind: "permission", tool: "Bash" }];
      const result = await send(
        submission({
          callback_id: SLACK_NOTE_VIEW_CALLBACK,
          private_metadata: JSON.stringify({
            s: SESSION,
            r: "toolu_1",
            c: CHANNEL,
            m: CARD_TS,
            t: THREAD_TS,
          }),
          state: {
            values: {
              note: { v: { type: "plain_text_input", value: "Go on" } },
            },
          },
        }),
      );
      expect(result).toEqual({
        kind: "ok",
        body: { response_action: "clear" },
        result: "note_retired",
      });
      expect(called("answer")).toEqual([]);
      expect(called("list")).toEqual([]);
      expect(called("ephemeral")).toEqual([]);
    });
  });

  test("an answer that throws after Slack was answered tells the presser", async () => {
    answerError = new Error("connection reset");
    const result = await send(
      press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
        s: SESSION,
        r: "toolu_1",
      }),
    );
    expect(result).toMatchObject({ result: "failed" });
    expect(called("update")).toEqual([]);
    expect(called("ephemeral")).toHaveLength(1);
  });

  test("a press in a channel the bot left tells nobody, even when the press fails", async () => {
    channelLeft = true;
    answerError = new Error("connection reset");
    const result = await send(
      press(SLACK_INTERACTION_ACTIONS.permissionAllow, {
        s: SESSION,
        r: "toolu_1",
      }),
    );
    expect(result).toMatchObject({ result: "failed" });
    expect(called("ephemeral")).toEqual([]);
  });

  test("another app's payload and an unknown button are acknowledged and ignored", async () => {
    const other = form({
      type: "block_actions",
      api_app_id: "A0OTHER",
      team: { id: TEAM },
      user: { id: LINKED },
      channel: { id: CHANNEL },
      message: { ts: CARD_TS },
      trigger_id: "t",
      actions: [{ action_id: "permission.allow", value: "{}" }],
    });
    expect(await send(other)).toMatchObject({ result: "app_mismatch" });
    const chosen = form({
      type: "message_action",
      api_app_id: "A0OTHER",
      callback_id: SLACK_ASK_MENU_CALLBACKS.take,
      trigger_id: "t",
      team: { id: TEAM },
      user: { id: LINKED },
      channel: { id: CHANNEL },
      message: { ts: CARD_TS },
    });
    expect(await send(chosen)).toMatchObject({ result: "app_mismatch" });
    expect(
      await send(press("something.else", { s: SESSION, r: "toolu_1" })),
    ).toMatchObject({ result: "ignored" });
    expect(called("answer")).toEqual([]);
  });
});

describe("the continue button on the notice of a turn its worker's lost lease ended", () => {
  const pressContinue = (turn: string, user = LINKED) =>
    press(
      SLACK_INTERACTION_ACTIONS.turnContinue,
      { s: SESSION, r: turn },
      user,
    );

  test("a press goes on from the turn as the presser, judged as a message of theirs, and takes the button away", async () => {
    const outcome = await send(pressContinue("3"));
    expect(outcome).toEqual({
      kind: "ok",
      body: { ok: true },
      result: "continued",
    });
    const [continued] = called("continue");
    expect(continued?.args.slice(1)).toEqual([SESSION, { turnId: 3 }]);
    expect(
      (continued?.args[0] as { actor: { userId: string } }).actor.userId,
    ).toBe(USER);
    // No request is answered: the press is an input, not an approval.
    expect(called("answer")).toEqual([]);
    const [update] = called("update");
    const drawn = update?.args[1] as {
      channelId: string;
      ts: string;
      text: string;
      blocks: unknown[];
    };
    expect({ channelId: drawn.channelId, ts: drawn.ts }).toEqual({
      channelId: CHANNEL,
      ts: CARD_TS,
    });
    const shown = JSON.stringify(drawn.blocks);
    expect(shown).not.toContain(SLACK_INTERACTION_ACTIONS.turnContinue);
    expect(shown).toContain("The turn was cut off.");
    expect(shown).toContain("Carrying on with it");
  });

  // A button an earlier release put up carries why its turn was cut off.
  test("a press of an earlier release's button goes on from its turn as any", async () => {
    const outcome = await send(
      press(SLACK_INTERACTION_ACTIONS.turnContinue, {
        s: SESSION,
        r: "3",
        o: "worker_gone",
      }),
    );
    expect((outcome as { result: string }).result).toBe("continued");
    expect(called("continue")[0]?.args.slice(1)).toEqual([
      SESSION,
      { turnId: 3 },
    ]);
  });

  test("pressed again, the same turn is asked for again and the store answers it once", async () => {
    await send(pressContinue("3"));
    await send(pressContinue("3"));
    expect(called("continue").map((call) => call.args.slice(1))).toEqual([
      [SESSION, { turnId: 3 }],
      [SESSION, { turnId: 3 }],
    ]);
  });

  test("a turn a later turn already follows starts nothing, and the button goes", async () => {
    continueError = new SessionServiceError(
      "CONTROL_SUPERSEDED",
      "A later turn of the session already goes on from this one",
    );
    const outcome = await send(pressContinue("3"));
    expect((outcome as { result: string }).result).toBe("superseded");
    const [update] = called("update");
    const shown = JSON.stringify(
      (update?.args[1] as { blocks: unknown[] }).blocks,
    );
    expect(shown).not.toContain(SLACK_INTERACTION_ACTIONS.turnContinue);
    expect(called("ephemeral")).toEqual([]);
  });

  test("a person who may not send to the session goes on from nothing and the notice stays", async () => {
    const outcome = await send(pressContinue("3", "U0STRANGER"));
    expect((outcome as { result: string }).result).toStartWith("refused:");
    expect(called("continue")).toEqual([]);
    expect(called("update")).toEqual([]);
  });

  test("a value that names no turn is ignored", async () => {
    const outcome = await send(pressContinue("toolu_1"));
    expect((outcome as { result: string }).result).toBe("ignored");
    expect(called("continue")).toEqual([]);
  });

  test("a turn the session will not go on from leaves the notice as it is and tells the presser", async () => {
    continueError = new SessionServiceError("NOT_FOUND", "Resource not found");
    const outcome = await send(pressContinue("3"));
    expect((outcome as { result: string }).result).toBe("failed");
    expect(called("update")).toEqual([]);
    expect(called("ephemeral")).toHaveLength(1);
  });

  test("a turn whose message changed since, or whose session the presser only views now, leaves the notice as it is and tells them which", async () => {
    for (const [error, result, text] of [
      [
        new SessionServiceError("REQUEST_STALE", "edited", undefined, {
          reason_code: "source_edited",
        }),
        "refused:continueEdited",
        "The original message was edited",
      ],
      [
        new SessionServiceError("SOURCE_DELETED", "deleted"),
        "refused:continueDeleted",
        "The original message was deleted",
      ],
      [
        new SessionServiceError("FORBIDDEN", "view", undefined, {
          reason_code: "share_view_only",
        }),
        "refused:workViewOnly",
        "You can only view this thread's work now. Ask in a new thread instead",
      ],
    ] as const) {
      continueError = error;
      const outcome = await send(pressContinue("3"));
      expect((outcome as { result: string }).result).toBe(result);
      expect(JSON.stringify(called("ephemeral").at(-1))).toContain(text);
    }
    expect(called("ephemeral")).toHaveLength(3);
    expect(called("update")).toEqual([]);
  });
});

describe("the start-fresh button on the notice of a turn of unknown outcome with no save point", () => {
  const pressStartFresh = (turn: string, user = LINKED) =>
    press(
      SLACK_INTERACTION_ACTIONS.turnStartFresh,
      { s: SESSION, r: turn },
      user,
    );

  const stopped = {
    reason: "outcome_unknown",
    turn_id: "1",
    outside_unknown: true,
  } as const;

  test.each([
    [
      { admission_state: "recovery_required", stopped_before_answer: stopped },
      "startFreshPressed",
    ],
    [{ admission_state: "recovery_required" }, "needsPersonRecovery"],
    [{ admission_state: "active" }, "startFreshGoneOn"],
    [{ admission_state: "resuming" }, "startFreshGoneOn"],
    [{ admission_state: "closing" }, "startFreshEnded"],
    [{ admission_state: "closed" }, "startFreshEnded"],
    [{ admission_state: "stopped" }, "workStopped"],
    [
      { admission_state: "paused", pause_reason: "awaiting_input" },
      "workPausedAwaitingInput",
    ],
  ] as const)(
    "a press on a session that is %p starts nothing and tells the presser alone %s",
    async (now, message) => {
      sessionNow = now;
      const outcome = await send(pressStartFresh("1"));
      expect((outcome as { result: string }).result).toBe(`told:${message}`);
      expect(called("ephemeral")).toHaveLength(1);
      expect(JSON.stringify(called("ephemeral"))).toContain(
        JSON.stringify(SLACK_NOTICE_MESSAGES.en[message]).slice(1, -1),
      );
      expect([...called("continue"), ...called("update")]).toEqual([]);
    },
  );

  test.each([
    [
      { admission_state: "recovery_required", stopped_before_answer: stopped },
      "workViewOnly",
    ],
    [{ admission_state: "recovery_required" }, "workViewOnly"],
    [{ admission_state: "stopped" }, "workViewOnly"],
    [{ admission_state: "paused" }, "workViewOnly"],
    // Nothing for them to carry on, or an answer they may still give.
    [{ admission_state: "active" }, "startFreshGoneOn"],
    [{ admission_state: "closed" }, "startFreshEnded"],
    [
      { admission_state: "paused", pause_reason: "awaiting_input" },
      "workPausedAwaitingInput",
    ],
  ] as const)(
    "a press on a session that is %p by someone who may only view it tells them alone %s",
    async (now, message) => {
      sessionNow = now;
      viewsOnly = true;
      const outcome = await send(pressStartFresh("1"));
      expect((outcome as { result: string }).result).toBe(`told:${message}`);
      expect(called("ephemeral")).toHaveLength(1);
      expect(JSON.stringify(called("ephemeral"))).toContain(
        JSON.stringify(SLACK_NOTICE_MESSAGES.en[message]).slice(1, -1),
      );
    },
  );

  test("a person who may not send to the session is told nothing of where it stands", async () => {
    const outcome = await send(pressStartFresh("1", "U0STRANGER"));
    expect((outcome as { result: string }).result).toStartWith("refused:");
    expect(JSON.stringify(called("ephemeral"))).not.toContain(
      SLACK_NOTICE_MESSAGES.en.startFreshGoneOn,
    );
  });

  test("a value that names no turn is ignored", async () => {
    const outcome = await send(pressStartFresh("toolu_1"));
    expect((outcome as { result: string }).result).toBe("ignored");
  });
});

describe("the close buttons on a task's progress message", () => {
  const pressClose = (actionId: string, user = LINKED) =>
    press(actionId, { s: SESSION, r: LINK }, user);

  test.each([
    [SLACK_INTERACTION_ACTIONS.taskComplete, "completed"],
    [SLACK_INTERACTION_ACTIONS.taskCancel, "cancelled"],
  ] as const)(
    "%s closes the task as %s for the presser, who is told nothing",
    async (actionId, reason) => {
      taskClose = "closed";
      const outcome = await send(pressClose(actionId));
      expect((outcome as { result: string }).result).toBe("task_closed");
      const [closed] = called("task_close");
      expect(closed?.args.slice(1)).toEqual([SESSION, reason]);
      expect(
        (closed?.args[0] as { actor: { userId: string } }).actor.userId,
      ).toBe(USER);
      expect(called("ephemeral")).toEqual([]);
    },
  );

  test("someone who may not control the session closes nothing and alone is told so", async () => {
    taskClose = "not_permitted";
    const outcome = await send(
      pressClose(SLACK_INTERACTION_ACTIONS.taskCancel),
    );
    expect((outcome as { result: string }).result).toBe(
      "refused:not_permitted",
    );
    const [told] = called("ephemeral");
    expect(JSON.stringify(told?.args)).toContain(
      SLACK_NOTICE_MESSAGES.en.taskCloseNotPermitted,
    );
    expect(JSON.stringify(told?.args)).toContain(LINKED);
  });

  test("a person who may not send to the agent reaches no close", async () => {
    const outcome = await send(
      pressClose(SLACK_INTERACTION_ACTIONS.taskComplete, STRANGER),
    );
    expect((outcome as { result: string }).result).toStartWith("refused:");
    expect(called("task_close")).toEqual([]);
  });

  test("a task already closed takes the press as nothing new", async () => {
    taskClose = "already_closed";
    const outcome = await send(
      pressClose(SLACK_INTERACTION_ACTIONS.taskComplete),
    );
    expect((outcome as { result: string }).result).toBe("task_already_closed");
    expect(called("ephemeral")).toEqual([]);
  });
});

describe("the [Start] button on a task the agent proposed", () => {
  const proposal = () => crypto.randomUUID();
  const startButton = (proposalId: string) => {
    const { blocks } = slackTaskProposalMessage({
      locale: "en",
      proposalId,
      text: "The nightly build has failed three times; I can look into it.",
    });
    const actions = blocks.find(
      (block) => (block as { type: string }).type === "actions",
    ) as { elements: { action_id: string; value: string }[] };
    return actions.elements[0];
  };

  test('the button carries action id "proposal.start", and a press of it calls the starter once for the presser', async () => {
    const proposalId = proposal();
    const button = startButton(proposalId);
    expect(button?.action_id).toBe("proposal.start");
    expect(SLACK_INTERACTION_ACTIONS.proposalStart).toBe("proposal.start");
    expect(JSON.parse(button?.value ?? "")).toEqual({ p: proposalId });

    const outcome = await send(press("proposal.start", { p: proposalId }));
    expect((outcome as { result: string }).result).toBe("proposal:started");
    expect(called("proposal_start").map((c) => c.args[0])).toEqual([
      {
        agentId: AGENT,
        workspaceId: WORKSPACE,
        slackAppId: SLACK_APP,
        appId: APP,
        teamId: TEAM,
        slackUserId: LINKED,
        channelId: CHANNEL,
        threadTs: THREAD_TS,
        messageTs: CARD_TS,
        proposalId,
      },
    ]);
    expect(called("ephemeral")).toEqual([]);
  });

  test.each([
    "proposal.begin",
    "proposal.Start",
    "proposal.start ",
    "proposal.start:1",
    "task.start",
    "task.complete",
    "turn.continue",
  ])(
    "an action id the handler does not take as [Start] (%s) never calls the starter",
    async (actionId) => {
      await send(press(actionId, { p: proposal() }));
      expect(called("proposal_start")).toEqual([]);
    },
  );

  test.each([
    ["no proposal id", { s: SESSION, r: LINK }],
    ["a proposal id that is no uuid", { p: "nightly-build" }],
    ["a session beside the proposal", { p: crypto.randomUUID(), s: SESSION }],
  ])(
    "a [Start] value with %s is ignored and calls no starter",
    async (_name, value) => {
      const outcome = await send(press("proposal.start", value));
      expect((outcome as { result: string }).result).toBe("ignored");
      expect(called("proposal_start")).toEqual([]);
    },
  );

  test.each([
    ["expired", SLACK_NOTICE_MESSAGES.en.proposalExpired],
    ["already_started", SLACK_NOTICE_MESSAGES.en.proposalAlreadyStarted],
    ["unavailable", SLACK_NOTICE_MESSAGES.en.proposalUnavailable],
  ] as const)(
    "a press the starter answers %s tells the presser alone why",
    async (result, text) => {
      proposalStart = result;
      const outcome = await send(press("proposal.start", { p: proposal() }));
      expect((outcome as { result: string }).result).toBe(`proposal:${result}`);
      const told = called("ephemeral");
      expect(told).toHaveLength(1);
      expect(JSON.stringify(told[0]?.args)).toContain(text);
      expect(JSON.stringify(told[0]?.args)).toContain(LINKED);
    },
  );

  test("a press the starter answers refused adds no line: the starter told the presser why", async () => {
    proposalStart = "refused";
    const outcome = await send(press("proposal.start", { p: proposal() }));
    expect((outcome as { result: string }).result).toBe("proposal:refused");
    expect(called("ephemeral")).toEqual([]);
  });

  test("a starter that throws reads as cannot start now, told to the presser", async () => {
    proposalStart = new Error("store down");
    const outcome = await send(press("proposal.start", { p: proposal() }));
    expect((outcome as { result: string }).result).toBe("proposal:unavailable");
    expect(JSON.stringify(called("ephemeral")[0]?.args)).toContain(
      SLACK_NOTICE_MESSAGES.en.proposalUnavailable,
    );
  });
});

describe("the [Turn off] button on a wait's line", () => {
  test("a press names the wait, the presser and the channel it came from, once", async () => {
    const waitId = crypto.randomUUID();
    const outcome = await send(press("wait.turn_off", { w: waitId }));
    expect((outcome as { result: string }).result).toBe("wait:turned_off");
    expect(called("wait_turn_off").map((c) => c.args[0])).toEqual([
      {
        agentId: AGENT,
        workspaceId: WORKSPACE,
        slackAppId: SLACK_APP,
        appId: APP,
        teamId: TEAM,
        slackUserId: LINKED,
        channelId: CHANNEL,
        messageTs: CARD_TS,
        waitId,
      },
    ]);
  });

  test.each([
    ["no wait", { t: crypto.randomUUID() }],
    ["a wait that is no uuid", { w: "the-wait" }],
    ["a session beside the wait", { w: crypto.randomUUID(), s: SESSION }],
  ])("a value with %s is ignored", async (_name, value) => {
    const outcome = await send(press("wait.turn_off", value));
    expect((outcome as { result: string }).result).toBe("ignored");
    expect(called("wait_turn_off")).toEqual([]);
  });

  test.each([
    ["turned_off", "Turned off. The agent no longer waits for this", null],
    [
      "turned_off_at_work",
      "The agent no longer waits for this, but finishes the work it is on",
      null,
    ],
    ["already_ended", "This wait has already ended", null],
    [
      "unlinked",
      "Only people with a linked Slack account can turn this off",
      "https://app.example/settings/linked-accounts",
    ],
    [
      "refused",
      "Only the person who asked can turn this off here",
      `https://app.example/agents/${AGENT}?tab=routines#watching`,
    ],
    ["unavailable", "This could not be turned off right now", null],
    [
      new Error("the database is gone"),
      "could not be turned off right now",
      null,
    ],
  ] as const)(
    "%s is told to the presser alone, with the page to go on from",
    async (result, text, link) => {
      waitTurnOff = result;
      await send(press("wait.turn_off", { w: crypto.randomUUID() }));
      const told = called("ephemeral");
      expect(told).toHaveLength(1);
      const sent = JSON.stringify(told[0]?.args);
      expect(sent).toContain(text);
      expect(sent).toContain(LINKED);
      if (link === null) expect(sent).not.toContain("https://app.example");
      else expect(sent).toContain(link);
    },
  );
});

describe("the [Turn on] button on the line of one turned off", () => {
  test("a press turns the named wait on, and nothing off, as its presser", async () => {
    const waitId = crypto.randomUUID();
    const outcome = await send(press("wait.turn_on", { w: waitId }));
    expect((outcome as { result: string }).result).toBe("wait:turned_on");
    expect(called("wait_turn_on").map((c) => c.args[0])).toEqual([
      expect.objectContaining({
        agentId: AGENT,
        slackUserId: LINKED,
        channelId: CHANNEL,
        waitId,
      }),
    ]);
    expect(called("wait_turn_off")).toEqual([]);
  });

  test.each([
    ["turned_on", "Auto-replies are on", null],
    ["not_off", "Already on, or not possible for this PR now", null],
    ["not_now", "Auto-replies on this PR cannot be turned on now", null],
    [
      "unlinked",
      "Only people with a linked Slack account can turn this on",
      "https://app.example/settings/linked-accounts",
    ],
    [
      "refused",
      "Only the person who asked can turn this on here",
      `https://app.example/agents/${AGENT}?tab=routines#watching`,
    ],
    ["unavailable", "This could not be turned on right now", null],
    [new Error("gone"), "This could not be turned on right now", null],
  ] as const)(
    "%s is told to the presser alone, with the page to go on from",
    async (result, text, link) => {
      waitTurnOn = result;
      await send(press("wait.turn_on", { w: crypto.randomUUID() }));
      const told = called("ephemeral");
      expect(told).toHaveLength(1);
      const sent = JSON.stringify(told[0]?.args);
      expect(sent).toContain(text);
      expect(sent).toContain(LINKED);
      if (link === null) expect(sent).not.toContain("https://app.example");
      else expect(sent).toContain(link);
    },
  );
});

describe("the [Block] button on a docker notice", () => {
  test("a press blocks once for the presser and has the notice redrawn", async () => {
    const outcome = await send(press("docker.block", { a: AGENT }));
    expect((outcome as { result: string }).result).toBe("docker:blocked");
    expect(called("docker_block").map((c) => c.args[0])).toEqual([
      {
        agentId: AGENT,
        workspaceId: WORKSPACE,
        teamId: TEAM,
        slackUserId: LINKED,
      },
    ]);
    expect(called("settle").map((call) => call.args[0])).toEqual([
      { channelId: CHANNEL, messageTs: CARD_TS },
    ]);
    expect(called("ephemeral")).toEqual([]);
  });

  test.each([
    ["already", SLACK_NOTICE_MESSAGES.en.dockerBlockAlready],
    ["refused", SLACK_NOTICE_MESSAGES.en.dockerBlockNoRight],
    ["unavailable", SLACK_NOTICE_MESSAGES.en.dockerBlockUnavailable],
  ] as const)(
    "a press answered %s tells the presser alone and keeps the line",
    async (result, text) => {
      dockerBlock = { result };
      await send(press("docker.block", { a: AGENT }));
      expect(called("update")).toEqual([]);
      const told = called("ephemeral");
      expect(told).toHaveLength(1);
      expect(JSON.stringify(told[0]?.args)).toContain(text);
      expect(JSON.stringify(told[0]?.args)).toContain(LINKED);
    },
  );

  test("a blocker that throws still tells the presser it did not block", async () => {
    dockerBlock = new Error("store down");
    await send(press("docker.block", { a: AGENT }));
    expect(called("update")).toEqual([]);
    expect(JSON.stringify(called("ephemeral")[0]?.args)).toContain(
      SLACK_NOTICE_MESSAGES.en.dockerBlockUnavailable,
    );
  });

  test.each([
    ["another agent", { a: crypto.randomUUID() }],
    ["no uuid", { a: "builder" }],
    ["a session beside the agent", { a: AGENT, s: SESSION }],
  ])("a value naming %s blocks nothing", async (_name, value) => {
    const outcome = await send(press("docker.block", value));
    expect((outcome as { result: string }).result).toBe("ignored");
    expect(called("docker_block")).toEqual([]);
  });
});

describe("the [Pause] button on a routine run's first line", () => {
  const pauseButton = (routineId: string) => {
    const blocks = slackRoutineRunBlocks({
      locale: "en",
      id: routineId,
      said: [],
      action: "pause",
    });
    const actions = blocks.find(
      (block) => (block as { type: string }).type === "actions",
    ) as { elements: { action_id: string; value: string }[] };
    return actions.elements[0];
  };

  test('the button carries action id "routine.pause", and a press of it calls the pauser once for the presser', async () => {
    const routineId = crypto.randomUUID();
    const button = pauseButton(routineId);
    expect(button?.action_id).toBe("routine.pause");
    expect(SLACK_INTERACTION_ACTIONS.routinePause).toBe("routine.pause");
    expect(JSON.parse(button?.value ?? "")).toEqual({ t: routineId });

    const outcome = await send(press("routine.pause", { t: routineId }));
    expect((outcome as { result: string }).result).toBe("routine:paused");
    expect(called("routine_pause").map((c) => c.args[0])).toEqual([
      {
        agentId: AGENT,
        workspaceId: WORKSPACE,
        slackAppId: SLACK_APP,
        appId: APP,
        teamId: TEAM,
        slackUserId: LINKED,
        channelId: CHANNEL,
        threadTs: THREAD_TS,
        messageTs: CARD_TS,
        routineId,
      },
    ]);
    expect(called("proposal_start")).toEqual([]);
  });

  test.each([
    "routine.Pause",
    "routine.pause ",
    "routine.pause:1",
    "routine.stop",
    "proposal.start",
    "task.cancel",
  ])(
    "an action id the handler does not take as [Pause] (%s) never calls the pauser",
    async (actionId) => {
      await send(press(actionId, { t: crypto.randomUUID() }));
      expect(called("routine_pause")).toEqual([]);
    },
  );

  test.each([
    ["no routine id", { s: SESSION, r: LINK }],
    ["a routine id that is no uuid", { t: "nightly-report" }],
    ["a session beside the routine", { t: crypto.randomUUID(), s: SESSION }],
    ["a proposal's value", { p: crypto.randomUUID() }],
  ])(
    "a [Pause] value with %s is ignored and calls no pauser",
    async (_name, value) => {
      const outcome = await send(press("routine.pause", value));
      expect((outcome as { result: string }).result).toBe("ignored");
      expect(called("routine_pause")).toEqual([]);
    },
  );

  test.each([
    ["paused", SLACK_NOTICE_MESSAGES.en.routinePaused],
    ["already_paused", SLACK_NOTICE_MESSAGES.en.routineAlreadyPaused],
    ["deleted", SLACK_NOTICE_MESSAGES.en.routineDeleted],
    ["refused", SLACK_NOTICE_MESSAGES.en.routinePauseNoRight],
    ["unavailable", SLACK_NOTICE_MESSAGES.en.routinePauseUnavailable],
  ] as const)(
    "a press the pauser answers %s tells the presser alone, once",
    async (result, text) => {
      routinePause = result;
      const outcome = await send(
        press("routine.pause", { t: crypto.randomUUID() }),
      );
      expect((outcome as { result: string }).result).toBe(`routine:${result}`);
      const told = called("ephemeral");
      expect(told).toHaveLength(1);
      expect(JSON.stringify(told[0]?.args)).toContain(text);
      expect(JSON.stringify(told[0]?.args)).toContain(LINKED);
    },
  );

  test.each([
    ["ko", "이미 끝난 회차예요"],
    ["ja", "この回はすでに終了しています"],
    ["en", "This run is already over"],
  ] as const)(
    "a press on the line of a run that is over tells the presser alone, in %s",
    async (locale, text) => {
      presserLocale = locale;
      routinePause = "run_over";
      await send(press("routine.pause", { t: crypto.randomUUID() }));
      const told = called("ephemeral");
      expect(told).toHaveLength(1);
      expect(JSON.stringify(told[0]?.args)).toContain(text);
      expect(JSON.stringify(told[0]?.args)).toContain(LINKED);
    },
  );

  test.each([
    ["paused", true],
    ["already_paused", true],
    ["deleted", false],
    ["refused", false],
    ["unavailable", false],
  ] as const)(
    "a press the pauser answers %s links the routine's page: %s",
    async (result, linked) => {
      routinePause = result;
      const routineId = crypto.randomUUID();
      await send(press("routine.pause", { t: routineId }));
      const told = JSON.stringify(called("ephemeral")[0]?.args);
      const page = `https://app.example/agents/${AGENT}/routines/${routineId}`;
      expect(told.includes(page)).toBe(linked);
    },
  );

  test("a pauser that throws reads as cannot pause now, told to the presser", async () => {
    routinePause = new Error("store down");
    const outcome = await send(
      press("routine.pause", { t: crypto.randomUUID() }),
    );
    expect((outcome as { result: string }).result).toBe("routine:unavailable");
    expect(JSON.stringify(called("ephemeral")[0]?.args)).toContain(
      SLACK_NOTICE_MESSAGES.en.routinePauseUnavailable,
    );
  });
});

describe("the [Turn back on] button on a paused look-around's line", () => {
  test('the button carries action id "routine.resume", and a press of it calls only the resumer, once, for the presser', async () => {
    const routineId = crypto.randomUUID();
    const blocks = slackRoutineRunBlocks({
      locale: "en",
      id: routineId,
      said: [],
      action: "resume",
    });
    const actions = blocks.find(
      (block) => (block as { type: string }).type === "actions",
    ) as { elements: { action_id: string; value: string; text: unknown }[] };
    const [button] = actions.elements;
    expect(button?.action_id).toBe("routine.resume");
    expect(JSON.stringify(button?.text)).toContain(
      SLACK_NOTICE_MESSAGES.en.routineResume,
    );
    expect(JSON.parse(button?.value ?? "")).toEqual({ t: routineId });

    const outcome = await send(press("routine.resume", { t: routineId }));
    expect((outcome as { result: string }).result).toBe("routine:resumed");
    expect(called("routine_resume").map((c) => c.args[0])).toEqual([
      {
        agentId: AGENT,
        workspaceId: WORKSPACE,
        slackAppId: SLACK_APP,
        appId: APP,
        teamId: TEAM,
        slackUserId: LINKED,
        channelId: CHANNEL,
        threadTs: THREAD_TS,
        messageTs: CARD_TS,
        routineId,
      },
    ]);
    expect(called("routine_pause")).toEqual([]);
  });

  test("a [Turn back on] value with no routine id is ignored and calls no resumer", async () => {
    const outcome = await send(press("routine.resume", { s: SESSION }));
    expect((outcome as { result: string }).result).toBe("ignored");
    expect(called("routine_resume")).toEqual([]);
  });

  const page = (routineId: string) =>
    `https://app.example/agents/${AGENT}/routines/${routineId}`;
  test.each([
    ["resumed", SLACK_NOTICE_MESSAGES.en.routineResumed, "page"],
    [
      "resumed_unposted",
      SLACK_NOTICE_MESSAGES.en.routineResumedUnposted,
      "page",
    ],
    ["already_on", SLACK_NOTICE_MESSAGES.en.routineAlreadyOn, "page"],
    ["deleted", SLACK_NOTICE_MESSAGES.en.routineDeleted, null],
    ["unlinked", SLACK_NOTICE_MESSAGES.en.routineResumeUnlinked, "connect"],
    ["inactive", SLACK_NOTICE_MESSAGES.en.routineResumeInactive, null],
    ["refused", SLACK_NOTICE_MESSAGES.en.routineResumeNoRight, null],
    ["unavailable", SLACK_NOTICE_MESSAGES.en.routineResumeUnavailable, null],
  ] as const)(
    "a press the resumer answers %s tells the presser alone, once, with its link",
    async (result, text, link) => {
      routineResume = result;
      const routineId = crypto.randomUUID();
      const outcome = await send(press("routine.resume", { t: routineId }));
      expect((outcome as { result: string }).result).toBe(`routine:${result}`);
      const told = called("ephemeral");
      expect(told).toHaveLength(1);
      const said = JSON.stringify(told[0]?.args);
      expect(said).toContain(text);
      expect(said).toContain(LINKED);
      expect(said.includes(page(routineId))).toBe(link === "page");
      expect(said.includes("settings/linked-accounts")).toBe(
        link === "connect",
      );
    },
  );

  test.each([
    ["ko", "unlinked", "Slack 계정을 연결한 사람만 다시 켤 수 있어요"],
    ["ja", "unlinked", "連携した人だけが再開できます"],
    ["ja", "inactive", "連携が無効なため再開できません"],
    ["ko", "inactive", "비활성이라 다시 켤 수 없어요"],
  ] as const)(
    "the refusal is told in the presser's language (%s, %s)",
    async (locale, result, text) => {
      presserLocale = locale;
      routineResume = result;
      await send(press("routine.resume", { t: crypto.randomUUID() }));
      expect(JSON.stringify(called("ephemeral")[0]?.args)).toContain(text);
    },
  );

  test("a resumer that throws reads as cannot turn it on now, told to the presser", async () => {
    routineResume = new Error("store down");
    const outcome = await send(
      press("routine.resume", { t: crypto.randomUUID() }),
    );
    expect((outcome as { result: string }).result).toBe("routine:unavailable");
    expect(JSON.stringify(called("ephemeral")[0]?.args)).toContain(
      SLACK_NOTICE_MESSAGES.en.routineResumeUnavailable,
    );
  });
});

describe("the [Stop] button on a look back's line", () => {
  const messages = SLACK_NOTICE_MESSAGES.en;

  test("a press of it stops that look back for the presser and moves no routine", async () => {
    const id = crypto.randomUUID();
    const outcome = await send(press("follow_up.stop", { t: id }));
    expect((outcome as { result: string }).result).toBe("routine:stopped");
    expect(called("look_back_stop").map((c) => c.args[0])).toEqual([
      {
        agentId: AGENT,
        workspaceId: WORKSPACE,
        slackAppId: SLACK_APP,
        appId: APP,
        teamId: TEAM,
        slackUserId: LINKED,
        channelId: CHANNEL,
        threadTs: THREAD_TS,
        messageTs: CARD_TS,
        routineId: id,
      },
    ]);
    expect(called("routine_pause")).toEqual([]);
    expect(called("routine_resume")).toEqual([]);
  });

  test.each([
    ["stopped", messages.followUpStopped, false],
    ["refused", messages.followUpStopRefused, false],
    ["unlinked", messages.followUpStopUnlinked, true],
    ["unavailable", messages.followUpStopUnavailable, false],
  ] as const)(
    "a press answered %s tells the presser alone, with no routine's page",
    async (result, text, connects) => {
      lookBackStop = result;
      const id = crypto.randomUUID();
      await send(press("follow_up.stop", { t: id }));
      const told = called("ephemeral");
      expect(told).toHaveLength(1);
      const said = JSON.stringify(told[0]?.args);
      expect(said).toContain(text);
      expect(said).toContain(LINKED);
      expect(said).not.toContain(id);
      expect(said.includes("settings/linked-accounts")).toBe(connects);
    },
  );
});

describe("the [Start] button on a routine draft the agent proposed", () => {
  const proposal = () => crypto.randomUUID();
  const startButton = (proposalId: string) => {
    const { blocks } = slackRoutineProposalMessage({
      locale: "en",
      proposalId,
      text: "I can post this every Monday.",
      draft: {
        name: "Weekly CI report",
        instructions: "Sum up last week's failed CI runs.",
        schedule: {
          kind: "weekly",
          days: [1],
          time: "09:00" as RoutineLocalTime,
        },
        timeZone: "Asia/Seoul",
        nextRunAt: Date.UTC(2026, 11, 21, 0, 0),
        threadTs: null,
        counts: { on: 0, runsWithinDay: 0 },
        runTokenMax: null,
      },
    });
    const actions = blocks.find(
      (block) => (block as { type: string }).type === "actions",
    ) as { elements: { action_id: string; value: string }[] };
    return actions.elements[0];
  };

  test('the button carries action id "routine_proposal.start", and a press of it calls the routine starter once, never the task one', async () => {
    const proposalId = proposal();
    const button = startButton(proposalId);
    expect(button?.action_id).toBe("routine_proposal.start");
    expect(JSON.parse(button?.value ?? "")).toEqual({ p: proposalId });

    const outcome = await send(
      press("routine_proposal.start", { p: proposalId }),
    );
    expect((outcome as { result: string }).result).toBe("proposal:started");
    expect(called("routine_proposal_start").map((c) => c.args[0])).toEqual([
      {
        agentId: AGENT,
        workspaceId: WORKSPACE,
        slackAppId: SLACK_APP,
        appId: APP,
        teamId: TEAM,
        slackUserId: LINKED,
        channelId: CHANNEL,
        threadTs: THREAD_TS,
        messageTs: CARD_TS,
        proposalId,
      },
    ]);
    expect(called("proposal_start")).toEqual([]);
    expect(called("ephemeral")).toEqual([]);
  });

  test("a task proposal's [Start] never calls the routine starter", async () => {
    await send(press("proposal.start", { p: proposal() }));
    expect(called("proposal_start")).toHaveLength(1);
    expect(called("routine_proposal_start")).toEqual([]);
  });

  test.each([
    ["expired", SLACK_NOTICE_MESSAGES.en.proposalExpired],
    ["already_started", SLACK_NOTICE_MESSAGES.en.routineProposalAlreadyStarted],
    ["refused", SLACK_NOTICE_MESSAGES.en.routineProposalNoRight],
    [
      "sharing_unconfirmed",
      SLACK_NOTICE_MESSAGES.en.routineProposalSharingUnconfirmed,
    ],
    ["unavailable", SLACK_NOTICE_MESSAGES.en.proposalUnavailable],
  ] as const)(
    "a press the routine starter answers %s tells the presser alone, once",
    async (result, text) => {
      routineProposalStart = result;
      const outcome = await send(
        press("routine_proposal.start", { p: proposal() }),
      );
      expect((outcome as { result: string }).result).toBe(`proposal:${result}`);
      const told = called("ephemeral");
      expect(told).toHaveLength(1);
      expect(JSON.stringify(told[0]?.args)).toContain(text);
      expect(JSON.stringify(told[0]?.args)).toContain(LINKED);
    },
  );

  test("a routine starter that throws reads as cannot start now, told to the presser", async () => {
    routineProposalStart = new Error("store down");
    const outcome = await send(
      press("routine_proposal.start", { p: proposal() }),
    );
    expect((outcome as { result: string }).result).toBe("proposal:unavailable");
    expect(JSON.stringify(called("ephemeral")[0]?.args)).toContain(
      SLACK_NOTICE_MESSAGES.en.proposalUnavailable,
    );
  });

  test("with no routine starter wired a press starts nothing and says it cannot start now", async () => {
    const body = press("routine_proposal.start", { p: proposal() });
    const unwired = deps();
    delete unwired.routineProposals;
    await createSlackInteractionService(unwired).receive({
      agentId: AGENT,
      rawBody: new TextEncoder().encode(body),
      ...signed(body),
    });
    await drain();
    expect(results.at(-1)).toBe("proposal:unavailable");
    expect(called("proposal_start")).toEqual([]);
    expect(JSON.stringify(called("ephemeral")[0]?.args)).toContain(
      SLACK_NOTICE_MESSAGES.en.proposalUnavailable,
    );
  });

  test.each([
    ["no proposal id", { t: crypto.randomUUID() }],
    ["a proposal id that is no uuid", { p: "weekly" }],
  ])(
    "a routine draft's [Start] value with %s is ignored and calls no starter",
    async (_name, value) => {
      const outcome = await send(press("routine_proposal.start", value));
      expect((outcome as { result: string }).result).toBe("ignored");
      expect(called("routine_proposal_start")).toEqual([]);
    },
  );
});

// 94S-2538: a close button's value names its session and its thread's link;
// a press whose value is not of the message pressed closes nothing, and the
// session is judged at its own channel's ceiling.
describe("a close button's value against the message pressed", () => {
  const onA = { channel: CHANNEL, thread: THREAD_TS };
  const onLocked = { channel: LOCKED_CHANNEL, thread: LOCKED_THREAD };
  const refusedAs = (reason: string) =>
    recorded
      .filter((entry) => entry.decision.reason_code === reason)
      .map((entry) => ({
        action: entry.request.action,
        session: entry.request.resource.id,
        outcome: entry.decision.outcome,
      }));

  beforeEach(() => {
    realTaskClose = true;
  });

  test.each([
    [
      "another channel's session with this message's link",
      LOCKED_SESSION,
      LINK,
    ],
    ["another channel's session and link", LOCKED_SESSION, LOCKED_LINK],
    ["this session with another session's link", SESSION, LOCKED_LINK],
    ["a link that is no id", SESSION, "link-1"],
  ] as const)(
    "%s closes nothing, is kept as a surface_mismatch deny and told to the presser alone",
    async (_, s, r) => {
      const outcome = await send(
        press(SLACK_INTERACTION_ACTIONS.taskComplete, { s, r }, LINKED, onA),
      );
      expect((outcome as { result: string }).result).toBe(
        "refused:surface_mismatch",
      );
      expect(called("store_close")).toEqual([]);
      expect(refusedAs("surface_mismatch")).toEqual([
        { action: "session.submit", session: s, outcome: "deny" },
      ]);
      const told = called("ephemeral");
      expect(told).toHaveLength(1);
      expect(JSON.stringify(told[0]?.args)).toContain(
        SLACK_NOTICE_MESSAGES.en.pressMismatch,
      );
      expect(JSON.stringify(told[0]?.args)).toContain(LINKED);
    },
  );

  test("its own value pressed in another thread of the channel, or for a session with no thread, closes nothing", async () => {
    const elsewhere = { channel: CHANNEL, thread: "1761300000.000900" };
    expect(
      (
        (await send(
          press(
            SLACK_INTERACTION_ACTIONS.taskCancel,
            { s: SESSION, r: LINK },
            LINKED,
            elsewhere,
          ),
        )) as { result: string }
      ).result,
    ).toBe("refused:surface_mismatch");
    delete progressLinks[SESSION];
    expect(
      (
        (await send(
          press(
            SLACK_INTERACTION_ACTIONS.taskCancel,
            { s: SESSION, r: LINK },
            LINKED,
            onA,
          ),
        )) as { result: string }
      ).result,
    ).toBe("refused:surface_mismatch");
    expect(called("store_close")).toEqual([]);
  });

  test.each([
    ["another channel, the same thread", { channelId: "C0ELSEWHERE" }],
    ["another agent", { agentId: crypto.randomUUID() }],
  ] as const)(
    "its own value pressed where its link is of %s closes nothing",
    async (_, apart) => {
      progressLinks[SESSION] = {
        ...(progressLinks[SESSION] as SurfaceProgressLink),
        ...apart,
      };
      const outcome = await send(
        press(
          SLACK_INTERACTION_ACTIONS.taskComplete,
          { s: SESSION, r: LINK },
          LINKED,
          onA,
        ),
      );
      expect((outcome as { result: string }).result).toBe(
        "refused:surface_mismatch",
      );
      expect(called("store_close")).toEqual([]);
    },
  );

  test("on its own message, a task whose channel may submit but not control is not closed", async () => {
    const outcome = await send(
      press(
        SLACK_INTERACTION_ACTIONS.taskComplete,
        { s: LOCKED_SESSION, r: LOCKED_LINK },
        LINKED,
        onLocked,
      ),
    );
    expect((outcome as { result: string }).result).toBe(
      "refused:not_permitted",
    );
    expect(called("store_close")).toEqual([]);
    // Let in as a message typed there would be, then refused the close.
    expect(
      recorded.map((entry) => [
        entry.request.action,
        entry.decision.reason_code,
      ]),
    ).toEqual([
      ["session.submit", "ok"],
      ["session.control", "surface_ceiling"],
    ]);
    expect(JSON.stringify(called("ephemeral")[0]?.args)).toContain(
      SLACK_NOTICE_MESSAGES.en.taskCloseNotPermitted,
    );
  });

  test("on its own message, a task whose channel may control it closes as before", async () => {
    const outcome = await send(
      press(
        SLACK_INTERACTION_ACTIONS.taskComplete,
        { s: SESSION, r: LINK },
        LINKED,
        onA,
      ),
    );
    expect((outcome as { result: string }).result).toBe("task_closing");
    const [closed] = called("store_close");
    expect(closed?.args[0]).toMatchObject({
      sessionId: SESSION,
      reason: "completed",
    });
    expect(refusedAs("surface_mismatch")).toEqual([]);
    expect(called("ephemeral")).toEqual([]);
  });
});

// 94S-2543: a card's buttons and forms name their session and request; a
// press whose value is not of the card pressed decides nothing, and the
// request is judged at the channel of the link the card went out on, a
// mirror link's own when it went out there.
describe("a card's value against the message pressed", () => {
  const NARROW_SESSION = "019a0000-0000-7000-8000-0000000000ab";
  const NARROW_LINK = "019a0000-0000-7000-8000-0000000000b3";
  const MIRROR_LINK = "019a0000-0000-7000-8000-0000000000b4";
  const onA = { channel: CHANNEL, thread: THREAD_TS };
  const onNarrow = { channel: NARROW_CHANNEL, thread: NARROW_THREAD };
  const linkOf = (
    id: string,
    channelId: string,
    threadId: string,
  ): SurfaceProgressLink => ({ id, agentId: AGENT, channelId, threadId });
  // SESSION's card also went out on a mirror link in `channelId`.
  const mirrorInto = (channelId: string) =>
    postedCards.push({
      sessionId: SESSION,
      channelId,
      slackTs: CARD_TS,
      link: linkOf(MIRROR_LINK, channelId, ""),
    });

  beforeEach(() => {
    postedCards.push({
      sessionId: NARROW_SESSION,
      channelId: NARROW_CHANNEL,
      slackTs: CARD_TS,
      link: linkOf(NARROW_LINK, NARROW_CHANNEL, NARROW_THREAD),
    });
    // Every request is open: a press let through decides.
    listed = [
      { request_id: "toolu_1", kind: "permission" },
      { request_id: "q_1", kind: "question", questions: [question] },
    ];
  });

  const kept = () =>
    recorded.map((entry) => ({
      action: entry.request.action,
      session: entry.request.resource.id,
      channel: (entry.request.subject as { surface?: { channel_id?: string } })
        .surface?.channel_id,
      outcome: entry.decision.outcome,
      reason: entry.decision.reason_code,
    }));
  // Whatever a press would change: an answer, a turn, a card.
  const changed = () =>
    calls.filter((call) =>
      ["answer", "continue", "start_fresh", "update"].includes(call.method),
    );
  const toldEarlier = () => {
    const told = JSON.stringify(called("ephemeral")[0]?.args);
    expect(called("ephemeral")).toHaveLength(1);
    expect(told).toContain(SLACK_NOTICE_MESSAGES.en.pressEarlierCard);
    expect(told).not.toContain(SLACK_NOTICE_MESSAGES.en.pressMismatch);
  };
  // The outbox holds SESSION's card but cannot tie it to the message.
  const earlierCard = () => {
    (postedCards[0] as (typeof postedCards)[number]).link = "earlier";
  };
  const toldMismatch = () => {
    const told = called("ephemeral");
    expect(told).toHaveLength(1);
    expect(JSON.stringify(told[0]?.args)).toContain(
      SLACK_NOTICE_MESSAGES.en.pressMismatch,
    );
    expect(JSON.stringify(told[0]?.args)).toContain(LINKED);
  };

  // [name, action id, request, action judged, result when let through]
  const BUTTONS = [
    [
      "permission.allow",
      SLACK_INTERACTION_ACTIONS.permissionAllow,
      "toolu_1",
      "session.approve",
      "answered",
    ],
    [
      "permission.allow_session",
      SLACK_INTERACTION_ACTIONS.permissionAllowSession,
      "toolu_1",
      "session.approve",
      "answered",
    ],
    [
      "permission.allow_choice",
      `${SLACK_INTERACTION_ACTIONS.permissionAllowChoice}:1`,
      "toolu_1",
      "session.approve",
      "answered",
    ],
    [
      "permission.deny",
      SLACK_INTERACTION_ACTIONS.permissionDeny,
      "toolu_1",
      "session.approve",
      "answered",
    ],
    [
      "question.option",
      `${SLACK_INTERACTION_ACTIONS.questionOption}:1`,
      "q_1",
      "session.approve",
      "answered",
    ],
    [
      "turn.continue",
      SLACK_INTERACTION_ACTIONS.turnContinue,
      "3",
      "session.submit",
      "continued",
    ],
    [
      "turn.start_fresh",
      SLACK_INTERACTION_ACTIONS.turnStartFresh,
      "3",
      "session.submit",
      "told:startFreshGoneOn",
    ],
  ] as const;
  const pressValue = (actionId: string, s: string, r: string) =>
    actionId.startsWith(SLACK_INTERACTION_ACTIONS.questionOption)
      ? { s, r, o: "1" }
      : { s, r };

  describe.each(BUTTONS)("%s", (_, actionId, r, action, result) => {
    test("its own card an earlier version posted, or whose post never came back, decides nothing and says so apart from a mismatch", async () => {
      earlierCard();
      const outcome = await send(
        press(actionId, pressValue(actionId, SESSION, r), LINKED, onA),
      );
      expect((outcome as { result: string }).result).toBe(
        "refused:surface_mismatch",
      );
      expect(changed()).toEqual([]);
      expect(kept()).toEqual([
        {
          action,
          session: SESSION,
          channel: CHANNEL,
          outcome: "deny",
          reason: "surface_mismatch",
        },
      ]);
      toldEarlier();
    });

    test("another channel's session and its request, on this card, decide nothing, kept as a surface_mismatch deny and told to the presser alone", async () => {
      const outcome = await send(
        press(actionId, pressValue(actionId, NARROW_SESSION, r), LINKED, onA),
      );
      expect((outcome as { result: string }).result).toBe(
        "refused:surface_mismatch",
      );
      expect(changed()).toEqual([]);
      expect(kept()).toEqual([
        {
          action,
          session: NARROW_SESSION,
          channel: CHANNEL,
          outcome: "deny",
          reason: "surface_mismatch",
        },
      ]);
      toldMismatch();
    });

    test("its own value on its own card decides as before, judged at the card's channel", async () => {
      const outcome = await send(
        press(actionId, pressValue(actionId, SESSION, r), LINKED, onA),
      );
      expect((outcome as { result: string }).result).toBe(result);
      expect(kept()[0]).toMatchObject({
        action,
        session: SESSION,
        channel: CHANNEL,
        outcome: "allow",
      });
      expect(kept().map((entry) => entry.reason)).not.toContain(
        "surface_mismatch",
      );
    });

    test("its own card in a channel whose ceiling leaves the action out decides nothing", async () => {
      const outcome = await send(
        press(
          actionId,
          pressValue(actionId, NARROW_SESSION, r),
          LINKED,
          onNarrow,
        ),
      );
      expect((outcome as { result: string }).result).toBe(
        "refused:surface_ceiling",
      );
      expect(changed()).toEqual([]);
      expect(kept()).toEqual([
        {
          action,
          session: NARROW_SESSION,
          channel: NARROW_CHANNEL,
          outcome: "deny",
          reason: "surface_ceiling",
        },
      ]);
    });

    test("a card mirrored into a narrower channel is judged there, not at the session's own channel", async () => {
      mirrorInto(NARROW_CHANNEL);
      const outcome = await send(
        press(actionId, pressValue(actionId, SESSION, r), LINKED, {
          channel: NARROW_CHANNEL,
          thread: CARD_TS,
        }),
      );
      expect((outcome as { result: string }).result).toBe(
        "refused:surface_ceiling",
      );
      expect(changed()).toEqual([]);
      expect(kept()[0]).toMatchObject({
        session: SESSION,
        channel: NARROW_CHANNEL,
        reason: "surface_ceiling",
      });
    });

    test("a card mirrored into a channel that allows the action decides there", async () => {
      mirrorInto(LOCKED_CHANNEL);
      const outcome = await send(
        press(actionId, pressValue(actionId, SESSION, r), LINKED, {
          channel: LOCKED_CHANNEL,
          thread: CARD_TS,
        }),
      );
      expect((outcome as { result: string }).result).toBe(result);
      expect(kept()[0]).toMatchObject({
        session: SESSION,
        channel: LOCKED_CHANNEL,
        outcome: "allow",
      });
    });

    test.each([
      ["of another channel", { channelId: "C0ELSEWHERE" }],
      ["of another agent", { agentId: crypto.randomUUID() }],
    ] as const)(
      "its own value on a card whose link is %s decides nothing",
      async (_, apart) => {
        const own = postedCards[0] as (typeof postedCards)[number];
        own.link = { ...(own.link as SurfaceProgressLink), ...apart };
        const outcome = await send(
          press(actionId, pressValue(actionId, SESSION, r), LINKED, onA),
        );
        expect((outcome as { result: string }).result).toBe(
          "refused:surface_mismatch",
        );
        expect(changed()).toEqual([]);
      },
    );
  });

  test.each([
    [
      "another permission request",
      { kind: "prompt", requestId: "toolu_1" },
      SLACK_INTERACTION_ACTIONS.permissionAllow,
      "toolu_2",
    ],
    [
      "another turn",
      { kind: "turn", turnId: 3 },
      SLACK_INTERACTION_ACTIONS.turnContinue,
      "4",
    ],
    [
      "a turn, as a permission card",
      { kind: "prompt", requestId: "3" },
      SLACK_INTERACTION_ACTIONS.turnStartFresh,
      "3",
    ],
  ] as const)(
    "this session's card pressed for %s decides nothing",
    async (_, card, actionId, r) => {
      (postedCards[0] as (typeof postedCards)[number]).card = card;
      const outcome = await send(
        press(actionId, { s: SESSION, r }, LINKED, onA),
      );
      expect((outcome as { result: string }).result).toBe(
        "refused:surface_mismatch",
      );
      expect(changed()).toEqual([]);
    },
  );

  test("a button no card has is ignored before any card is read", async () => {
    const outcome = await send(
      press("permission.unknown", { s: NARROW_SESSION, r: "toolu_1" }),
    );
    expect((outcome as { result: string }).result).toBe("ignored");
    expect(recorded).toEqual([]);
  });

  describe.each([
    ["question.open", SLACK_INTERACTION_ACTIONS.questionOpen, "q_1"],
  ] as const)("the %s form", (_, actionId, r) => {
    test("opened with another channel's session and its request shows nothing of it", async () => {
      await send(press(actionId, { s: NARROW_SESSION, r }, LINKED, onA));
      expect(results.at(-1)).toBe("refused:surface_mismatch");
      const shown = JSON.stringify(called("viewUpdate")[0]?.args[1]);
      expect(shown).not.toContain("private_metadata");
      expect(shown).not.toContain("Which database?");
      expect(kept()).toEqual([
        {
          action: "session.approve",
          session: NARROW_SESSION,
          channel: CHANNEL,
          outcome: "deny",
          reason: "surface_mismatch",
        },
      ]);
      toldMismatch();
    });

    test("opened from a card mirrored into a narrower channel is judged there", async () => {
      mirrorInto(NARROW_CHANNEL);
      await send(
        press(actionId, { s: SESSION, r }, LINKED, {
          channel: NARROW_CHANNEL,
          thread: CARD_TS,
        }),
      );
      expect(results.at(-1)).toBe("refused:surface_ceiling");
      expect(kept()[0]).toMatchObject({ channel: NARROW_CHANNEL });
    });

    test("opened from its own card an earlier version posted shows nothing and says so", async () => {
      earlierCard();
      await send(press(actionId, { s: SESSION, r }, LINKED, onA));
      expect(results.at(-1)).toBe("refused:surface_mismatch");
      expect(JSON.stringify(called("viewUpdate")[0]?.args[1])).not.toContain(
        "private_metadata",
      );
      toldEarlier();
    });

    test("opened from its own card fills the form as before", async () => {
      await send(press(actionId, { s: SESSION, r }, LINKED, onA));
      expect(results.at(-1)).toBe("view_filled");
      expect(kept()[0]).toMatchObject({ channel: CHANNEL, outcome: "allow" });
    });
  });

  const submitted = (
    callbackId: string,
    metadata: { s: string; r: string; c: string; m: string; t: string },
    values: Record<string, Record<string, unknown>> = {
      "q0.text": { v: { value: "MySQL" } },
    },
  ) =>
    submission({
      callback_id: callbackId,
      private_metadata: JSON.stringify(metadata),
      state: { values },
    });
  const own = { s: SESSION, r: "q_1", c: CHANNEL, m: CARD_TS, t: THREAD_TS };

  test.each([
    ["another channel's session and its request", { s: NARROW_SESSION }],
    ["another message of the channel", { m: "1761300000.000999" }],
    [
      "another channel's card",
      { c: NARROW_CHANNEL, m: CARD_TS, t: NARROW_THREAD },
    ],
    ["another request of the session", { r: "q_2" }],
  ] as const)(
    "a submitted form whose metadata names %s answers nothing and closes",
    async (_, apart) => {
      for (const callbackId of [SLACK_QUESTION_VIEW_CALLBACK]) {
        (postedCards[0] as (typeof postedCards)[number]).card = {
          kind: "prompt",
          requestId: "q_1",
        };
        recorded = [];
        const outcome = await send(submitted(callbackId, { ...own, ...apart }));
        expect(outcome).toEqual({
          kind: "ok",
          body: { response_action: "clear" },
          result: "refused:surface_mismatch",
        });
        expect(kept()).toEqual([
          expect.objectContaining({ reason: "surface_mismatch" }),
        ]);
      }
      expect(changed()).toEqual([]);
    },
  );

  test("a form opened from its own card and then submitted naming another card answers nothing", async () => {
    await send(
      press(SLACK_INTERACTION_ACTIONS.questionOpen, { s: SESSION, r: "q_1" }),
    );
    expect(results.at(-1)).toBe("view_filled");
    const filled = called("viewUpdate")[0]?.args[1] as {
      view: { private_metadata: string };
    };
    const opened = noteOf(filled.view);
    // The same form's metadata naming another channel's session on this
    // card: no card of that session.
    const swapped = await send(
      submitted(SLACK_QUESTION_VIEW_CALLBACK, { ...opened, s: NARROW_SESSION }),
    );
    expect((swapped as { result: string }).result).toBe(
      "refused:surface_mismatch",
    );
    // Naming that session's own card instead: judged as a press there.
    const moved = await send(
      submitted(SLACK_QUESTION_VIEW_CALLBACK, {
        ...opened,
        s: NARROW_SESSION,
        c: NARROW_CHANNEL,
        t: NARROW_THREAD,
      }),
    );
    expect((moved as { result: string }).result).toBe(
      "refused:surface_ceiling",
    );
    expect(called("answer")).toEqual([]);
  });

  // A form whose metadata names another real card is judged as a press of
  // that card would be: its row, its link's channel, the submitter's rights.
  test.each([
    ["in a channel whose ceiling leaves approve out", "narrow"],
    ["whose request is already answered", "answered"],
    ["in a channel that allows approve", "allowed"],
  ] as const)(
    "a form opened from its own card and submitted naming another card %s ends as a press of that card",
    async (_, target) => {
      const card =
        target === "narrow"
          ? { s: NARROW_SESSION, c: NARROW_CHANNEL, t: NARROW_THREAD }
          : { s: SESSION, c: LOCKED_CHANNEL, t: CARD_TS };
      if (target !== "narrow") mirrorInto(LOCKED_CHANNEL);
      const settle = () => {
        if (target !== "answered") return;
        listed = [];
        outcome = { state: "answered", kind: "question" } as never;
      };
      const reset = () => {
        calls = [];
        recorded = [];
        results = [];
        deferred = [];
      };
      await send(
        press(SLACK_INTERACTION_ACTIONS.questionOpen, { s: SESSION, r: "q_1" }),
      );
      const opened = noteOf(
        (
          called("viewUpdate")[0]?.args[1] as {
            view: { private_metadata: string };
          }
        ).view,
      );
      settle();
      reset();
      const swapped = (await send(
        submitted(SLACK_QUESTION_VIEW_CALLBACK, { ...opened, ...card }),
      )) as { result: string };
      const swappedKept = kept();
      reset();
      const direct = (await send(
        press(
          `${SLACK_INTERACTION_ACTIONS.questionOption}:0`,
          { s: card.s, r: "q_1", o: "0" },
          LINKED,
          { channel: card.c, thread: card.t },
        ),
      )) as { result: string };
      expect(swapped.result).toBe(
        {
          narrow: "refused:surface_ceiling",
          answered: "already",
          allowed: "answered",
        }[target],
      );
      expect(swapped.result).toBe(direct.result);
      expect(swappedKept[0]).toEqual(kept()[0]);
    },
  );

  test("a submitted form of its own card an earlier version posted answers nothing and says so", async () => {
    earlierCard();
    const outcome = await send(submitted(SLACK_QUESTION_VIEW_CALLBACK, own));
    expect((outcome as { result: string }).result).toBe(
      "refused:surface_mismatch",
    );
    expect(called("answer")).toEqual([]);
    toldEarlier();
  });

  test("a submitted form of its own card in a channel whose ceiling leaves approve out answers nothing", async () => {
    const outcome = await send(
      submitted(SLACK_QUESTION_VIEW_CALLBACK, {
        s: NARROW_SESSION,
        r: "q_1",
        c: NARROW_CHANNEL,
        m: CARD_TS,
        t: NARROW_THREAD,
      }),
    );
    expect((outcome as { result: string }).result).toBe(
      "refused:surface_ceiling",
    );
    expect(called("answer")).toEqual([]);
  });

  test("a submitted form of a card mirrored into a channel that allows approve answers there", async () => {
    mirrorInto(LOCKED_CHANNEL);
    const outcome = await send(
      submitted(SLACK_QUESTION_VIEW_CALLBACK, {
        ...own,
        c: LOCKED_CHANNEL,
        t: CARD_TS,
      }),
    );
    expect((outcome as { result: string }).result).toBe("answered");
    expect(kept()[0]).toMatchObject({
      channel: LOCKED_CHANNEL,
      outcome: "allow",
    });
  });
});

// The MCP account question its requester alone sees: Slack names a press on
// it by its container, with no message; the value names the stored question.
describe("a press on the MCP account question, as Slack sends it", () => {
  let askId: string;
  let ask: McpAccountAskForPress;
  let chosen: unknown[];
  /** What was done, in order: the card changed, then the choice carried out. */
  let after: unknown[];

  beforeEach(() => {
    askId = crypto.randomUUID();
    ask = {
      workspaceId: parseWorkspaceId(WORKSPACE),
      agentId: parseAgentId(AGENT),
      serverName: "Linear",
      requesterUserId: parseUserId(USER),
      requesterSlackUserId: LINKED,
      slack: { teamId: TEAM, channelId: CHANNEL, threadTs: THREAD_TS },
      offered: ["allow", "review", "decline"],
      turnRequesterUserId: parseUserId(USER),
      standing: "open",
    };
    chosen = [];
    after = [];
  });

  const mcpAsks: NonNullable<SlackInteractionDeps["mcpAsks"]> = {
    store: {
      forPress: async (id) => (id === askId ? ask : null),
      choose: async (input) => {
        chosen.push(input);
        ask = { ...ask, standing: "chosen" };
        return true;
      },
    },
    carryOut: async (id) => {
      after.push(["carryOut", id]);
    },
  };
  const answerPress: NonNullable<SlackInteractionDeps["answerPress"]> = async (
    url,
    body,
  ) => {
    after.push([url, body]);
  };

  function alone(
    actionId: string,
    value: unknown,
    user = LINKED,
    container: Record<string, unknown> = {},
  ) {
    return form({
      type: "block_actions",
      api_app_id: APP,
      team: { id: TEAM, domain: "ops" },
      user: { id: user, username: "someone", team_id: TEAM },
      channel: { id: CHANNEL, name: "ops" },
      container: {
        type: "message",
        message_ts: CARD_TS,
        channel_id: CHANNEL,
        is_ephemeral: true,
        thread_ts: THREAD_TS,
        ...container,
      },
      trigger_id: "trigger-1",
      response_url: "https://hooks.slack.com/actions/T0OPS/1/x",
      actions: [
        {
          action_id: actionId,
          block_id: "b0",
          type: "button",
          value: typeof value === "string" ? value : JSON.stringify(value),
          action_ts: "1761300001.000100",
        },
      ],
    });
  }

  async function sendAlone(
    body: string,
    more: Partial<SlackInteractionDeps> = { mcpAsks, answerPress },
  ) {
    const outcome = await createSlackInteractionService({
      ...deps(),
      ...more,
    }).receive({
      agentId: AGENT,
      rawBody: new TextEncoder().encode(body),
      ...signed(body),
    });
    await drain();
    return outcome.kind === "ok" && outcome.result === "accepted"
      ? { ...outcome, result: results.at(-1) ?? "accepted" }
      : outcome;
  }

  test.each([
    // A button only an earlier release's card has.
    [SLACK_INTERACTION_ACTIONS.mcpAskAllow, "allow", "taken"],
    [SLACK_INTERACTION_ACTIONS.mcpAskReview, "review", "taken"],
    [SLACK_INTERACTION_ACTIONS.mcpAskDecline, "decline", "declined"],
  ] as const)(
    "the requester's press of %s leaves one line in the card's place, then does it",
    async (actionId, choice, word) => {
      const outcome = await sendAlone(alone(actionId, { a: askId, c: choice }));
      expect(outcome).toEqual({
        kind: "ok",
        body: { ok: true },
        result: "mcp_ask:chosen",
      });
      expect(chosen).toEqual([{ id: askId, choice }]);
      const text = slackOwnAccountText("en", word, {
        name: `<@${LINKED}>`,
        server: "Linear",
      });
      expect(after).toEqual([
        [
          "https://hooks.slack.com/actions/T0OPS/1/x",
          {
            replace_original: true,
            response_type: "ephemeral",
            text,
            blocks: [
              {
                type: "context",
                elements: [
                  { type: "mrkdwn", text: `✅ ${text}`, verbatim: true },
                ],
              },
            ],
          },
        ],
        ["carryOut", askId],
      ]);
      expect(called("ephemeral")).toEqual([]);
    },
  );

  test.each([
    [
      SLACK_INTERACTION_ACTIONS.mcpAskReview,
      "review",
      "Your Linear account is used in this channel. You see each answer before it is posted.",
    ],
    [
      SLACK_INTERACTION_ACTIONS.mcpAskDecline,
      "decline",
      "Your Linear account is not used in this channel. To use it, ask in a new message in another channel.",
    ],
  ] as const)(
    "after %s in a code channel, the line speaks of the channel",
    async (actionId, choice, text) => {
      await sendAlone(
        alone(
          actionId,
          { a: askId, c: choice },
          LINKED,
          // Slack names no thread for what is posted in the channel itself.
          { thread_ts: undefined },
        ),
        {
          mcpAsks,
          answerPress,
          codeChannels: { isOpen: async () => true } as unknown as NonNullable<
            SlackInteractionDeps["codeChannels"]
          >,
        },
      );
      expect(after[0]).toMatchObject([expect.any(String), { text }]);
    },
  );

  test("a card Slack will not change is told beside, and the choice is still done", async () => {
    await sendAlone(
      alone(SLACK_INTERACTION_ACTIONS.mcpAskAllow, { a: askId, c: "allow" }),
      {
        mcpAsks,
        answerPress: async () => {
          throw new Error("expired_url");
        },
      },
    );
    expect(called("ephemeral")).toHaveLength(1);
    expect(after).toEqual([["carryOut", askId]]);
  });

  test("a choice that could not be done yet is still taken: the next pass does it", async () => {
    const outcome = await sendAlone(
      alone(SLACK_INTERACTION_ACTIONS.mcpAskAllow, { a: askId, c: "allow" }),
      {
        answerPress,
        mcpAsks: {
          ...mcpAsks,
          carryOut: async () => {
            throw new Error("slack is down");
          },
        },
      },
    );
    expect((outcome as { result: string }).result).toBe("mcp_ask:chosen");
    expect(called("ephemeral")).toEqual([]);
  });

  test.each([
    [SLACK_INTERACTION_ACTIONS.mcpAskAllow, "allow"],
    [SLACK_INTERACTION_ACTIONS.mcpAskReview, "review"],
    [SLACK_INTERACTION_ACTIONS.mcpAskDecline, "decline"],
  ] as const)(
    "a teammate's press of %s with the requester's value is refused and told to them alone",
    async (actionId, choice) => {
      const teammate: SlackInteractionDeps["links"] = {
        async resolveLinkedSubject(ref) {
          const subject = await deps().links.resolveLinkedSubject({
            ...ref,
            externalUserId: LINKED,
          });
          return subject.status === "linked" && ref.externalUserId === STRANGER
            ? { ...subject, userId: OTHER_USER }
            : subject;
        },
      };
      const outcome = await sendAlone(
        alone(actionId, { a: askId, c: choice }, STRANGER),
        { mcpAsks, answerPress, links: teammate },
      );
      expect((outcome as { result: string }).result).toBe(
        "mcp_ask:not_requester",
      );
      expect([...chosen, ...after]).toEqual([]);
      const told = called("ephemeral");
      expect(told).toHaveLength(1);
      expect(told[0]?.args[1]).toMatchObject({
        channelId: CHANNEL,
        userId: STRANGER,
        threadTs: THREAD_TS,
      });
      expect(JSON.stringify(told[0]?.args)).toContain(
        SLACK_NOTICE_MESSAGES.en.mcpAskNotYours,
      );
    },
  );

  test.each([
    [
      "a choice the card did not offer",
      { a: "ask", c: "allow" },
      "mcpAskChanged",
    ],
    ["a question no one asked", { a: "other", c: "review" }, "mcpAskChanged"],
    [
      "a field beside the two",
      { a: "ask", c: "review", s: "x" },
      "mcpAskChanged",
    ],
  ] as const)(
    "a value changed to %s is refused and told",
    async (_name, raw, notice) => {
      ask = { ...ask, offered: ["review", "decline"] };
      const value = {
        ...raw,
        a: raw.a === "ask" ? askId : crypto.randomUUID(),
      };
      const outcome = await sendAlone(
        alone(SLACK_INTERACTION_ACTIONS.mcpAskAllow, value),
      );
      expect((outcome as { result: string }).result).toBe("mcp_ask:changed");
      expect(chosen).toEqual([]);
      expect(JSON.stringify(called("ephemeral")[0]?.args)).toContain(
        SLACK_NOTICE_MESSAGES.en[notice],
      );
    },
  );

  test.each([
    ["chosen", "mcp_ask:already", "mcpAskAlreadyChosen"],
    ["expired", "mcp_ask:expired", "mcpAskExpired"],
  ] as const)(
    "a question %s before the press takes nothing and says so",
    async (standing, result, notice) => {
      ask = { ...ask, standing };
      const outcome = await sendAlone(
        alone(SLACK_INTERACTION_ACTIONS.mcpAskDecline, {
          a: askId,
          c: "decline",
        }),
      );
      expect((outcome as { result: string }).result).toBe(result);
      expect(chosen).toEqual([]);
      expect(JSON.stringify(called("ephemeral")[0]?.args)).toContain(
        SLACK_NOTICE_MESSAGES.en[notice],
      );
    },
  );

  test("the console link and any other id choose nothing", async () => {
    for (const actionId of [
      SLACK_INTERACTION_ACTIONS.mcpAskConnect,
      SLACK_INTERACTION_ACTIONS.routinePause,
      "mcp_ask.allow ",
      "mcp_ask.agent",
    ]) {
      const outcome = await sendAlone(
        alone(actionId, { a: askId, c: "allow" }),
      );
      expect(outcome).toEqual({
        kind: "ok",
        body: { ok: true },
        result: "ignored",
      });
    }
    expect(chosen).toEqual([]);
    expect(called("ephemeral")).toEqual([]);
  });

  test("with no question store wired, a press chooses nothing and says it failed", async () => {
    const outcome = await sendAlone(
      alone(SLACK_INTERACTION_ACTIONS.mcpAskAllow, { a: askId, c: "allow" }),
      {},
    );
    expect((outcome as { result: string }).result).toBe("mcp_ask:unavailable");
    expect(JSON.stringify(called("ephemeral")[0]?.args)).toContain(
      SLACK_NOTICE_MESSAGES.en.failed,
    );
  });

  test("a press from another app is not judged", async () => {
    const body = form({
      ...JSON.parse(
        decodeURIComponent(
          alone(SLACK_INTERACTION_ACTIONS.mcpAskAllow, {
            a: askId,
            c: "allow",
          }).slice("payload=".length),
        ),
      ),
      api_app_id: "A0OTHER",
    });
    expect(await sendAlone(body)).toEqual({
      kind: "ok",
      body: { ok: true },
      result: "app_mismatch",
    });
    expect(chosen).toEqual([]);
  });

  test("on its copy in their direct messages is taken as in the thread, once, and only from them", async () => {
    const value = { a: askId, c: "review" };
    const inDm = (user = LINKED) =>
      sendAlone(
        press(SLACK_INTERACTION_ACTIONS.mcpAskReview, value, user, {
          channel: "D0PERSON",
          thread: undefined as never,
        }),
      );
    expect(await inDm(STRANGER)).toMatchObject({
      result: "mcp_ask:not_requester",
    });
    expect(chosen).toEqual([]);
    expect(await inDm()).toMatchObject({ result: "mcp_ask:chosen" });
    // Its post is drawn again from its row, not at the press's address.
    expect(after).toEqual([["carryOut", askId]]);
    // What is still shown in the thread answers a press too.
    expect(
      await sendAlone(alone(SLACK_INTERACTION_ACTIONS.mcpAskReview, value)),
    ).toMatchObject({ result: "mcp_ask:already" });
    expect(JSON.stringify(called("ephemeral").at(-1)?.args)).toContain(
      SLACK_NOTICE_MESSAGES.en.mcpAskAlreadyChosen,
    );
    expect(chosen).toHaveLength(1);
  });

  test("a press on a message the channel sees goes where it went before, whatever its id", async () => {
    // A card's own button press, the mcp_ask id on a posted message, and a
    // message press whose container says it is not ephemeral.
    expect(
      (
        (await sendAlone(
          press("routine.pause", { t: crypto.randomUUID() }),
        )) as { result: string }
      ).result,
    ).toBe("routine:paused");
    expect(
      await sendAlone(
        press(SLACK_INTERACTION_ACTIONS.mcpAskAllow, {
          a: askId,
          c: "allow",
        }),
      ),
    ).toEqual({ kind: "ok", body: { ok: true }, result: "ignored" });
    expect(
      await sendAlone(
        alone(
          SLACK_INTERACTION_ACTIONS.mcpAskAllow,
          { a: askId, c: "allow" },
          LINKED,
          { is_ephemeral: false },
        ),
      ),
    ).toEqual({ kind: "bad_request" });
    expect(chosen).toEqual([]);
  });

  describe("[Ask to allow] on the card about a refused address", () => {
    type Outcome = Awaited<ReturnType<AddressAsker["ask"]>>;
    const action = SLACK_INTERACTION_ACTIONS.addressAsk;
    const address = { h: "api.example.com", p: 443, w: "It reads the notes." };
    let asks: unknown[];
    const asker = (outcome: Outcome | Error) => ({
      answerPress,
      addresses: {
        ask: async (input: unknown) => {
          asks.push(input);
          if (outcome instanceof Error) throw outcome;
          return outcome;
        },
      },
    });

    beforeEach(() => {
      asks = [];
    });

    test.each([
      ["asked", "Asked to allow"],
      ["asked_before", "was asked for already"],
      ["allowed", "is allowed already"],
      ["blocked", "a workspace owner has blocked it"],
    ] as const)(
      "answered %s, the outcome takes the card's place",
      async (outcome, words) => {
        const sent = await sendAlone(alone(action, address), asker(outcome));
        expect(sent).toMatchObject({ result: `address_ask:${outcome}` });
        expect(after).toMatchObject([
          [expect.any(String), { replace_original: true }],
        ]);
        expect(JSON.stringify(after)).toContain(words);
        expect(asks).toEqual([
          {
            agentId: AGENT,
            workspaceId: WORKSPACE,
            teamId: TEAM,
            slackUserId: LINKED,
            host: address.h,
            port: address.p,
            why: address.w,
          },
        ]);
      },
    );

    test.each([
      ["refused", SLACK_NOTICE_MESSAGES.en.addressAskNoRight],
      ["unavailable", SLACK_NOTICE_MESSAGES.en.addressAskUnavailable],
      [new Error("store down"), SLACK_NOTICE_MESSAGES.en.addressAskUnavailable],
    ] as const)(
      "answered %s, the card stays and the presser alone is told",
      async (outcome, words) => {
        await sendAlone(alone(action, address), asker(outcome));
        expect(after).toEqual([]);
        const told = called("ephemeral");
        expect(told).toHaveLength(1);
        expect(JSON.stringify(told[0]?.args)).toContain(words);
        expect(JSON.stringify(told[0]?.args)).toContain(LINKED);
      },
    );

    test.each([
      ["no address", { p: 443, w: "why" }],
      ["a port out of range", { ...address, p: 70_000 }],
      ["a field beside the three", { ...address, s: SESSION }],
    ])("a value with %s asks nothing", async (_name, value) => {
      const sent = await sendAlone(alone(action, value), asker("asked"));
      expect(sent).toMatchObject({ result: "ignored" });
      expect(asks).toEqual([]);
    });
  });
});

describe("[See all] on a card that cut its request", () => {
  const { permissionSeeAll, permissionAllow, permissionDeny } =
    SLACK_INTERACTION_ACTIONS;
  const copy = SLACK_PROMPT_MESSAGES.en;
  const value = { s: SESSION, r: "toolu_1" };
  const command = `echo ${"x".repeat(3000)} END`;
  const url = "https://hooks.slack.com/actions/T0OPS/1/x";
  type View = { callback_id?: string; private_metadata: string };
  const views = () =>
    called("viewUpdate").map(
      ({ args }) => (args[1] as { viewId: string; view: View }).view,
    );
  const shown = () => JSON.stringify(views().at(-1));

  beforeEach(() => {
    homeAsks = {
      kind: "permission",
      requestId: "toolu_1",
      tool: "Bash",
      input: { command },
      context: {},
      expiresAt: "2026-11-04T00:00:00.000Z",
    };
  });

  /** A button of the window last filled. */
  const inWindow = (actionId: string, over: Record<string, string> = value) =>
    send(
      form({
        type: "block_actions",
        api_app_id: APP,
        team: { id: TEAM },
        user: { id: LINKED },
        container: { type: "view", view_id: "V1" },
        view: { ...views().at(-1), id: "V1", type: "modal" },
        trigger_id: "trigger-2",
        actions: [{ action_id: actionId, value: JSON.stringify(over) }],
      }),
    );

  test("opens a window at once and fills it with all of it", async () => {
    await send(press(permissionSeeAll, value));
    expect(called("view")).toHaveLength(1);
    expect(JSON.stringify(called("view")[0]?.args[1])).toContain("Loading…");
    expect(shown()).toContain("END");
    expect(shown()).toContain(permissionAllow);
    expect(shown()).toContain(permissionDeny);
    expect(views().at(-1)?.callback_id).toBe("request.full");
    expect(noteOf(views().at(-1) as View)).toEqual({
      ...value,
      c: CHANNEL,
      m: CARD_TS,
      t: THREAD_TS,
    });
    expect(results).toEqual(["view_filled"]);
    expect(called("answer")).toEqual([]);
    expect(called("ephemeral")).toEqual([]);
  });

  test("one who may not answer it reads only what its buttons would tell them", async () => {
    await send(press(permissionAllow, value, STRANGER));
    const told = (called("ephemeral")[0]?.args[1] as { text: string }).text;
    await send(press(permissionSeeAll, value, STRANGER));
    const [notice] = (
      views().at(-1) as unknown as { blocks: { text: { text: string } }[] }
    ).blocks;
    expect(told).toContain(notice?.text.text ?? "nothing");
    expect(shown()).not.toContain("xxx");
    expect(shown()).not.toContain(permissionAllow);
    expect(called("asked")).toEqual([]);
    expect(results.at(-1)).toStartWith("refused:");
  });

  test("a card of another channel's session opens nothing of it", async () => {
    await send(press(permissionSeeAll, { ...value, s: LOCKED_SESSION }));
    expect(results).toEqual(["refused:surface_mismatch"]);
    expect(called("asked")).toEqual([]);
    expect(shown()).not.toContain("private_metadata");
  });

  test("in a channel the bot left opens no window", async () => {
    channelLeft = true;
    expect(await send(press(permissionSeeAll, value))).toMatchObject({
      result: "refused:channel_left",
    });
    expect(called("view")).toEqual([]);
  });

  test("a button that names no request opens no window", async () => {
    expect(await send(press(permissionSeeAll, { s: SESSION }))).toMatchObject({
      result: "ignored",
    });
    expect(called("view")).toEqual([]);
  });

  const over = [
    [
      "allowed",
      { state: "answered", kind: "permission", decision: "allow" },
      copy.already.allowed,
    ],
    [
      "denied",
      { state: "answered", kind: "permission", decision: "deny" },
      copy.already.denied,
    ],
    ["expired", { state: "expired", kind: "permission" }, copy.already.expired],
  ] as const;

  test.each(over)(
    "a request that is over (%s) shows how it ended, with no content and no button",
    async (_, ended, said) => {
      outcome = ended as never;
      await send(press(permissionSeeAll, value));
      expect(shown()).toContain(said);
      expect(shown()).not.toContain("END");
      expect(shown()).not.toContain(permissionAllow);
      expect(called("asked")).toEqual([]);
      expect(called("settle")).toHaveLength(1);
      expect(results).toEqual(["already"]);
    },
  );

  test.each([
    [permissionAllow, "allow", copy.settled.allowed],
    [permissionDeny, "deny", copy.settled.denied],
  ] as const)(
    "%s in the window answers the card, and one line takes its place",
    async (actionId, decision, said) => {
      await send(press(permissionSeeAll, value));
      await inWindow(actionId);
      expect(called("answer")).toHaveLength(1);
      expect(called("answer")[0]?.args[2]).toMatchObject({
        body: { request_id: "toolu_1", kind: "permission", decision },
        channelId: CHANNEL,
      });
      expect(shown()).toContain(said);
      expect(shown()).not.toContain("END");
      expect(called("settle")).toHaveLength(1);
      expect(called("ephemeral")).toEqual([]);
      expect(results.at(-1)).toBe("window:answered");
    },
  );

  test.each(over)(
    "pressed after someone else settled it (%s), the window says so",
    async (_, ended, said) => {
      await send(press(permissionSeeAll, value));
      outcome = ended as never;
      answerError = new SessionServiceError("REQUEST_STALE", "over");
      await inWindow(permissionAllow);
      expect(shown()).toContain(said);
      expect(shown()).not.toContain("END");
      expect(called("ephemeral")).toEqual([]);
      expect(results.at(-1)).toBe("window:already");
    },
  );

  test("a button for another request than the window's answers nothing", async () => {
    await send(press(permissionSeeAll, value));
    await inWindow(permissionAllow, { ...value, r: "toolu_2" });
    expect(called("answer")).toEqual([]);
  });

  test("a window Slack does not fill says it failed", async () => {
    viewUpdateError = new Error("view_not_found");
    await send(press(permissionSeeAll, value));
    expect(results).toEqual(["failed"]);
    expect(shown()).toContain(SLACK_NOTICE_MESSAGES.en.failed);
  });

  describe("that one person alone sees", () => {
    const changed: unknown[] = [];
    const more = (requesterUserId: string): Partial<SlackInteractionDeps> => ({
      answerPress: async (...args) => {
        changed.push(args);
      },
      threadSessions: {
        forSession: async () =>
          ({
            sessionId: SESSION,
            workspaceId: parseWorkspaceId(WORKSPACE),
            agentId: parseAgentId(AGENT),
            installationId: INSTALLATION,
            channelId: CHANNEL,
            threadTs: THREAD_TS,
            requesterUserId: parseUserId(requesterUserId),
            postMode: "review",
          }) as never,
      },
    });
    const alone = (body: string, requester = USER) =>
      createSlackInteractionService({ ...deps(), ...more(requester) })
        .receive({
          agentId: AGENT,
          rawBody: new TextEncoder().encode(body),
          ...signed(body),
        })
        .then(drain);
    const seeAll = form({
      type: "block_actions",
      api_app_id: APP,
      team: { id: TEAM },
      user: { id: LINKED },
      channel: { id: CHANNEL },
      container: {
        type: "message",
        message_ts: CARD_TS,
        is_ephemeral: true,
        thread_ts: THREAD_TS,
      },
      trigger_id: "trigger-1",
      response_url: url,
      actions: [{ action_id: permissionSeeAll, value: JSON.stringify(value) }],
    });

    beforeEach(() => {
      changed.length = 0;
      postedCards = [];
    });

    test("opens for them, and an answer there changes their card", async () => {
      await alone(seeAll);
      expect(shown()).toContain("END");
      const view = { ...views().at(-1), id: "V1", type: "modal" };
      await alone(
        form({
          type: "block_actions",
          api_app_id: APP,
          team: { id: TEAM },
          user: { id: LINKED },
          container: { type: "view", view_id: "V1" },
          view,
          trigger_id: "trigger-2",
          actions: [
            { action_id: permissionAllow, value: JSON.stringify(value) },
          ],
        }),
      );
      expect(called("answer")).toHaveLength(1);
      expect(shown()).toContain(copy.settled.allowed);
      expect(changed).toEqual([
        [url, expect.objectContaining({ text: copy.settled.allowed })],
      ]);
      expect(called("ephemeral")).toEqual([]);
    });

    test("opens nothing of it for another", async () => {
      await alone(seeAll, OTHER_USER);
      expect(results).toEqual(["refused:surface_mismatch"]);
      expect(shown()).not.toContain("xxx");
      expect(called("asked")).toEqual([]);
    });

    test("once over, says how it ended there and on the card", async () => {
      outcome = { state: "expired", kind: "permission" } as never;
      await alone(seeAll);
      expect(shown()).toContain(copy.already.expired);
      expect(changed).toEqual([
        [url, expect.objectContaining({ text: copy.already.expired })],
      ]);
    });
  });
});

describe("a press that opens a window, in a channel slow to read", () => {
  const A = SLACK_INTERACTION_ACTIONS;
  const id = crypto.randomUUID();
  const opens: [string, Record<string, string>][] = [
    [A.questionOpen, { s: SESSION, r: "q_1" }],
    [A.permissionSeeAll, { s: SESSION, r: "toolu_1" }],
    [A.handoffView, { h: id }],
    [A.routineProposalView, { p: id }],
  ];

  async function slowly(
    slow: "agent" | "channel",
    [actionId, value]: [string, Record<string, string>],
  ) {
    const given = deps();
    const gate = Promise.withResolvers<void>();
    const service = createSlackInteractionService({
      ...given,
      submitDeadlineMs: 20,
      agents: {
        async resolveSlackEvent(...args) {
          if (slow === "agent") await gate.promise;
          return given.agents.resolveSlackEvent(...args);
        },
      },
      bindings: {
        ...given.bindings,
        async findLiveSlackChannel(...args) {
          if (slow === "channel") await gate.promise;
          return given.bindings.findLiveSlackChannel(...args);
        },
      },
    });
    const body = press(actionId, value);
    const outcome = await service.receive({
      agentId: AGENT,
      rawBody: new TextEncoder().encode(body),
      ...signed(body),
    });
    gate.resolve();
    await drain();
    return outcome;
  }

  test.each(
    opens.flatMap((open) => [
      ["agent", open] as const,
      ["channel", open] as const,
    ]),
  )(
    "its %s: opens none once the trigger is past, and says so: %p",
    async (slow, open) => {
      expect(await slowly(slow, open)).toMatchObject({ result: "late" });
      expect(called("view")).toEqual([]);
      expect(called("viewUpdate")).toEqual([]);
      expect(called("ephemeral")).toHaveLength(1);
      expect(JSON.stringify(called("ephemeral")[0]?.args)).toContain(
        SLACK_NOTICE_MESSAGES.en.failed,
      );
    },
  );

  test("says nothing once it is known that the bot left it", async () => {
    channelLeft = true;
    for (const open of opens) {
      expect(await slowly("channel", open)).toMatchObject({ result: "late" });
    }
    expect(called("view")).toEqual([]);
    expect(called("ephemeral")).toEqual([]);
  });
});

describe("[보안] a window whose note is not one signed for it", () => {
  const { questionOpen, permissionSeeAll, permissionAllow } =
    SLACK_INTERACTION_ACTIONS;
  const own = { s: SESSION, r: "q_1", c: CHANNEL, m: CARD_TS, t: THREAD_TS };
  const values = { "q0.text": { v: { value: "MySQL" } } };
  const filled = () =>
    (called("viewUpdate").at(-1)?.args[1] as { view: Window }).view;
  const other = { ...own, s: LOCKED_SESSION };
  const submitted = (view: Window, id: string) =>
    send(
      form({
        type: "view_submission",
        api_app_id: APP,
        team: { id: TEAM },
        user: { id: LINKED },
        view: { ...view, id, state: { values } },
      }),
    );

  beforeEach(() => {
    listed = [{ request_id: "q_1", kind: "question", questions: [question] }];
  });

  test.each([
    [
      "naming another card under the signature it had",
      { private_metadata: JSON.stringify(other) },
      "V1",
    ],
    ["with no signature", { external_id: "" }, "V1"],
    ["of another window", {}, "V2"],
  ] as const)(
    "%s: its submit answers nothing and it says to open it again",
    async (_, change, id) => {
      await send(press(questionOpen, { s: SESSION, r: "q_1" }));
      const view = filled();
      const outcome = await submitted({ ...view, ...change }, id);
      expect(outcome).toMatchObject({
        result: "refused:view_note",
        body: { response_action: "update" },
      });
      expect(JSON.stringify(outcome)).toContain(SLACK_VIEW_UNREADABLE.en);
      expect(called("answer")).toEqual([]);
      // As it was filled, it answers; the note is as it is with no signature.
      expect(view.private_metadata).toBe(JSON.stringify(own));
      expect(await submitted(view, "V1")).toMatchObject({ result: "answered" });
      expect(called("answer")).toHaveLength(1);
    },
  );

  test("its button answers nothing and it says to open it again", async () => {
    homeAsks = {
      kind: "permission",
      requestId: "toolu_1",
      tool: "Bash",
      input: { command: "ls" },
      context: {},
      expiresAt: NOW.toISOString(),
    };
    const value = { s: SESSION, r: "toolu_1" };
    await send(press(permissionSeeAll, value));
    const view = filled();
    const pressed = (seal?: string) =>
      send(
        form({
          type: "block_actions",
          api_app_id: APP,
          team: { id: TEAM },
          user: { id: LINKED },
          container: { type: "view", view_id: "V1" },
          view: { ...view, external_id: seal, id: "V1", type: "modal" },
          trigger_id: "trigger-2",
          actions: [
            { action_id: permissionAllow, value: JSON.stringify(value) },
          ],
        }),
      );
    expect(await pressed()).toMatchObject({
      result: "refused:view_note",
    });
    expect(called("answer")).toEqual([]);
    expect(JSON.stringify(filled())).toContain(SLACK_VIEW_UNREADABLE.en);
    await pressed(view.external_id);
    expect(called("answer")).toHaveLength(1);
  });
});

// What a press on the Home tab borrows of a thread's own cards, judged there.
describe("from the Home tab", () => {
  const homePress = (
    actionId: string,
    value: unknown,
    view: Record<string, unknown> = { id: "V0HOME", type: "home" },
    user = LINKED,
  ) =>
    form({
      type: "block_actions",
      api_app_id: APP,
      team: { id: TEAM },
      user: { id: user },
      container: { type: "view", view_id: view.id },
      view,
      trigger_id: "trigger-1",
      actions: [{ action_id: actionId, value: JSON.stringify(value) }],
    });
  const request = { s: SESSION, r: "q_1" };
  const shown = () => JSON.stringify(called("viewUpdate").at(-1)?.args[1]);

  beforeEach(() => {
    homeAsks = {
      kind: "question",
      requestId: "q_1",
      questions: [question],
      expiresAt: "2026-11-04T00:00:00.000Z",
    };
  });

  test("a question's form is filled, and once answered the tab is drawn again", async () => {
    listed = [{ request_id: "q_1", kind: "question", questions: [question] }];
    await send(homePress(SLACK_INTERACTION_ACTIONS.homeAnswer, request));
    expect(results).toEqual(["home:view_filled"]);
    const { view } = called("viewUpdate").at(-1)?.args[1] as {
      view: { callback_id: string; private_metadata: string };
    };
    expect(view.callback_id).toBe(SLACK_QUESTION_VIEW_CALLBACK);
    expect(noteOf(view)).toEqual({
      ...request,
      c: CHANNEL,
      m: CARD_TS,
      t: THREAD_TS,
      h: true,
    });
    expect(called("home_redraw")).toEqual([]);
    await send(
      form({
        type: "view_submission",
        api_app_id: APP,
        team: { id: TEAM },
        user: { id: LINKED },
        view: {
          ...view,
          id: "V1",
          state: { values: { "q0.text": { v: { value: "MySQL" } } } },
        },
      }),
    );
    expect(called("answer")).toHaveLength(1);
    expect(called("home_redraw")).toHaveLength(1);
    expect(called("home_redraw")[0]?.args[0]).toEqual({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      slackAppId: SLACK_APP,
      appId: APP,
      teamId: TEAM,
      slackUserId: LINKED,
    });
  });

  test("a permission is answered from its window, and nothing is told in the thread", async () => {
    homeAsks = {
      kind: "permission",
      requestId: "p_1",
      tool: "Bash",
      input: { command: "bun run release" },
      context: {},
      expiresAt: "2026-11-04T00:00:00.000Z",
    };
    const value = { s: SESSION, r: "p_1" };
    await send(homePress(SLACK_INTERACTION_ACTIONS.homeAnswer, value));
    expect(shown()).toContain("bun run release");
    const { view } = called("viewUpdate").at(-1)?.args[1] as {
      view: Record<string, unknown>;
    };
    await send(
      homePress(SLACK_INTERACTION_ACTIONS.permissionAllow, value, {
        ...view,
        id: "V1",
      }),
    );
    expect(called("answer")[0]?.args[2]).toMatchObject({
      body: { request_id: "p_1", kind: "permission", decision: "allow" },
      channelId: CHANNEL,
    });
    expect(shown()).toContain(SLACK_PROMPT_MESSAGES.en.settled.allowed);
    expect(called("ephemeral")).toEqual([]);
    expect(called("home_redraw")).toHaveLength(1);
  });

  test("a request whose card was posted for another shows nothing of it", async () => {
    postedCards = [];
    await send(homePress(SLACK_INTERACTION_ACTIONS.homeAnswer, request));
    expect(called("viewUpdate").length).toBeGreaterThan(0);
    expect(JSON.stringify(called("viewUpdate"))).not.toContain(question.prompt);
    expect(called("ephemeral")).toEqual([]);
  });

  test("one with no linked account opens no request", async () => {
    await send(
      homePress(
        SLACK_INTERACTION_ACTIONS.homeAnswer,
        request,
        undefined,
        STRANGER,
      ),
    );
    expect(called("home_card")).toEqual([]);
    expect(JSON.stringify(calls)).not.toContain(question.prompt);
  });
});
