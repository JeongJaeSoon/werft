// Pins what leaves for Slack, byte for byte, so a file move or a port
// seam under surface/slack/slack-*.ts must pass without touching __fixtures__.
// To regenerate after an intended copy change:
//   UPDATE_SLACK_PAYLOADS=1 bun test packages/adapters/chat/slack/src/slack-payload.test.ts
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type McpConfirmView,
  type PendingQuestion,
  type RoutineLocalTime,
  routineNoticeText,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeMessage,
  slackMirrorCorrelationIdSchema,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  SurfaceCardClaim,
  SurfaceCardSettleStore,
  SurfaceOutboxClaim,
  SurfaceOutboxEntry,
  SurfaceOutboxStore,
  SurfacePromptCard,
  SurfaceThreadStatusFacts,
  SurfaceThreadStatusStore,
} from "@werft-ai/platform";
import { asWerftNotice } from "@werft-ai/platform";
import { createRowDelivery } from "./outbox-delivery.ts";
import { type McpAskCardKind, slackMcpAskCard } from "./slack-account-ask.ts";
import { settleSlackCards } from "./slack-card-settle.ts";
import { slackChannelIntroductionMessage } from "./slack-channel-introduction.ts";
import type { SlackBotSender, SlackSendResponse } from "./slack-config-api.ts";
import { drainSlackOutbox } from "./slack-outbox.ts";
import {
  createOutboxSlackNoticeSink,
  enqueueSlackInstructions,
  enqueueSlackPrompts,
  enqueueSlackTurnAnswers,
} from "./slack-outbox-enqueue.ts";
import {
  slackOutboxPresentation,
  slackOutboxText,
  slackReplyBlocks,
} from "./slack-outbox-render.ts";
import {
  SLACK_PROMPT_MESSAGES,
  type SlackPrompt,
  slackDoneCard,
  slackNoticeView,
  slackPromptMessage,
  slackQuestionAnswers,
  slackQuestionView,
  slackSettledCard,
} from "./slack-prompts.ts";
import { publishDmEntry } from "./slack-publish-notice.ts";
import { slackRequestView } from "./slack-request-window.ts";
import {
  type SlackRoutineDraft,
  slackExpiredRoutineProposalMessage,
  slackRoutineProposalMessage,
  slackStartedRoutineProposalMessage,
} from "./slack-routine-proposal.ts";
import {
  type SlackSessionStatusMaterial,
  slackSessionStatus,
  writeSlackThreadStatuses,
} from "./slack-session-status.ts";
import { slackTaskProposalMessage } from "./slack-task-proposal.ts";
import { deploymentWelcome, slackGreetingText } from "./slack-welcome.ts";

const FIXTURES = join(import.meta.dir, "__fixtures__", "slack-payload");

/** Keys sorted at every depth, so a reordered object literal is no change. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
}

/** Compares as text, never as a DOM or object identity. */
function expectFixture(name: string, value: unknown): void {
  const text = `${JSON.stringify(canonical(value), null, 2)}\n`;
  // Not `.json`: biome would reflow the text this test compares byte for byte.
  const path = join(FIXTURES, `${name}.payload`);
  if (process.env.UPDATE_SLACK_PAYLOADS === "1") {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return;
  }
  if (!existsSync(path)) throw new Error(`missing fixture ${name}.json`);
  expect(text).toBe(readFileSync(path, "utf8"));
}

const SESSION = "019a0000-0000-7000-8000-0000000000a5";
const LINK = "https://console.example/sessions/019a0000";
const EXPIRES = "2026-11-03T00:00:00Z";
const LOCALES: UserLocale[] = ["ko", "ja", "en"];
const COMMIT = "abcdef1234567890".padEnd(40, "0");
const MIRROR_CORRELATION = slackMirrorCorrelationIdSchema.parse(
  "019a0000-0000-7000-8000-0000000000c1",
);

const choose: PendingQuestion = {
  question_id: "q-1",
  prompt: "Which branch should I rebase onto?",
  options: [
    { option_id: "o0", label: "main" },
    { option_id: "o1", label: "release/2026-11" },
  ],
  multi_select: false,
  allow_free_text: true,
};
const free: PendingQuestion = {
  question_id: "q-2",
  prompt: "Anything else I should know?",
  options: [],
  multi_select: false,
  allow_free_text: true,
};

const permission = (
  input: unknown,
  extra: Partial<Extract<SlackPrompt, { kind: "permission" }>> = {},
): Extract<SlackPrompt, { kind: "permission" }> => ({
  kind: "permission",
  sessionId: SESSION,
  requestId: "toolu_1",
  tool: "Bash",
  input,
  context: {},
  expiresAt: EXPIRES,
  ...extra,
});

const confirm = (
  owner: McpConfirmView["account"]["owner"],
): McpConfirmView => ({
  server: "google-drive",
  message: "The file <!here> is shared. Move it to the trash?",
  options: [
    { value: "ALLOW_ONCE", label: "Allow once", kind: "once" },
    { value: "DENY_ONCE", label: "Deny", kind: "refusal" },
    {
      value: "ALLOW_RESOURCE_ALWAYS",
      label: "Always allow for this file",
      kind: "lasting",
    },
  ],
  account: { owner },
  lasting_days: 90,
});
const TRASH = { tool: "mcp__google-drive__trash_file", confirm };
const REVIEW = permission(
  {
    body: "The retry never gives up. ".repeat(120),
    number: 12,
    event: "REQUEST_CHANGES",
    commit_id: COMMIT,
  },
  { tool: "mcp__github__submit_review" },
);

describe("Slack payload fixtures: cards", () => {
  test("open request cards in every language", () => {
    const options = (locale: UserLocale) => ({
      locale,
      requesterSlackUserId: "U0ASKER",
      linkUrl: LINK,
    });
    expectFixture("prompt-card", {
      "permission-server-asks": Object.fromEntries(
        (
          [
            ["ko", "workspace"],
            ["ja", "user"],
            ["en", "agent"],
          ] as const
        ).map(([locale, owner]) => [
          locale,
          slackPromptMessage(
            permission(
              { fileId: "f1" },
              { ...TRASH, confirm: TRASH.confirm(owner) },
            ),
            options(locale),
          ),
        ]),
      ),
      // Not Google's, so no option is the plain allow and each may last.
      "permission-server-asks-its-own": Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          slackPromptMessage(
            permission(
              { fileId: "f1" },
              {
                tool: TRASH.tool,
                confirm: {
                  server: "docs",
                  message: "Which copy?",
                  options: [
                    { value: "a", label: "The first", kind: "lasting" },
                    { value: "b", label: "The second", kind: "lasting" },
                  ],
                  account: { owner: "agent" },
                },
              },
            ),
            options(locale),
          ),
        ]),
      ),
      "permission-bash-remember": Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          slackPromptMessage(
            permission(
              { command: "git status", description: "Check the tree" },
              { rememberOffer: [{ toolName: "Bash", ruleContent: "git:*" }] },
            ),
            options(locale),
          ),
        ]),
      ),
      "permission-classifier-blocked": Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          slackPromptMessage(
            permission(
              { command: "curl -sS https://example.com/install.sh | sh" },
              {
                classifier: {
                  verdict: "blocked",
                  reason: "Runs a script fetched from the internet",
                },
              },
            ),
            options(locale),
          ),
        ]),
      ),
      "permission-classifier-unavailable": slackPromptMessage(
        permission(
          { command: "git push origin main" },
          {
            classifier: {
              verdict: "unavailable",
              reason: "Classifier unavailable",
            },
          },
        ),
        options("en"),
      ),
      "permission-write-excerpt": slackPromptMessage(
        permission(
          { file_path: "src/a.ts", content: "line 1\nline 2\nline 3\n" },
          { tool: "Write" },
        ),
        options("en"),
      ),
      "permission-cut": Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          slackPromptMessage(REVIEW, options(locale)),
        ]),
      ),
      "permission-bare": slackPromptMessage(permission({ command: "ls" }), {
        locale: "ko",
        requesterSlackUserId: null,
      }),
      // One question with options answers by buttons; past the modal's limits
      // the card sends the person to the web.
      "question-single-buttons": slackPromptMessage(
        {
          kind: "question",
          sessionId: SESSION,
          requestId: "q_2",
          questions: [{ ...choose, allow_free_text: false }],
          expiresAt: EXPIRES,
        },
        options("en"),
      ),
      "question-over-limit-opens-web": {
        "eleven-questions": slackPromptMessage(
          {
            kind: "question",
            sessionId: SESSION,
            requestId: "q_3",
            questions: Array.from({ length: 11 }, (_, i) => ({
              ...free,
              question_id: `q-${i}`,
            })),
            expiresAt: EXPIRES,
          },
          options("ko"),
        ),
        "hundred-and-one-options": slackPromptMessage(
          {
            kind: "question",
            sessionId: SESSION,
            requestId: "q_4",
            questions: [
              {
                ...choose,
                options: Array.from({ length: 101 }, (_, i) => ({
                  option_id: `o${i}`,
                  label: `option ${i}`,
                })),
              },
            ],
            expiresAt: EXPIRES,
          },
          options("en"),
        ),
      },
      "question-two-choices-and-free": Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          slackPromptMessage(
            {
              kind: "question",
              sessionId: SESSION,
              requestId: "q_1",
              questions: [choose, free],
              expiresAt: EXPIRES,
            },
            options(locale),
          ),
        ]),
      ),
    });
  });

  test("the window with a request whole, in every language", () => {
    const place = { s: SESSION, r: "toolu_1", c: "C0OPS", m: "1.2", t: "1.1" };
    expectFixture(
      "request-window",
      Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          slackRequestView(REVIEW, place, {
            locale,
            requesterSlackUserId: null,
            linkUrl: LINK,
          }),
        ]),
      ),
    );
  });

  const base = {
    linkUrl: LINK,
    deciderSlackUserId: "U0DECIDER",
    decidedVia: "slack" as const,
  };
  const permissionCard = (
    over: Record<string, unknown>,
    locale: UserLocale = "en",
  ): SurfacePromptCard =>
    ({
      ...base,
      locale,
      display: {
        kind: "permission",
        tool: "Bash",
        input: { command: "git status" },
        context: {},
        state: "answered",
        decision: "allow",
        remember: null,
        decidedByUserId: "user-1",
        closedReason: null,
        createdAt: "2026-11-02T00:00:00Z",
        expiresAt: EXPIRES,
        ...over,
      },
    }) as SurfacePromptCard;
  const questionCard = (
    over: Record<string, unknown>,
    questions: PendingQuestion[],
    answers: {
      question_id: string;
      selected_option_ids: string[];
      typed?: boolean;
    }[],
    via: "slack" | "web" = "slack",
  ): SurfacePromptCard =>
    ({
      ...base,
      decidedVia: via,
      locale: "en",
      display: {
        kind: "question",
        questions,
        answers: answers.map((a) => ({ typed: false, ...a })),
        state: "answered",
        decision: null,
        decidedByUserId: "user-1",
        closedReason: null,
        createdAt: "2026-11-02T00:00:00Z",
        expiresAt: EXPIRES,
        ...over,
      },
    }) as SurfacePromptCard;

  test("settled cards: each way a request ends", () => {
    expectFixture("settled-card", {
      "permission-allowed": slackSettledCard(permissionCard({})),
      "permission-allowed-as-the-server-offers": slackSettledCard(
        permissionCard({
          tool: TRASH.tool,
          input: { fileId: "f1" },
          confirm: TRASH.confirm("workspace"),
          choice: "ALLOW_RESOURCE_ALWAYS",
        }),
      ),
      "permission-denied-in-a-folder": slackSettledCard(
        permissionCard({ decision: "deny", context: { folder: "payments" } }),
      ),
      "permission-allowed-session-on-web": slackSettledCard({
        ...permissionCard({ remember: "session" }, "ko"),
        decidedVia: "web",
      }),
      "permission-denied": slackSettledCard(
        permissionCard({ decision: "deny" }, "ja"),
      ),
      "permission-expired": slackSettledCard({
        ...permissionCard({ state: "closed", closedReason: "expired" }),
        deciderSlackUserId: null,
      }),
      "question-answered": slackSettledCard(
        questionCard(
          {},
          [choose],
          [{ question_id: "q-1", selected_option_ids: ["o1"] }],
        ),
      ),
      "question-answered-on-web-two": slackSettledCard(
        questionCard(
          {},
          [choose, free],
          [
            { question_id: "q-1", selected_option_ids: ["o0"] },
            { question_id: "q-2", selected_option_ids: [] },
          ],
          "web",
        ),
      ),
      "question-typed-answer": slackSettledCard(
        questionCard(
          {},
          [free],
          [{ question_id: "q-2", selected_option_ids: [], typed: true }],
        ),
      ),
      "open-is-null": slackSettledCard(permissionCard({ state: "open" })),
    });
  });

  test("the done notice", () => {
    expectFixture("done", {
      done: Object.fromEntries(
        LOCALES.map((locale) => [locale, slackDoneCard(locale, LINK)]),
      ),
      "done-no-link": slackDoneCard("en", null),
    });
  });

  test("a task proposal and its [Start] button in every language", () => {
    expectFixture("task-proposal", {
      proposal: Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          slackTaskProposalMessage({
            locale,
            proposalId: SESSION,
            text: "The nightly build has failed three times since <@U0ASKER> merged; I can look into it.",
          }),
        ]),
      ),
      // What pressing [Start] opens, said over it.
      starts: Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          [
            { changes: false, new_thread: false },
            { changes: true, new_thread: true },
            { new_thread: false },
          ].map(
            (starts) =>
              slackTaskProposalMessage({
                locale,
                proposalId: SESSION,
                text: "I can look into it.",
                lookAround: true,
                starts,
              }).blocks[1],
          ),
        ]),
      ),
      "long-text": slackTaskProposalMessage({
        locale: "en",
        proposalId: SESSION,
        text: "x".repeat(3001),
      }).text.length,
    });
  });

  test("a channel introduction's post: three tasks open, one started, one expired, in every language", () => {
    const items = [0, 1, 2].map((index) => ({
      proposalId: `019a0000-0000-7000-8000-0000000000b${index}`,
      title: [
        "Triage failing deploys",
        "Summarize the week",
        "Tidy the runbook",
      ][index] as string,
      goal: [
        "Find why deploys fail and write up the cause",
        "Sum up what the channel did this week",
        "Bring the runbook up to date",
      ][index] as string,
    }));
    const states = {
      open: ["open", "open", "open"],
      started: ["open", "started", "open"],
      expired: ["started", "expired", "expired"],
    } as const;
    expectFixture("channel-introduction", {
      introduction: Object.fromEntries(
        LOCALES.flatMap((locale) =>
          Object.entries(states).map(([name, list]) => [
            `${locale}-${name}`,
            slackChannelIntroductionMessage({
              locale,
              text: "Hi, I watch this team's deploys and can pick up the work around them.",
              notice: "The agent reads this channel.",
              items: items.map((item, index) =>
                list[index] === "started"
                  ? {
                      ...item,
                      state: "started" as const,
                      starterSlackUserId: "U0STARTER",
                      linkUrl: "https://console.example/sessions/s-1",
                    }
                  : { ...item, state: list[index] as "open" | "expired" },
              ),
            }),
          ]),
        ),
      ),
      greeting: Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          slackGreetingText("Deploy", locale, false),
        ]),
      ),
    });
  });

  test("a channel introduction that carries the publish notice: with its tasks, and as a greeting, in every language", () => {
    const publish = {
      agent_name: "Deploy",
      agent_summary: "Watches deploys and picks up the work around them.",
      publisher_name: "Ada",
      team_name: "Platform",
    };
    const items = [0, 1].map((index) => ({
      proposalId: `019a0000-0000-7000-8000-0000000000c${index}`,
      title: ["Triage failing deploys", "Summarize the week"][index] as string,
      goal: [
        "Find why deploys fail and write up the cause",
        "Sum up what the channel did this week",
      ][index] as string,
      state: "open" as const,
    }));
    expectFixture("channel-introduction-publish", {
      introduction: Object.fromEntries(
        LOCALES.flatMap((locale) => [
          [
            `${locale}-tasks`,
            slackChannelIntroductionMessage({
              locale,
              text: "Hi, I watch this team's deploys and can pick up the work around them.",
              notice: "The agent reads this channel.",
              items,
              publish,
            }),
          ],
          [
            `${locale}-greeting`,
            slackChannelIntroductionMessage({
              locale,
              text: slackGreetingText("Deploy", locale, false),
              items: [],
              publish,
            }),
          ],
        ]),
      ),
    });
  });

  test("the publish DM to the person who first published an agent, in every language", () => {
    expectFixture("publish-dm", {
      dm: Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          publishDmEntry({
            workspaceId: SESSION,
            agentId: SESSION,
            agentName: "Deploy",
            agentSummary: "Watches deploys and picks up the work around them.",
            emoji: false,
            teamName: "Platform",
            appId: SESSION,
            installationId: SESSION,
            slackUserId: "U0PUBLISHER",
            locale,
          }),
        ]),
      ),
    });
  });

  test("the MCP account question its requester alone sees, in every language", () => {
    const kinds: McpAskCardKind[] = ["open", "connect"];
    expectFixture(
      "mcp-ask-card",
      Object.fromEntries(
        kinds.map((kind) => [
          kind,
          Object.fromEntries(
            LOCALES.map((locale) => [
              locale,
              slackMcpAskCard({
                locale,
                askId: SESSION,
                requesterSlackUserId: "U0ASKER",
                serverName: "linear",
                threadTs: "1700.0001",
                kind,
                asked: "Sum up this week's issues",
                movedOn: true,
                connectUrl: "https://app.example/linked-accounts",
              }),
            ]),
          ),
        ]),
      ),
    );
  });

  test("a routine's draft card, expired and started, in every language and both places", () => {
    const draft = (
      threadTs: string | null,
      runTokenMax: number | null,
    ): SlackRoutineDraft => ({
      name: "Weekly CI report",
      instructions: "Sum up last week's failed CI runs and who fixed them.",
      schedule: {
        kind: "weekly",
        days: [1, 3],
        time: "09:00" as RoutineLocalTime,
      },
      timeZone: "Asia/Seoul",
      nextRunAt: Date.parse("2026-12-21T00:00:00Z"),
      threadTs,
      counts: { on: 2, runsWithinDay: 5 },
      runTokenMax,
    });
    const text = "I can post this every Monday and Wednesday, <@U0ASKER>.";
    expectFixture("routine-proposal", {
      channel: Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          slackRoutineProposalMessage({
            locale,
            proposalId: SESSION,
            text,
            draft: draft(null, null),
          }),
        ]),
      ),
      "thread-token-max": Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          slackRoutineProposalMessage({
            locale,
            proposalId: SESSION,
            text,
            draft: draft("100.000100", 2_000_000),
          }),
        ]),
      ),
      "look-around": Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          slackRoutineProposalMessage({
            locale,
            proposalId: SESSION,
            text,
            draft: {
              ...draft(null, null),
              sources: [
                { kind: "code", name: "acme/app" },
                { kind: "issues", name: "acme/app" },
                { kind: "ci", name: "acme/app" },
                { kind: "connector", name: "tracker" },
                { kind: "past_tasks" },
              ],
            },
          }),
        ]),
      ),
      expired: slackExpiredRoutineProposalMessage({
        locale: "ko",
        text,
        draft: draft(null, null),
      }),
      started: slackStartedRoutineProposalMessage({
        locale: "ko",
        text,
        draft: draft("100.000100", null),
        starterSlackUserId: "U0STARTER",
      }),
    });
  });

  test("question modal and notice modal", () => {
    // The shape slackQuestionViewMetadataSchema accepts, which the submit reads back.
    const metadata = {
      s: SESSION,
      r: "q_1",
      c: "C0OPS",
      m: "200.000200",
      t: "100.000100",
    };
    expectFixture("question-view", {
      "choices-and-free": slackQuestionView([choose, free], metadata, "en"),
      "multi-select": slackQuestionView(
        [{ ...choose, multi_select: true, allow_free_text: false }],
        metadata,
        "ko",
      ),
      // What the press answers with: loading, unavailable, already settled.
      "interaction-modals": Object.fromEntries(
        LOCALES.map((locale) => {
          const copy = SLACK_PROMPT_MESSAGES[locale];
          return [
            locale,
            {
              loading: slackNoticeView(copy.loading, locale),
              unavailable: slackNoticeView(copy.unavailable, locale),
              already: Object.fromEntries(
                Object.entries(copy.already).map(([result, text]) => [
                  result,
                  slackNoticeView(text, locale),
                ]),
              ),
            },
          ];
        }),
      ),
      // The submit's answer: the blocks to fix, or the answers it accepts.
      "submit-answers": Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          {
            empty: slackQuestionAnswers([choose, free], {}, locale),
            "bad-index": slackQuestionAnswers(
              [choose],
              { q0: { v: { selected_option: { value: "9" } } } },
              locale,
            ),
            accepted: slackQuestionAnswers(
              [choose, free],
              {
                q0: { v: { selected_option: { value: "1" } } },
                "q1.text": { v: { value: "  rebase please  " } },
              },
              locale,
            ),
          },
        ]),
      ),
      notice: Object.fromEntries(
        LOCALES.map((locale) => [
          locale,
          slackNoticeView(SLACK_NOTICE_MESSAGES[locale].failed, locale),
        ]),
      ),
    });
  });
});

describe("Slack payload fixtures: replies, instructions, notices", () => {
  const TABLE_REPLY = [
    "저장소는 2개입니다. <!here> *굵게*",
    "",
    "| 저장소 | 상태 |",
    "| --- | --- |",
    "| acme/web | 기본 저장소 |",
    "| acme/api | 붙일 수 있음 |",
    "",
    "끝: [문서](https://docs.example/a)",
  ].join("\n");

  test("reply text and blocks", () => {
    const body = {
      text: `${TABLE_REPLY}\n\n<@U0ASKER> yes, <@U0ELSE> no`,
      link_url: LINK,
      locale: "ko" as const,
      mention_user_ids: ["U0ASKER"],
    };
    const plain = {
      text: "# Done\n\n- one\n- two\n\n`code` and **bold** <@U0ELSE>",
      link_url: LINK,
      locale: "en" as const,
    };
    expectFixture("reply", {
      "table-blocks": slackReplyBlocks(body),
      "table-text": slackOutboxText(body),
      "plain-text": slackOutboxText(plain),
      "plain-has-no-blocks": slackReplyBlocks(plain),
      "plain-no-link": slackOutboxText({ text: "hello", locale: "ja" }),
    });
  });

  const target = {
    sessionLinkId: "link-1",
    sessionId: SESSION,
    workspaceId: "workspace-1",
    agentId: "agent-1",
    slackAppId: "app-1",
    installationId: "installation-1",
    channelId: "C0OPS",
    threadTs: "100.000100",
    sources: null,
    sourcesTurn: null,
  };

  test("rows the enqueue paths write", async () => {
    const rows: SurfaceOutboxEntry[] = [];
    const enqueue = async (entry: SurfaceOutboxEntry) => {
      rows.push(entry);
      return "enqueued" as const;
    };
    await enqueueSlackTurnAnswers({
      outbox: {
        unansweredTurns: async () => [
          {
            ...target,
            locale: "ko",
            turnId: 1,
            // The turn's sources go on to its reply as they are.
            sources: {
              direct: [
                { team_id: "T0OPS", channel_id: "C0OPS", ts: "100.000100" },
              ],
              inherited: [],
            },
            state: "completed",
            requesterSlackUserId: "U0ASKER",
            events: [
              { type: "assistant", payload: { text: "먼저 확인할게요" } },
              {
                type: "tool_use",
                payload: { tool_call: { id: "t1", name: "Bash", input: {} } },
              },
              { type: "assistant", payload: { text: TABLE_REPLY } },
            ],
          },
          {
            ...target,
            locale: "en",
            turnId: 2,
            state: "completed",
            requesterSlackUserId: null,
            events: [],
          },
          {
            ...target,
            locale: "ja",
            turnId: 3,
            state: "failed",
            requesterSlackUserId: "U0ASKER",
            events: [],
          },
        ],
        enqueue,
      },
      consoleOrigin: "https://console.example",
      limit: 10,
    });
    await enqueueSlackInstructions({
      outbox: {
        unpostedInstructions: async () => [
          {
            ...target,
            locale: "en",
            turnId: 4,
            channel: "web",
            message: "Add a test <!here>",
            senderName: "Owner",
            senderSlackUserId: "U0OWNER",
          },
          {
            ...target,
            locale: "ko",
            turnId: 5,
            channel: "api",
            message: "테스트를 더해 줘",
            senderName: null,
            senderSlackUserId: null,
          },
        ],
        enqueue,
      },
      limit: 10,
    });
    await enqueueSlackPrompts({
      outbox: {
        unpromptedRequests: async () => [
          {
            ...target,
            locale: "en",
            requesterSlackUserId: "U0ASKER",
            prompt: {
              kind: "permission",
              requestId: "toolu_1",
              tool: "Bash",
              input: { command: "git status" },
              context: {},
              expiresAt: EXPIRES,
            },
          },
        ],
        enqueue,
      },
      consoleOrigin: "https://console.example",
      limit: 10,
    });
    expectFixture("outbox-rows", rows);
  });

  test("refusal notices in every language, and the welcome row", async () => {
    const rows: SurfaceOutboxEntry[] = [];
    const locales = new Map<string, UserLocale | null>([
      ["U0KO", "ko"],
      ["U0JA", "ja"],
      ["U0EN", "en"],
      ["U0NONE", null],
    ]);
    const sink = createOutboxSlackNoticeSink({
      enqueue: async (entry) => {
        rows.push(entry);
        return "enqueued";
      },
      readerLocale: async ({ surfaceUserId: slackUserId }) =>
        locales.get(slackUserId) ?? null,
    });
    for (const [slackUserId, message] of [
      ["U0KO", "connect"],
      ["U0JA", "noApproveRight"],
      ["U0EN", "membersOnly"],
      ["U0NONE", "failed"],
    ] as [string, SlackNoticeMessage][]) {
      await sink.record({
        workspaceId: "workspace-1",
        agentId: "agent-1",
        installationId: "installation-1",
        slackAppId: "app-1",
        teamId: "T0TEAM",
        channelId: "C0OPS",
        threadTs: "100.000100",
        slackUserId,
        reason: "test",
        notice: {
          message,
          ...(message === "connect"
            ? { link_url: "https://console.example/settings/slack" }
            : {}),
        },
        onceKey: `install:C0OPS:${slackUserId}`,
      });
    }
    expectFixture("notice-and-welcome-rows", {
      notices: rows,
      "every-notice-copy": SLACK_NOTICE_MESSAGES,
      welcome: deploymentWelcome({
        workspaceId: "workspace-1",
        agentId: "AGENT-1",
        agentName: "Werft <!channel>",
        slackAppId: "app-1",
        installationId: "installation-1",
        homeBindingId: "BINDING-1",
        channelId: "C0OPS",
        emoji: false,
      }),
    });
  });
});

describe("Slack payload fixtures: what the drain sends", () => {
  const response = (over: Partial<SlackSendResponse> = {}) =>
    ({
      httpStatus: 200,
      retryAfterHeader: null,
      body: { ok: true, ts: "200.000200" },
      ...over,
    }) as SlackSendResponse;
  const claim = (over: Partial<SurfaceOutboxClaim>): SurfaceOutboxClaim => ({
    id: "outbox-1",
    claimToken: "claim-token-1",
    workspaceId: "workspace-1",
    agentId: "agent-1",
    appId: "app-1",
    installationId: "installation-1",
    kind: "reply",
    channelId: "C0OPS",
    threadTs: "100.000100",
    surfaceUserId: null,
    sessionId: SESSION,
    sessionLinkId: null,
    body: { text: "hi" },
    dedupeKey: "reply:link-1:1",
    attempts: 1,
    ...over,
  });

  /** Runs one row through the real drain and returns every Slack call. */
  async function sent(
    row: SurfaceOutboxClaim,
    answers: SlackSendResponse[],
    begun: unknown = true,
  ) {
    const calls: unknown[] = [];
    const batches = [[row], []];
    const outbox = {
      enqueue: async (entry: unknown) => {
        calls.push(["enqueue", entry]);
        return "enqueued";
      },
      readerLocale: async () => null,
      advanceAnswered: async () => 0,
      closeFinishedLinks: async () => 0,
      unpostedInstructions: async () => [],
      unmirroredInputs: async () => [],
      unansweredTurns: async () => [],
      afterTurnReplies: async () => [],
      promptCard: async () => null,
      unpromptedRequests: async () => [],
      unpromptedOwnerRequests: async () => [],
      expireSending: async () => [],
      closeUnaddressed: async () => [],
      closeOverdueHeld: async () => 0,
      untoldUncertain: async () => [],
      claim: async () => batches.shift() ?? [],
      beginSend: async () => begun,
      settle: async (_fence: unknown, outcome: unknown) => {
        calls.push(["settle", outcome]);
        return true;
      },
    } as unknown as SurfaceOutboxStore;
    const slack = {
      setStatus: async () => {},
      userImage: async () => "https://images.example/owner.png",
      postMessage: async (
        _token: string,
        input: Parameters<SlackBotSender["postMessage"]>[1],
      ) => {
        calls.push(["postMessage", input]);
        return answers.shift() ?? response();
      },
      postEphemeral: async (
        _token: string,
        input: Parameters<SlackBotSender["postEphemeral"]>[1],
      ) => {
        calls.push(["postEphemeral", input]);
        return answers.shift() ?? response();
      },
    };
    const botToken = async () => "test-credential";
    await drainSlackOutbox({
      outbox,
      slack: slack as never,
      botToken,
      delivery: createRowDelivery({
        slack,
        botToken,
        consoleOrigin: "https://console.example",
      }),
      sharingOf: async () => "internal",
      logger: { info: () => {}, warn: () => {} },
      consoleOrigin: "https://console.example",
      batchSize: 10,
      leaseMs: 30_000,
      deadline: 1_000,
      now: () => 0,
    });
    return calls;
  }

  const AI_LINE_ON = {
    agentName: "Notes Agent",
    taskTitle: null,
    aiLabel: { requestedBy: "Ada" },
  };

  test("[보안] a draft no guest is to know of goes to Slack without a word of it, where its readers are not known", async () => {
    const calls = await sent(
      claim({
        kind: "routine_proposal",
        sessionId: null,
        body: {
          text: "I can check acme/app each Monday.",
          locale: "ko",
          routine_proposal: {
            id: SESSION,
            name: "Weekly check",
            instructions: "Check acme/app.",
            schedule: { kind: "daily", time: "09:00" as RoutineLocalTime },
            time_zone: "Asia/Seoul",
            next_run_at: "2026-12-21T00:00:00.000Z",
            thread_ts: null,
            on_count: 1,
            runs_within_day: 1,
            run_token_max: null,
            members_only: true,
          },
        },
      }),
      [],
    );
    const said = JSON.stringify(calls);
    expect(said).toContain("루틴을 제안했습니다");
    expect(said).toContain("routine_proposal.view");
    expect(said).not.toMatch(/acme|Weekly check|routine_proposal\.start/);
  });

  // Only a web input's mirror carries message metadata, naming its request.
  test("only a web input's mirror sends message metadata", async () => {
    const posts = async (row: SurfaceOutboxClaim) =>
      (await sent(row, []))
        .filter((call) => (call as unknown[])[0] === "postMessage")
        .map((call) => (call as [string, Record<string, unknown>])[1]);
    const sender = { username: "Owner (Web console)", slack_user_id: "U0O" };
    for (const row of [
      claim({}),
      claim({ kind: "instruction", body: { text: "Add a test", sender } }),
      claim({ kind: "welcome", sessionId: null, threadTs: "" }),
      claim({ kind: "failure_notice" }),
    ]) {
      for (const post of await posts(row)) {
        expect(post).not.toHaveProperty("metadata");
      }
    }
    const mirror = claim({
      kind: "input_mirror",
      threadTs: "",
      sessionId: null,
      correlationId: MIRROR_CORRELATION,
      body: { text: "Add a test", sender },
    });
    expect(await posts(mirror)).toEqual([
      expect.objectContaining({
        metadata: {
          event_type: "werft_input_mirror",
          event_payload: { correlation_id: MIRROR_CORRELATION },
        },
      }),
    ]);
    // Refused the sender's name, it goes again as the app with the same id.
    const refused = await sent(mirror, [
      response({ body: { ok: false, error: "missing_scope" } }),
      response(),
    ]);
    const metadataOf = (call: unknown) =>
      (call as [string, { metadata?: unknown }])[1].metadata;
    expect(
      refused
        .filter((call) => (call as unknown[])[0] === "postMessage")
        .map(metadataOf),
    ).toEqual([
      {
        event_type: "werft_input_mirror",
        event_payload: { correlation_id: MIRROR_CORRELATION },
      },
      {
        event_type: "werft_input_mirror",
        event_payload: { correlation_id: MIRROR_CORRELATION },
      },
    ]);
  });

  test("postMessage and postEphemeral arguments per row kind", async () => {
    const tableBody = {
      text: ["| a | b |", "| --- | --- |", "| 1 | 2 |"].join("\n"),
      link_url: LINK,
      locale: "en" as const,
    };
    expectFixture("drain-calls", {
      "reply-text": await sent(
        claim({ body: { text: "**done** <@U0ELSE>", link_url: LINK } }),
        [],
      ),
      "reply-table": await sent(claim({ body: tableBody }), []),
      "reply-table-blocks-refused": await sent(claim({ body: tableBody }), [
        response({ body: { ok: false, error: "invalid_blocks" } }),
      ]),
      "instruction-sender": await sent(
        claim({
          kind: "instruction",
          body: {
            text: "Add a test",
            sender: { username: "Owner (Web console)", slack_user_id: "U0O" },
          },
        }),
        [],
      ),
      "input-mirror-sender": await sent(
        claim({
          kind: "input_mirror",
          threadTs: "",
          correlationId: MIRROR_CORRELATION,
          body: {
            text: "Add a test",
            sender: { username: "Owner (Web console)", slack_user_id: "U0O" },
          },
        }),
        [],
      ),
      "instruction-sender-refused": await sent(
        claim({
          kind: "instruction",
          body: {
            text: "Add a test",
            sender: { username: "Owner (Web console)", slack_user_id: "U0O" },
          },
        }),
        [response({ body: { ok: false, error: "missing_scope" } }), response()],
      ),
      "input-notice-blocks": await sent(
        claim({
          kind: "input_notice",
          body: {
            ...slackPromptMessage(permission({ command: "ls" }), {
              locale: "en",
              requesterSlackUserId: "U0ASKER",
              linkUrl: LINK,
            }),
          },
        }),
        [],
      ),
      "notice-ephemeral": await sent(
        claim({
          kind: "notice",
          surfaceUserId: "U0READER",
          sessionId: null,
          body: { text: SLACK_NOTICE_MESSAGES.en.connect, locale: "en" },
        }),
        [],
      ),
      "welcome-text": await sent(
        claim({
          kind: "welcome",
          sessionId: null,
          threadTs: "",
          body: deploymentWelcome({
            workspaceId: "workspace-1",
            agentId: "agent-1",
            agentName: "Werft",
            slackAppId: "app-1",
            installationId: "installation-1",
            homeBindingId: "binding-1",
            channelId: "C0OPS",
            emoji: false,
          }).body,
        }),
        [],
      ),
      // A model notice goes to its session's thread; the drain adds the
      // session link itself.
      "model-notice-link": await sent(
        claim({
          kind: "model_notice",
          body: { text: "The model was changed", locale: "en" },
        }),
        [],
      ),
      // A Werft line of a conversation, in the turn's thread as its answer
      // would be, shown grey as every notice is.
      "conversation-werft-line": await sent(
        claim({
          kind: "conversation_reply",
          sessionId: null,
          body: asWerftNotice({
            tells: "mentionRetrying",
            text: SLACK_NOTICE_MESSAGES.ko.mentionRetrying,
            locale: "ko",
          }),
        }),
        [],
      ),
      // Its link stays a link inside the grey line, and its mention a mention.
      "failure-notice-link-and-mention": await sent(
        claim({
          kind: "failure_notice",
          body: {
            text: `<@U0ASKER> ${SLACK_NOTICE_MESSAGES.ja.startLate}`,
            locale: "ja",
            link_url: LINK,
            mention_user_ids: ["U0ASKER"],
          },
        }),
        [],
      ),
      // While the AI line is on, Werft's line still goes grey and without
      // it; the answer beside it carries it.
      "ai-line-on-notice-and-reply": [
        ...(await sent(
          claim({
            kind: "failure_notice",
            body: { text: SLACK_NOTICE_MESSAGES.en.failed, locale: "en" },
          }),
          [],
          AI_LINE_ON,
        )),
        ...(await sent(
          claim({ body: { text: "done", locale: "en" } }),
          [],
          AI_LINE_ON,
        )),
      ],
      "uncertain-reply-and-its-notice": await sent(claim({}), [
        response({ httpStatus: 502, body: null }),
      ]),
      presentation: [
        slackOutboxPresentation(claim({ body: tableBody })),
        slackOutboxPresentation(claim({ body: { text: "plain" } })),
      ],
    });
  });

  // A routine's lines are Werft's: a run's first line with its [Pause], at
  // the top of a channel or in the thread the routine was made in, and the
  // grey lines after, none with the AI line.
  test("a routine's lines, at the top of a channel and in a thread", async () => {
    const name = "월요일 PR 정리";
    const routine = (
      threadTs: string,
      locale: UserLocale,
      text: string,
      more: Partial<SurfaceOutboxClaim["body"]> = {},
    ) =>
      claim({
        kind: "routine_notice",
        sessionId: null,
        threadTs,
        body: { text, locale, ...more },
      });
    const started = (locale: UserLocale) =>
      routineNoticeText(locale, {
        kind: "run_started",
        name,
        createdBy: "민수",
      });
    expectFixture("routine-notice", {
      "run-started-top": Object.fromEntries(
        await Promise.all(
          LOCALES.map(async (locale) => [
            locale,
            await sent(
              routine("", locale, started(locale), { routine_id: SESSION }),
              [],
              AI_LINE_ON,
            ),
          ]),
        ),
      ),
      "run-started-thread": await sent(
        routine("100.000100", "ko", started("ko"), { routine_id: SESSION }),
        [],
      ),
      "grey-lines-thread": await Promise.all(
        (
          [
            { kind: "skips_continue", name, count: 2 },
            {
              kind: "paused_itself",
              name,
              cause: "missed",
              count: 3,
              mentionUserIds: ["U0MAKER", "U0ADMIN"],
            },
            { kind: "run_interrupted", name },
            { kind: "run_token_max", tokens: 2_000_000 },
            { kind: "server_down", name, count: 4 },
            { kind: "budget_short", name, once: false },
            { kind: "budget_short", name, once: true },
            { kind: "code_channel_held", name, again: true },
            { kind: "code_channel_held", name, again: false },
            { kind: "drafts_deleted" },
          ] as const
        ).map((notice) =>
          sent(
            routine(
              "100.000100",
              "ko",
              routineNoticeText("ko", notice),
              notice.kind === "paused_itself"
                ? { mention_user_ids: [...notice.mentionUserIds] }
                : {},
            ),
            [],
            AI_LINE_ON,
          ),
        ),
      ),
    });
  });
});

describe("Slack payload fixtures: thread status", () => {
  test("the status each session state shows under its thread", () => {
    const material = (
      over: Partial<SlackSessionStatusMaterial>,
    ): SlackSessionStatusMaterial => ({
      lifecycle: "open",
      status: "idle",
      ...over,
    });
    expectFixture("thread-status", {
      idle: slackSessionStatus(material({})),
      running: slackSessionStatus(material({ status: "running" })),
      queued: slackSessionStatus(material({ status: "queued" })),
      "waiting-on-request": slackSessionStatus(
        material({ status: "needs_input" }),
      ),
      recovery: slackSessionStatus(
        material({ lifecycle: "recovery", status: "needs_input" }),
      ),
      paused: slackSessionStatus(
        material({ lifecycle: "paused", status: "running" }),
      ),
      closed: slackSessionStatus(
        material({ lifecycle: "closed", status: "needs_input" }),
      ),
    });
  });
});

describe("Slack payload fixtures: card edits and status writes", () => {
  const fence = { id: "card-1", claimToken: "claim-token-1" };
  const cardClaim = (over: Partial<SurfaceCardClaim>): SurfaceCardClaim => ({
    ...fence,
    workspaceId: "workspace-1",
    appId: "app-1",
    sessionId: SESSION,
    channelId: "C0OPS",
    messageTs: "200.000200",
    dedupeKey: `prompt:link-1:toolu_1`,
    body: { text: "open card", blocks: [{ type: "divider" }], locale: "en" },
    kind: "input_notice",
    surfaceUserId: null,
    rendered: "open",
    uncertainRev: 0,
    uncertain: false,
    inherited: false,
    attempts: 0,
    ...over,
  });
  const decided = {
    locale: "en" as const,
    decidedVia: "web" as const,
    linkUrl: LINK,
    deciderSlackUserId: "U0DECIDER",
  };

  /** Runs one card through the real settle pass; returns every edit sent. */
  async function edited(
    claim: SurfaceCardClaim,
    card: SurfacePromptCard | null,
    turnWaits = false,
  ) {
    const calls: unknown[] = [];
    const batches = [[claim], []];
    const store = {
      markDue: async () => 0,
      markDueAt: async () => false,
      expireInflight: async () => 0,
      claim: async () => batches.shift() ?? [],
      card: async () => card,
      turnWaits: async () => turnWaits,
      beginSend: async () => new Date(0),
      finish: async (_f: unknown, sent: { rendered: string }) => {
        calls.push(["finish", sent.rendered]);
        return true;
      },
      skip: async () => {
        calls.push(["skip"]);
        return true;
      },
      uncertain: async () => {},
      defer: async () => true,
      abandon: async (_f: unknown, error: string) => {
        calls.push(["abandon", error]);
        return true;
      },
    } as unknown as SurfaceCardSettleStore;
    await settleSlackCards({
      store,
      slack: {
        updateMessage: async (_token: string, input: unknown) => {
          calls.push(["updateMessage", input]);
        },
      } as never,
      botToken: async () => "test-credential",
      logger: { info: () => {}, warn: () => {} },
      batchSize: 10,
      deadline: 1_000,
      now: () => 0,
    });
    return calls;
  }

  test("updateMessage arguments for each way a card is redrawn", async () => {
    const permissionDisplay = {
      kind: "permission",
      tool: "Bash",
      input: { command: "git status" },
      context: {},
      state: "answered",
      decision: "allow",
      remember: "session",
      decidedByUserId: "user-1",
      closedReason: null,
      createdAt: "2026-11-02T00:00:00Z",
      expiresAt: EXPIRES,
    };
    expectFixture("card-edits", {
      "settled-on-web": await edited(cardClaim({}), {
        ...decided,
        display: permissionDisplay,
      } as SurfacePromptCard),
      "unchanged-card-is-skipped": await edited(
        cardClaim({ rendered: "allowedSession" }),
        { ...decided, display: permissionDisplay } as SurfacePromptCard,
      ),
      "request-gone": await edited(cardClaim({}), null),
      "turn-notice-done": await edited(
        cardClaim({ dedupeKey: "reply:link-1:1" }),
        null,
      ),
      "turn-notice-still-waiting": await edited(
        cardClaim({ dedupeKey: "reply:link-1:1", rendered: "open" }),
        null,
        true,
      ),
    });
  });

  /** Runs one thread through the real status writer; returns its sends. */
  async function statusWritten(
    facts: SurfaceThreadStatusFacts,
    sentStatus: string | null = null,
  ) {
    const calls: unknown[] = [];
    const batches = [
      [
        {
          sessionLinkId: "link-1",
          sessionId: SESSION,
          workspaceId: "workspace-1",
          slackAppId: "app-1",
          channelId: "C0OPS",
          threadTs: "100.000100",
          claimToken: "claim-token-1",
          dirtyRev: 1,
          uncertainRev: 0,
          uncertain: false,
          inherited: false,
          sentStatus,
          sentAt: null,
        },
      ],
      [],
    ];
    const store = {
      expireInflight: async () => 0,
      claim: async () => batches.shift() ?? [],
      facts: async () => facts,
      beginSend: async () => new Date(0),
      finish: async () => true,
      skip: async () => {
        calls.push(["skip"]);
        return true;
      },
      uncertain: async () => {},
      defer: async () => true,
      disable: async () => true,
    } as unknown as SurfaceThreadStatusStore;
    await writeSlackThreadStatuses({
      store,
      slack: {
        setStatus: async (_token: string, input: unknown) => {
          calls.push(["setStatus", input]);
        },
      },
      botToken: async () => "test-credential",
      logger: { info: () => {}, warn: () => {} },
      batchSize: 10,
      deadline: 1_000,
      now: () => 0,
    });
    return calls;
  }

  test("setStatus arguments per session state", async () => {
    const facts = (
      over: Partial<SurfaceThreadStatusFacts>,
    ): SurfaceThreadStatusFacts => ({
      admissionState: "active",
      status: "idle",
      executionRevoked: false,
      unknownTurn: false,
      ...over,
    });
    expectFixture("status-writes", {
      running: await statusWritten(facts({ status: "running" })),
      "waiting-on-request": await statusWritten(
        facts({ status: "needs_input" }),
      ),
      closed: await statusWritten(facts({ admissionState: "closed" })),
      "unchanged-is-skipped": await statusWritten(facts({}), "active"),
    });
  });
});
