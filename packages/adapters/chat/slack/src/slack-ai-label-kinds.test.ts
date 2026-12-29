import { describe, expect, test } from "bun:test";
import {
  type RoutineLocalTime,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type TaskProposalId,
} from "@werft-ai/contracts";
import {
  SURFACE_OUTBOX_KIND_VALUES,
  type SurfaceAiLabel,
  type SurfaceCardClaim,
  type SurfaceCardSettleStore,
  type SurfaceOutboxClaim,
  type SurfaceOutboxKind,
  type SurfaceRoutineProposalCard,
} from "@werft-ai/platform";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { createRowDelivery } from "./outbox-delivery.ts";
import { slackAiLabelBlock, slackAiLabelText } from "./slack-ai-label.ts";
import { settleSlackCards } from "./slack-card-settle.ts";
import type { SlackBotSender, SlackSendResponse } from "./slack-config-api.ts";
import { slackCutLine } from "./slack-cut-line.ts";
import {
  SLACK_TEXT_MAX,
  slackOutboxAiLabel,
  slackOutboxPresentation,
  slackOutboxText,
} from "./slack-outbox-render.ts";
import { mapCodeAndText } from "./slack-presentation.ts";
import { slackTextSections } from "./slack-sections.ts";

// Every post under the agent's name ends with the AI line while its
// conversation rollout is `on`, and is as before while it is not.

// Whether each kind carries the line; a kind missing here fails the test.
const LINE: Partial<Record<SurfaceOutboxKind, boolean>> = {
  reply: true,
  welcome: true,
  progress: true,
  conversation_reply: true,
  task_proposal: true,
  routine_proposal: true,
  channel_introduction: true,
  look_around_post: true,
  look_around_proposal: true,
  thread_post: true,
  // Werft's own cards, which name who asked and no AI.
  input_notice: false,
  publish_notice: false,
  publish_dm: false,
  // Werft's own lines, shown grey with no AI line.
  notice: false,
  failure_notice: false,
  action_notice: false,
  model_notice: false,
  approval_dm: false,
  agent_admin_dm: false,
  channel_notice: false,
  channel_scope_notice: false,
  listen_change: false,
  emergency_stop_notice: false,
  routine_notice: false,
  budget_notice: false,
  finish_dm: false,
  handoff_line: false,
  // A person's own words under their name.
  instruction: false,
  input_mirror: false,
  // No words of its own.
  reaction: false,
  file_post: false,
};

const CARD_BLOCKS = [
  { type: "section", text: { type: "mrkdwn", text: "Approve the push?" } },
];

const ROUTINE_CARD: SurfaceRoutineProposalCard = {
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
};

// A person's own answer and draft: shown with the line whatever the rollout,
// naming the person the row was written for.
const ASKED = new Set<SurfaceOutboxKind>([
  "conversation_reply",
  "routine_proposal",
]);

const row = (
  kind: SurfaceOutboxKind,
  over: Partial<SurfaceOutboxClaim> = {},
): SurfaceOutboxClaim => ({
  id: `row-${kind}`,
  claimToken: "claim",
  attempts: 1,
  workspaceId: "ws-1",
  agentId: "agent-1",
  appId: "slack-app-1",
  installationId: "installation-1",
  kind,
  channelId: "C0ROOM1",
  threadTs: "1700000000.000100",
  surfaceUserId: kind === "notice" ? "U0A" : null,
  sessionId: "session-1",
  sessionLinkId: "link-1",
  body: {
    text: "Done.",
    locale: "ko",
    ...(kind === "input_notice" ? { blocks: CARD_BLOCKS } : {}),
    ...(kind === "routine_proposal" ? { routine_proposal: ROUTINE_CARD } : {}),
    ...(kind === "instruction" || kind === "input_mirror"
      ? { sender: { username: "Ada (web)" } }
      : {}),
  },
  dedupeKey: `${kind}:1`,
  ...over,
});

type Sent = {
  method: "post" | "ephemeral" | "edit" | "reaction" | "files";
  text?: string;
  blocks?: unknown[];
};

const OK: SlackSendResponse = {
  httpStatus: 200,
  retryAfterHeader: null,
  body: { ok: true, ts: "1700000000.000200" },
};

async function deliver(
  claim: SurfaceOutboxClaim,
  aiLabel: SurfaceAiLabel | undefined,
  options: {
    refuseBlocks?: boolean;
    progress?: { ts: string; reposted: boolean };
  } = {},
) {
  const sent: Sent[] = [];
  let refused = options.refuseBlocks === true;
  const send =
    (method: Sent["method"]) => async (_token: string, input: object) => {
      sent.push({ method, ...(input as Omit<Sent, "method">) });
      if (!refused || !("blocks" in input)) return OK;
      refused = false;
      return { ...OK, body: { ok: false, error: "invalid_blocks" } };
    };
  const delivery = createRowDelivery({
    slack: {
      postMessage: send("post") as SlackBotSender["postMessage"],
      postEphemeral: send("ephemeral") as SlackBotSender["postEphemeral"],
      editMessage: send("edit") as NonNullable<SlackBotSender["editMessage"]>,
      addReaction: send("reaction") as NonNullable<
        SlackBotSender["addReaction"]
      >,
      postFiles: send("files") as NonNullable<SlackBotSender["postFiles"]>,
      userImage: async () => null,
    },
    botToken: async () => "bot",
    consoleOrigin: "https://console.example",
  });
  const outcome = await delivery.direct({
    row: claim,
    attempts: 1,
    begin: async () => ({
      agentName: "Notes Agent",
      taskTitle: null,
      ...(aiLabel === undefined ? {} : { aiLabel }),
      ...(options.progress === undefined ? {} : { progress: options.progress }),
    }),
  });
  expect(outcome.kind).toBe("sent");
  return sent;
}

const ADA: SurfaceAiLabel = { requestedBy: "Ada" };

describe("the AI line on outbox rows", () => {
  // A post's text as an answer may be: words, escapes, Markdown, inline code
  // and fences, with runs long enough that a cut falls inside a word, inline
  // code or a fence, said again up to a length. Solid runs
  // have no space, so the cut must fall inside them.
  const word = fc.stringMatching(/^[a-z0-9]{1,12}$/);
  const pieceOf = (solid: boolean) =>
    fc.oneof(
      { weight: 6, arbitrary: word },
      { weight: 4, arbitrary: fc.constantFrom(" ", " ", "\n", "\n\n") },
      {
        weight: 2,
        arbitrary: fc.constantFrom("&", "<", ">", "*so*", "_so_", "🚀", "한글"),
      },
      {
        weight: 2,
        arbitrary: fc
          .array(word, { minLength: 1, maxLength: 8 })
          .map((words) => `\`${words.join(" ")}\``),
      },
      {
        weight: 2,
        arbitrary: fc
          .array(
            fc.array(word, { maxLength: 6 }).map((words) => words.join(" ")),
            { minLength: 1, maxLength: 6 },
          )
          .map((lines) => `\n\`\`\`\n${lines.join("\n")}\n\`\`\`\n`),
      },
      {
        weight: 1,
        arbitrary: fc
          .integer({ min: 1, max: 3_500 })
          .map((n) => (solid ? "x".repeat(n) : "xxxx ".repeat(n / 5 + 1))),
      },
      // Escaped five times as long, and pairs a cut must not split.
      {
        weight: 1,
        arbitrary: fc.integer({ min: 1, max: 3_500 }).map((n) => "&".repeat(n)),
      },
      {
        weight: 1,
        arbitrary: fc
          .integer({ min: 1, max: 2_000 })
          .map((n) => "🚀".repeat(n)),
      },
      {
        weight: 1,
        arbitrary: fc
          .integer({ min: 2_900, max: 3_100 })
          .map(
            (n) =>
              `\n\`\`\`\n${solid ? "a".repeat(n) : "aaaa ".repeat(n / 5)}\tkeep\n\`\`\`\n`,
          ),
      },
      {
        weight: 1,
        arbitrary: fc
          .integer({ min: 1, max: 2_000 })
          .map((n) => `\`${"z ".repeat(n)}\``),
      },
    );
  const answerOf = (solid: boolean, about: number) =>
    fc
      .tuple(
        fc.array(pieceOf(solid), { minLength: 1, maxLength: 30 }),
        fc.nat(40),
      )
      .map(([pieces, again]) => {
        const once = pieces.join("");
        const times = 1 + Math.min(again, Math.floor(about / once.length));
        return `go ${once.repeat(times)}`;
      });
  // A post goes out under every kind and rollout, each delivery about 30 ms
  // for 60 000 characters: shorter, Slack's 40 000 reached by the escapes of
  // an example. Every delivery runs the guard, whose link search slows with
  // a word's length squared (25 ms for 3000 characters): its runs have spaces.
  const post = answerOf(false, 12_000);
  // Only an answer is long enough for sections; every other kind goes
  // through the same cut, so short text covers its line.
  const LONG = new Set<SurfaceOutboxKind>([
    "reply",
    "conversation_reply",
    "thread_post",
  ]);
  const brief = fc
    .array(
      fc.oneof(
        word,
        fc.constantFrom(" ", "\n", "&", "<", "*so*", "🚀", "`so`"),
      ),
      { minLength: 1, maxLength: 20 },
    )
    .map((pieces) => `go ${pieces.join("")}`);
  const answer = answerOf(true, 60_000);

  // Slack's limits: a post's text, 50 blocks, 3000 characters a section.
  const withinLimits = (sent: Sent[]) => {
    for (const call of sent) {
      expect(call.text?.length ?? 0).toBeLessThanOrEqual(SLACK_TEXT_MAX);
      expect(call.blocks?.length ?? 0).toBeLessThanOrEqual(50);
      for (const block of (call.blocks ?? []) as {
        text?: { text: string };
      }[]) {
        expect(block.text?.text.length ?? 0).toBeLessThanOrEqual(3_000);
      }
    }
  };

  test("under every kind and rollout, the line is there once and whole only when the rollout is on, and no post passes Slack's limits", async () => {
    await assertProperty(
      fc.asyncProperty(
        post,
        brief,
        fc.constantFrom("ko", "ja", "en", undefined),
        // A requester's name as people write it, too long for the line too.
        fc.option(fc.stringMatching(/^[a-z ]{0,120}$/), { nil: null }),
        fc.boolean(),
        fc.boolean(),
        async (text, short, locale, requestedBy, refuseBlocks, edit) => {
          for (const kind of SURFACE_OUTBOX_KIND_VALUES) {
            const labelled = LINE[kind];
            if (labelled === undefined) {
              throw new Error(`decide the line of ${kind}`);
            }
            const progress = kind === "progress" && edit;
            // A card's blocks are the whole post: refused, the row fails.
            const refused =
              refuseBlocks &&
              kind !== "input_notice" &&
              kind !== "routine_proposal";
            const { locale: _, ...body } = row(kind).body;
            for (const on of [true, false]) {
              const sent = await deliver(
                row(kind, {
                  body: {
                    ...body,
                    text: LONG.has(kind) ? text : short,
                    ...(locale === undefined ? {} : { locale }),
                  },
                  ...(progress ? { progressKey: "build" } : {}),
                }),
                on ? { requestedBy } : undefined,
                {
                  refuseBlocks: refused,
                  ...(progress
                    ? { progress: { ts: "1700000000.000200", reposted: false } }
                    : {}),
                },
              );
              withinLimits(sent);
              // A conversation's answer only exists under `on`, and names
              // its own requester.
              if (!ASKED.has(kind) && !(on && labelled)) {
                for (const any of ["ko", "ja", "en"] as const) {
                  expect(JSON.stringify(sent)).not.toContain(
                    slackAiLabelText(any),
                  );
                }
                continue;
              }
              const last = sent.at(-1);
              expect(last?.text).toEndWith(`\n\n${slackAiLabelText(locale)}`);
              expect(last?.text?.split("Werft")).toHaveLength(2);
              // Whole, or cut and said so before the line.
              const said = last?.text?.slice(
                0,
                -`\n\n${slackAiLabelText(locale)}`.length,
              );
              if (LONG.has(kind) && said !== slackOutboxText({ text })) {
                expect(said).toEndWith(
                  `…\n\n${slackCutLine({ locale: locale ?? "en" })}`,
                );
              }
              if (last?.blocks === undefined || last.blocks.length === 0) {
                // Text alone only once Slack refused the blocks.
                expect(refused).toBe(true);
                continue;
              }
              expect(last.blocks.at(-1)).toEqual(
                slackAiLabelBlock(
                  locale,
                  ASKED.has(kind) ? undefined : (requestedBy ?? undefined),
                ),
              );
              expect(JSON.stringify(last.blocks).split("Werft")).toHaveLength(
                2,
              );
            }
          }
        },
      ),
      {
        runs: 12,
        examples: [
          ["Done.", "Done.", "ko", "Ada", false, false],
          ["Done.", "Done.", "ko", "Ada", true, true],
          ["Done.", "Done.", "ko", null, false, false],
          // The one run that reaches Slack's 40 000: the line's room in the cut.
          ["&".repeat(16_000), "Done.", "en", "Ada", false, false],
        ],
      },
    );
  });

  for (const kind of ["task_proposal", "look_around_proposal"] as const) {
    test(`a ${kind} goes out as its words in plain text over its proposal's [Start], the AI line last, and never as text alone`, () => {
      const proposalId = crypto.randomUUID() as TaskProposalId;
      const words =
        "The nightly build keeps failing, <@U0A>. I can look into it.";
      const claim = row(kind, {
        sessionId: null,
        sessionLinkId: null,
        body: {
          text: words,
          locale: "en",
          proposal_id: proposalId,
          starts: { changes: true, new_thread: false },
        },
      });
      const label = { requestedBy: null };
      expect(slackOutboxPresentation(claim, undefined, label)).toEqual({
        kind: "blocks",
        blocks: [
          // Plain text: what looks like a mention notifies no one.
          {
            type: "section",
            text: { type: "plain_text", text: words, emoji: false },
          },
          {
            type: "context",
            elements: [
              {
                type: "plain_text",
                text: "This task changes files, GitHub or another service.",
                emoji: false,
              },
              {
                type: "plain_text",
                text: "Once started, it goes on in this thread.",
                emoji: false,
              },
            ],
          },
          {
            type: "actions",
            elements: [
              expect.objectContaining({
                action_id: SLACK_INTERACTION_ACTIONS.proposalStart,
                value: JSON.stringify({ p: proposalId }),
                text: expect.objectContaining({
                  text: SLACK_NOTICE_MESSAGES.en.proposalStart,
                }),
              }),
              // Only-when-mentioned does not stop a look-around, so its card
              // never offers it.
              ...(kind === "look_around_proposal"
                ? []
                : [
                    expect.objectContaining({
                      action_id: SLACK_INTERACTION_ACTIONS.listenMentionOnly,
                      value: JSON.stringify({ p: proposalId }),
                      text: expect.objectContaining({
                        text: SLACK_NOTICE_MESSAGES.en.listenMentionOnly,
                      }),
                    }),
                  ]),
            ],
          },
          slackAiLabelBlock("en"),
        ],
        // Refused by Slack, the row fails: its words without the button
        // would be a proposal nobody can start.
        fallback: false,
      });
      // While the rollout is not on there is no line, and the button stays.
      const bare = slackOutboxPresentation(claim, undefined, undefined);
      expect(bare.kind === "blocks" ? bare.blocks.length : 0).toBe(3);
    });
  }

  test("a routine draft goes out as its card over its proposal's [Start], the AI line naming the person who asked, whatever the rollout", () => {
    const drafted = row("routine_proposal", {
      sessionId: null,
      sessionLinkId: null,
      body: {
        text: "Here is the routine you asked for.",
        locale: "en",
        requested_by: "Ada",
        routine_proposal: ROUTINE_CARD,
      },
    });
    const label = slackOutboxAiLabel(drafted);
    expect(label).toEqual({ requestedBy: "Ada" });
    const shown = slackOutboxPresentation(drafted, undefined, label);
    if (shown.kind !== "blocks") throw new Error("not blocks");
    expect(shown.fallback).toBe(false);
    expect(shown.blocks.at(-1)).toEqual(slackAiLabelBlock("en", "Ada"));
    expect(shown.blocks).toContainEqual(
      expect.objectContaining({
        type: "actions",
        elements: [
          expect.objectContaining({
            action_id: SLACK_INTERACTION_ACTIONS.routineProposalStart,
            value: JSON.stringify({ p: ROUTINE_CARD.id }),
          }),
        ],
      }),
    );
    expect(JSON.stringify(shown.blocks)).toContain("Nightly report");
    expect(JSON.stringify(shown.blocks)).toContain("Asia/Seoul");
    // A row with no card is no draft: it never shows a [Start].
    const bare = slackOutboxPresentation(
      row("routine_proposal", { body: { text: "Here it is." } }),
      undefined,
      label,
    );
    expect(JSON.stringify(bare)).not.toContain(
      SLACK_INTERACTION_ACTIONS.routineProposalStart,
    );
  });

  test("a row with no requester has the AI line alone, never a mention", async () => {
    const [sent] = await deliver(
      row("reply", { body: { text: "Done.", mention_user_ids: ["U0A"] } }),
      { requestedBy: null },
    );
    const line = sent?.blocks?.at(-1);
    expect(line).toEqual(slackAiLabelBlock(undefined));
    expect(JSON.stringify(line)).not.toContain("<@");
  });

  test("a model notice keeps its session link beside the line", async () => {
    const [sent] = await deliver(row("model_notice"), ADA);
    expect(JSON.stringify(sent?.blocks)).toContain(
      "https://console.example/sessions/session-1",
    );
  });

  const sections = async (text: string) => {
    const [sent] = await deliver(row("reply", { body: { text } }), ADA);
    const blocks = (sent?.blocks ?? []) as {
      type: string;
      text?: { text: string; verbatim?: boolean };
    }[];
    expect<unknown>(blocks.at(-1)).toEqual(slackAiLabelBlock(undefined, "Ada"));
    return blocks.slice(0, -1).map((block) => {
      expect(block.text?.verbatim).toBe(true);
      expect(block.text?.text.length).toBeLessThanOrEqual(3_000);
      return block.text?.text ?? "";
    });
  };

  test("text becomes sections Slack links no name in, bare URLs still links", async () => {
    expect(
      await sections(
        "#general @ada see https://example.com/a?x=1&y=2, `https://c.example`",
      ),
    ).toEqual([
      "#general @ada see <https://example.com/a?x=1&amp;y=2>, `https://c.example`",
    ]);
  });

  test("a link keeps its address when a word follows it with no space", async () => {
    expect(
      await sections(
        "[PR #5](https://c.example/a/5)에 올렸어요. (https://c.example/b_(c)).",
      ),
    ).toEqual([
      "PR #5 (<https://c.example/a/5>)에 올렸어요. (<https://c.example/b_(c)>).",
    ]);
  });

  // Where the escaping reads code in a text, and whether it is fenced.
  const codeIn = (text: string) => {
    const spans: { start: number; end: number; fence: boolean }[] = [];
    let at = 0;
    mapCodeAndText(
      text,
      (part) => {
        at += part.length;
        return part;
      },
      (code) => {
        spans.push({
          start: at,
          end: at + code.length,
          fence: code.startsWith("```"),
        });
        at += code.length;
        return code;
      },
    );
    return spans;
  };

  /**
   * Whether sections read back as the text they were cut from. A cut inside
   * code closes it and the next section opens it again; inline code is cut
   * only where it begins its section. A cut outside code stands for the line
   * break or space it falls on, inside code for a line break alone; space
   * that would be a section alone is left out, as Slack refuses one. Nothing
   * else is added or lost.
   */
  const readsBack = (text: string, pieces: string[]) => {
    const spans = codeIn(text);
    const within = (at: number) =>
      spans.find((span) => span.start < at && at < span.end);
    const from = (index: number, at: number, reopen: string): boolean => {
      const piece = pieces[index];
      if (piece === undefined) return at === text.length;
      if (!piece.startsWith(reopen)) return false;
      const said = piece.slice(reopen.length);
      const end = at + said.length;
      if (text.slice(at, end) === said && within(end) === undefined) {
        let space = end;
        while (text[space] === "\n" || text[space] === " ") space += 1;
        const least = space > end ? end + 1 : end;
        for (let next = space; next >= least; next -= 1) {
          if (from(index + 1, next, "")) return true;
        }
      }
      for (const [close, open] of [
        ["\n```", "```\n"],
        ["`", "`"],
      ] as const) {
        if (!said.endsWith(close)) continue;
        const cut = end - close.length;
        const span = within(cut);
        if (
          span !== undefined &&
          span.fence === (close !== "`") &&
          (span.fence || span.start <= at) &&
          text.slice(at, cut) === said.slice(0, -close.length) &&
          from(index + 1, text[cut] === "\n" ? cut + 1 : cut, open)
        ) {
          return true;
        }
      }
      return false;
    };
    return from(0, 0, "");
  };

  test("an answer of any length goes in sections within the limit that read back as its text, code closed and opened again at each cut and none of it lost", async () => {
    const code = `\`\`\`\n${"a".repeat(2_992)}\tKEEP\n\`\`\``;
    const spaced = `const value = "${"a ".repeat(2_000)} KEEP"`;
    await assertProperty(
      // The sections a labelled post's text goes in.
      fc.property(answer, (text) => {
        const pieces = (
          (slackTextSections(slackOutboxText({ text })) ?? []) as {
            text: { text: string; verbatim?: boolean };
          }[]
        ).map((block) => {
          expect(block.text.verbatim).toBe(true);
          expect(block.text.text.length).toBeLessThanOrEqual(3_000);
          return block.text.text;
        });
        expect(pieces.length).toBeGreaterThan(0);
        for (const piece of pieces) {
          // Never inside an escape such as `&amp;`, nor a surrogate pair.
          expect(piece).not.toMatch(/&[a-z]*$/);
          const last = piece.charCodeAt(piece.length - 1);
          expect(last >= 0xd800 && last < 0xdc00).toBe(false);
          const first = piece.charCodeAt(0);
          expect(first >= 0xdc00 && first < 0xe000).toBe(false);
        }
        expect(readsBack(slackOutboxText({ text }), pieces)).toBe(true);
      }),
      {
        runs: 60,
        examples: [
          ["word ".repeat(1_500).trim()],
          [`${"x".repeat(2_990)}&${"🚀".repeat(2_000)}`],
          [`\`\`\`\n${`${"y".repeat(99)}\n`.repeat(60)}\`\`\``],
          [code],
          [`\`\`\`\n${spaced}\n\`\`\``],
          [`\`${spaced}\``],
          [`${"a ".repeat(1_489)}\`printf *danger* ${"x".repeat(30)}\` end`],
          [`\`${"z ".repeat(2_000)}\``],
        ],
      },
    );
  });

  // The first was found by the property above. Both cuts once added a
  // backtick to the next section.
  test("a section's end between inline code and the backtick after it adds no backtick", () => {
    for (const text of [
      `${"x".repeat(2_985)}\`aa\`\`${"b".repeat(17)}\`${"x".repeat(50)}`,
      // A backtick of text right after the code, the cut between them.
      `${"x".repeat(2_992)}\`aa\`\`${"b".repeat(50)}`,
    ]) {
      const pieces = (
        (slackTextSections(text) ?? []) as { text: { text: string } }[]
      ).map((block) => block.text.text);
      expect(pieces.length).toBeGreaterThan(1);
      expect(readsBack(text, pieces)).toBe(true);
    }
  });

  test("a reply with a table never passes 50 blocks: one that would goes as text, with the line once", async () => {
    // Lines too long for two in a section: each a section of its own.
    const lines = (count: number, width: number) =>
      Array.from({ length: count }, () =>
        "yyyy ".repeat(width / 5).trimEnd(),
      ).join("\n");
    await assertProperty(
      fc.asyncProperty(
        fc.constantFrom("reply", "conversation_reply"),
        // How many of the sections go before the table.
        fc.nat(50),
        fc.integer({ min: 1_600, max: 2_990 }),
        async (kind, share, width) => {
          // The text around the table and the table itself, at the edge.
          for (const drawn of [49, 50, 51]) {
            const before = Math.min(share, drawn - 1);
            for (const on of [true, false]) {
              const sent = await deliver(
                row(kind, {
                  body: {
                    text: `${lines(before, width)}\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n${lines(drawn - 1 - before, width)}`,
                    locale: "en",
                  },
                }),
                on ? ADA : undefined,
              );
              withinLimits(sent);
              const [post] = sent;
              const table = post?.blocks?.some(
                (block) => (block as { type: string }).type === "table",
              );
              if (!on && kind === "reply") {
                expect(JSON.stringify(sent)).not.toContain("Werft");
                expect(table ?? false).toBe(drawn <= 50);
                continue;
              }
              expect(post?.text).toEndWith("\n\nAI agent · Werft");
              // The line takes a block of its own.
              expect(table ?? false).toBe(drawn < 50);
              if (post?.blocks === undefined) continue;
              expect(post.blocks.at(-1)).toEqual(
                slackAiLabelBlock("en", kind === "reply" ? "Ada" : undefined),
              );
            }
          }
        },
      ),
      {
        runs: 2,
        examples: [
          ["reply", 24, 2_990],
          ["conversation_reply", 24, 1_600],
        ],
      },
    );
  });

  test("a URL keeps the escapes it ends in, and stops at a bracket", async () => {
    expect(
      await sections("https://example.com/?a=1&. <https://b.example"),
    ).toEqual(["<https://example.com/?a=1&amp;>. &lt;<https://b.example>"]);
  });

  for (const kind of ["failure_notice", "notice"] as const) {
    test(`${kind}: a grey line with no AI line, its refused blocks going again as its words`, async () => {
      const sent = await deliver(row(kind), ADA, { refuseBlocks: true });
      expect(sent).toHaveLength(2);
      expect(sent[0]?.text).toBe("Done.");
      expect(sent[0]?.blocks).toEqual([
        {
          type: "context",
          elements: [{ type: "mrkdwn", text: "ℹ️ Done.", verbatim: true }],
        },
      ]);
      expect(sent[1]?.blocks).toBeUndefined();
      expect(sent[1]?.text).toBe("Done.");
    });
  }

  test("a conversation's Werft line is a grey line; its answer keeps the AI line", async () => {
    const line = row("conversation_reply", {
      body: { text: "Done.", locale: "ko", look: "notice" },
    });
    const [said] = await deliver(line, ADA);
    expect(said?.text).toBe("Done.");
    expect(said?.blocks).toEqual([
      {
        type: "context",
        elements: [{ type: "mrkdwn", text: "ℹ️ Done.", verbatim: true }],
      },
    ]);
    const [answer] = await deliver(row("conversation_reply"), ADA);
    expect(answer?.text).toEndWith("AI 에이전트 · Werft");
  });

  // Branch, repository and model names come from outside Werft: in the grey
  // line they read as the words they are, never as a link or a mention.
  test("words from outside in a grey line stay words; a bare URL is linked", async () => {
    const text =
      "Pushed to #release-notes by x@ada for acme/web on claude-x@2026 " +
      "@channel see https://github.com/acme/web/pull/7";
    const [said] = await deliver(
      row("action_notice", {
        body: { text, locale: "en", mention_user_ids: [] },
      }),
      ADA,
    );
    const line = (
      said?.blocks?.[0] as {
        elements: { type: string; text: string; verbatim?: boolean }[];
      }
    ).elements[0];
    expect(line?.verbatim).toBe(true);
    expect(line?.text).toBe(
      "ℹ️ Pushed to #release-notes by x@ada for acme/web on " +
        "claude-x@2026 see <https://github.com/acme/web/pull/7>",
    );
    expect(said?.text).not.toContain("@channel");
  });

  // The render joins the emoji to the text: the guard reads the line as
  // Slack will, not only the text before it.
  test("the guard reads the grey line as rendered, its emoji included", () => {
    const seen: string[] = [];
    const presentation = slackOutboxPresentation(
      row("notice", { body: { text: "Done.", locale: "en" } }),
      (text) => {
        seen.push(text);
        return text.replace("ℹ️ ", "read: ");
      },
    );
    expect(seen).toContain("ℹ️ Done.");
    expect(presentation).toEqual({
      kind: "blocks",
      blocks: [
        {
          type: "context",
          elements: [{ type: "mrkdwn", text: "read: Done.", verbatim: true }],
        },
      ],
      fallback: true,
    });
  });

  test("a card of Werft's keeps its own blocks and names who asked, no AI; a question is the agent's and has the AI line", async () => {
    const card = row("failure_notice", {
      body: { text: "Start fresh?", locale: "ko", blocks: CARD_BLOCKS },
    });
    const [said] = await deliver(card, ADA);
    const asked = {
      type: "context",
      elements: [{ type: "plain_text", text: "Ada 님 요청", emoji: false }],
    };
    expect(said?.blocks).toEqual([...CARD_BLOCKS, asked]);
    expect(said?.text).toBe("Start fresh?");
    const [permission] = await deliver(row("input_notice"), ADA);
    expect(permission?.blocks).toEqual([...CARD_BLOCKS, asked]);
    // Nobody asked: no line at all.
    const [unasked] = await deliver(row("input_notice"), {
      requestedBy: null,
    });
    expect(unasked?.blocks).toEqual(CARD_BLOCKS);
    const question = row("input_notice");
    question.body = { ...question.body, from: "agent" };
    const [put] = await deliver(question, ADA);
    expect(put?.blocks).toEqual([
      ...CARD_BLOCKS,
      slackAiLabelBlock("ko", "Ada"),
    ]);
  });

  test("a progress edit keeps the line, as blocks or as text when refused", async () => {
    const progress = { ts: "1700000000.000200", reposted: false };
    const claim = row("progress", { progressKey: "build" });
    const [edit] = await deliver(claim, ADA, { progress });
    expect(edit?.method).toBe("edit");
    expect(edit?.blocks?.at(-1)).toEqual(slackAiLabelBlock("ko", "Ada"));

    const again = await deliver(claim, ADA, { progress, refuseBlocks: true });
    expect(again.map((call) => call.method)).toEqual(["edit", "edit"]);
    expect(again[1]?.blocks).toEqual([]);
    expect(again[1]?.text).toEndWith("AI 에이전트 · Werft");
  });
});

describe("a redrawn card", () => {
  async function redraw(aiLabel: SurfaceAiLabel | undefined) {
    const claim: SurfaceCardClaim = {
      id: "card-1",
      claimToken: "claim",
      workspaceId: "ws-1",
      appId: "slack-app-1",
      sessionId: "session-1",
      channelId: "C0ROOM1",
      messageTs: "1700000000.000200",
      // A turn's notice from before the cards, still waiting.
      dedupeKey: "input:link-1:1",
      body: { text: "Approve?", blocks: CARD_BLOCKS, locale: "en" },
      kind: "input_notice",
      surfaceUserId: null,
      rendered: null,
      uncertainRev: 0,
      uncertain: false,
      inherited: false,
      attempts: 0,
      ...(aiLabel === undefined ? {} : { aiLabel }),
    };
    let claims = 0;
    const store = {
      expireInflight: async () => 0,
      markDue: async () => 0,
      claim: async () => (claims++ === 0 ? [claim] : []),
      turnWaits: async () => true,
      beginSend: async () => new Date(),
      finish: async () => true,
    } as Partial<SurfaceCardSettleStore> as SurfaceCardSettleStore;
    const sent: { text: string; blocks: unknown[] }[] = [];
    await settleSlackCards({
      store,
      slack: {
        updateMessage: async (_token, input) => void sent.push(input),
      },
      botToken: async () => "bot",
      logger: { info: () => {}, warn: () => {}, error: () => {} } as never,
      batchSize: 20,
      deadline: Date.now() + 60_000,
    });
    return sent[0];
  }

  test("ends with who asked under rollout on, as Werft's card", async () => {
    const card = await redraw(ADA);
    expect(card?.blocks).toEqual([
      ...CARD_BLOCKS,
      {
        type: "context",
        elements: [
          { type: "plain_text", text: "Requested by Ada", emoji: false },
        ],
      },
    ]);
    expect(card?.text).toBe("Approve?");
  });

  test("is as before while the rollout is off or shadow", async () => {
    const card = await redraw(undefined);
    expect(card).toMatchObject({ text: "Approve?", blocks: CARD_BLOCKS });
  });
});
