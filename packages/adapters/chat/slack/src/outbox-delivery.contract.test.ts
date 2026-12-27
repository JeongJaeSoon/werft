import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { RoutineLocalTime, TaskProposalId } from "@werft-ai/contracts";
import type { SurfaceOutboxClaim, SurfaceOutboxKind } from "@werft-ai/platform";
import { describeApprovableContract } from "@werft-ai/platform/testing/approvable";
import type {
  ChannelAnswer,
  DeliverySubject,
} from "@werft-ai/platform/testing/delivery";
import { describeNotifiableContract } from "@werft-ai/platform/testing/notifiable";
import { startFakeSlackApi } from "@werft-ai/testkit/fakes/slack";
import { createRowDelivery } from "./outbox-delivery.ts";
import {
  createSlackBotApi,
  SlackApiError,
  type SlackBotSender,
  type SlackSendResponse,
} from "./slack-config-api.ts";
import { publishNoticeBody } from "./slack-publish-notice.ts";
import { SLACK_SEND_MAX_ATTEMPTS } from "./slack-send-result.ts";

// `Notifiable` and `Approvable` are both held by `createRowDelivery`, so one
// file runs both contracts. Two ways to make the Slack side answer: the Web
// API client over HTTP against the testkit's fake Slack, and an in-memory
// sender that returns the answers Slack gives.
const TOKEN = "xoxb-contract-token";
const WORKSPACE = "ws-1";
const SLACK_APP = "slack-app-1";

const bodies: Record<SurfaceOutboxKind, SurfaceOutboxClaim["body"]> = {
  instruction: { text: "Do the thing", sender: { username: "Ada" } },
  reply: { text: "Done." },
  notice: { text: "Link your Slack account on the web", locale: "en" },
  failure_notice: { text: "The turn could not finish." },
  input_notice: {
    text: "Approve the push?",
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: "Approve the push?" } },
    ],
  },
  welcome: { text: "Hello" },
  action_notice: { text: "Pushed to agent/1" },
  model_notice: { text: "The model is not on the list" },
  progress: { text: "Working on it" },
  input_mirror: { text: "From the web", sender: { username: "Ada (web)" } },
  channel_notice: { text: "The agent reads this channel" },
  channel_scope_notice: { text: "This channel is now public" },
  reaction: { text: "" },
  conversation_reply: { text: "Done.", requested_by: "Ada" },
  emergency_stop_notice: {
    text: "에이전트 관리자나 어드민이 이 에이전트를 멈췄어요",
  },
  approval_dm: { text: "This task is paused, waiting for approval." },
  agent_admin_dm: { text: "Agent Ops ran at Standard, not Highest." },
  listen_change: {
    text: "Set to mentions only.",
    locale: "en",
    binding_id: crypto.randomUUID(),
  },
  publish_dm: { text: "Your agent is published: Ops" },
  finish_dm: {
    text: "The work asked for is done.",
    finished: { channel_id: "C0OPS" },
  },
  file_post: { text: "", files: [{ id: "F0REPORT", title: "report.docx" }] },
  task_proposal: {
    text: "The nightly build keeps failing. I can look into it.",
    proposal_id: crypto.randomUUID() as TaskProposalId,
  },
  routine_notice: {
    text: "Routine · Nightly report · Ada",
    locale: "en",
    routine_id: crypto.randomUUID(),
  },
  routine_proposal: {
    text: "Here is the routine you asked for.",
    requested_by: "Ada",
    routine_proposal: {
      id: crypto.randomUUID(),
      name: "Nightly report",
      instructions: "Sum up the day's failed builds.",
      schedule: { kind: "daily", time: "09:00" as RoutineLocalTime },
      time_zone: "Asia/Seoul",
      next_run_at: "2026-12-18T00:00:00.000Z",
      thread_ts: null,
      on_count: 1,
      runs_within_day: 1,
      run_token_max: null,
    },
  },
  channel_introduction: { text: "Hi, I can help here.\n\n1. Triage issues" },
  look_around_post: { text: "Two things to look at from this run." },
  look_around_proposal: {
    text: "Issue #7 has been open a week. I can fix it.",
    proposal_id: crypto.randomUUID() as TaskProposalId,
  },
  publish_notice: {
    ...publishNoticeBody({
      agentName: "Ops",
      agentSummary: "Triages incoming issues",
      emoji: false,
      publisherName: "Ada",
      teamName: "Platform",
      locale: "en",
    }),
  },
  budget_notice: {
    text: "This agent reached 80% of this month's budget.",
    locale: "en",
    look: "notice",
  },
  thread_post: {
    text: "Three meetings tomorrow.",
    foot: { text: "Used <@U0ADA>'s calendar account" },
  },
  handoff_line: { text: "Waiting for Numbers · 1 message", locale: "en" },
};

function rowOf(kind: SurfaceOutboxKind): SurfaceOutboxClaim {
  return {
    id: `row-${kind}`,
    claimToken: "claim-1",
    attempts: 1,
    workspaceId: WORKSPACE,
    agentId: "agent-1",
    appId: SLACK_APP,
    installationId: "installation-1",
    kind,
    channelId: "C0OPS",
    threadTs:
      kind === "welcome" ||
      kind === "channel_notice" ||
      kind === "channel_scope_notice" ||
      kind === "channel_introduction" ||
      kind === "publish_notice" ||
      kind === "publish_dm" ||
      kind === "finish_dm" ||
      kind === "emergency_stop_notice"
        ? ""
        : "100.000100",
    surfaceUserId: kind === "notice" ? "U0A" : null,
    sessionId: kind === "model_notice" ? "session-1" : null,
    sessionLinkId: null,
    body: bodies[kind],
    dedupeKey: `${kind}:1`,
  };
}

type Wiring = Pick<DeliverySubject, "script" | "requestsSent"> & {
  slack: Pick<SlackBotSender, "postMessage" | "postEphemeral" | "userImage">;
};

function subjectOf(wiring: Wiring) {
  let token: string | null = TOKEN;
  const delivery = createRowDelivery({
    slack: wiring.slack,
    botToken: async () => token,
    consoleOrigin: "https://console.example",
  });
  const subject: DeliverySubject<SurfaceOutboxClaim> = {
    row: rowOf,
    script: wiring.script,
    withoutCredential() {
      token = null;
    },
    requestsSent: wiring.requestsSent,
    maxAttempts: SLACK_SEND_MAX_ATTEMPTS,
  };
  return {
    ...subject,
    notifiable: delivery.notifiable,
    approvable: delivery.approvable,
  };
}

// The Web API client over HTTP, against the fake Slack.
const fakeSlack = startFakeSlackApi();
const SEND_METHODS = ["chat.postMessage", "chat.postEphemeral"] as const;

beforeAll(() => {
  fakeSlack.apps.set(SLACK_APP, {
    appId: SLACK_APP,
    clientId: "client",
    clientSecret: "secret",
    signingSecret: "signing",
    manifest: null,
    botTokens: [TOKEN],
  });
});
afterAll(() => fakeSlack.stop());

function overFakeSlack() {
  fakeSlack.failures.clear();
  fakeSlack.missingTs.clear();
  fakeSlack.messages.length = 0;
  // A rate limit set for both send methods leaves the one a row did not use.
  for (const method of SEND_METHODS) fakeSlack.rateLimit(method, 1, 0);
  let dead = false;
  const live = createSlackBotApi({ apiUrl: fakeSlack.url });
  // Nothing listens on the discard port: the request goes out, no answer comes.
  const unreachable = createSlackBotApi({
    apiUrl: "http://127.0.0.1:9/api",
    timeoutMs: 1000,
  });
  const sender = () => (dead ? unreachable : live);
  return subjectOf({
    slack: {
      postMessage: (...args) => sender().postMessage(...args),
      postEphemeral: (...args) => sender().postEphemeral(...args),
      userImage: (...args) => sender().userImage(...args),
    },
    script(answer) {
      for (const method of SEND_METHODS) {
        if (answer === "rate_limited") fakeSlack.rateLimit(method, 7);
        if (answer === "transient_error") {
          fakeSlack.failures.set(method, "internal_error");
        }
        if (answer === "refused") {
          fakeSlack.failures.set(method, "channel_not_found");
        }
        if (answer === "accepted_without_reference") {
          fakeSlack.missingTs.add(method);
        }
      }
      dead = answer === "no_answer";
    },
    requestsSent: () => fakeSlack.messages.length,
  });
}

// The answers Slack gives, as an in-memory sender returns them.
const ANSWERS: Record<
  Exclude<ChannelAnswer, "no_answer">,
  SlackSendResponse
> = {
  accepted: {
    httpStatus: 200,
    retryAfterHeader: null,
    body: { ok: true, ts: "1700000000.000100" },
  },
  rate_limited: {
    httpStatus: 429,
    retryAfterHeader: "7",
    body: { ok: false, error: "ratelimited" },
  },
  transient_error: {
    httpStatus: 200,
    retryAfterHeader: null,
    body: { ok: false, error: "internal_error" },
  },
  refused: {
    httpStatus: 200,
    retryAfterHeader: null,
    body: { ok: false, error: "channel_not_found" },
  },
  accepted_without_reference: {
    httpStatus: 200,
    retryAfterHeader: null,
    body: { ok: true },
  },
};

function overInMemorySender() {
  let answer: ChannelAnswer = "accepted";
  let requests = 0;
  const send = async (): Promise<SlackSendResponse> => {
    if (answer === "no_answer") {
      requests += 1;
      throw new SlackApiError("chat.postMessage", "send_threw", false, {});
    }
    requests += 1;
    return ANSWERS[answer];
  };
  return subjectOf({
    slack: {
      postMessage: send,
      postEphemeral: send,
      userImage: async () => null,
    },
    script(next) {
      answer = next;
    },
    requestsSent: () => requests,
  });
}

describe("over the fake Slack Web API", () => {
  describeNotifiableContract(async () => overFakeSlack());
  describeApprovableContract(async () => overFakeSlack());
});

test("a row whose begin gives other words goes out with those", async () => {
  overFakeSlack();
  const delivery = createRowDelivery({
    slack: createSlackBotApi({ apiUrl: fakeSlack.url }),
    botToken: async () => TOKEN,
    consoleOrigin: null,
  });
  const row = rowOf("emergency_stop_notice");
  const outcome = await delivery.direct({
    row,
    attempts: row.attempts,
    begin: async () => ({
      agentName: "Ops",
      taskTitle: null,
      text: "It is available again now.",
    }),
  });
  expect(outcome.kind).toBe("sent");
  const [message] = fakeSlack.messages;
  expect(JSON.stringify(message)).toContain("It is available again now.");
  expect(JSON.stringify(message)).not.toContain(row.body.text);
});

describe("over an in-memory sender", () => {
  describeNotifiableContract(async () => overInMemorySender());
  describeApprovableContract(async () => overInMemorySender());
});
