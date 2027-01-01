import { describe, expect, test } from "bun:test";
import type { UserLocale } from "@werft-ai/contracts";
import type {
  SurfaceOutboxBegun,
  SurfaceOutboxClaim,
  SurfaceOutboxKind,
  SurfacePromptCard,
} from "@werft-ai/platform";
import { maskForReader, REDACTED, SecretFilterError } from "@werft-ai/system";
import {
  fakeSecret,
  unsaid,
  whileChecksFail,
} from "@werft-ai/testkit/secret-shapes";
import { createRowDelivery } from "./outbox-delivery.ts";
import { createSlackBotApi } from "./slack-config-api.ts";
import { slackQuestionView, slackSettledCard } from "./slack-prompts.ts";
import { slackMaskedBody, slackMaskedRow } from "./slack-secret-mask.ts";

// Past the filter's size limit, so it answers with an error of its own.
const UNCHECKABLE = "a ".repeat(17 * 1024 * 1024);

const LANGUAGES = [
  ["ko", "[가린 키: GitHub]", "[가린 값]"],
  ["en", "[Hidden key: GitHub]", "[Hidden value]"],
  ["ja", "[伏せたキー: GitHub]", "[伏せた値]"],
] as const;

function slackThatRecords() {
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const slack = createSlackBotApi({
    apiUrl: "https://slack.test/api",
    fetch: (async (url: string, init: { body: string }) => {
      const method = new URL(url).pathname.split("/").at(-1) ?? "";
      calls.push({ method, body: JSON.parse(init.body) });
      return Response.json({
        ok: true,
        ts: "1700000000.000200",
        channel: "C0ROOM",
        view: { id: "V1" },
      });
    }) as unknown as typeof fetch,
  });
  return { slack, calls };
}

function rowOf(
  kind: SurfaceOutboxKind,
  body: SurfaceOutboxClaim["body"],
  over: Partial<SurfaceOutboxClaim> = {},
): SurfaceOutboxClaim {
  return {
    id: "row-1",
    claimToken: crypto.randomUUID(),
    attempts: 1,
    workspaceId: "ws-1",
    agentId: "agent-1",
    appId: "app-1",
    installationId: "installation-1",
    kind,
    channelId: "C0ROOM",
    threadTs: "1700000000.000100",
    surfaceUserId: null,
    sessionId: "session-1",
    sessionLinkId: null,
    body,
    dedupeKey: "row:1",
    ...over,
  };
}

async function deliver(
  row: SurfaceOutboxClaim,
  begins: true | SurfaceOutboxBegun = true,
) {
  const { slack, calls } = slackThatRecords();
  let begun = false;
  const sent = createRowDelivery({
    slack,
    botToken: async () => crypto.randomUUID(),
    consoleOrigin: null,
  }).direct({
    row,
    attempts: row.attempts,
    begin: async () => {
      begun = true;
      return begins;
    },
  });
  const outcome = await sent.catch((error: unknown) => error);
  return { outcome, calls, begun };
}

describe("what the outbox posts", () => {
  test.each(LANGUAGES)(
    "a reply in %s says what kind of key was there",
    async (locale, key, value) => {
      const pat = fakeSecret("github-pat");
      const password = fakeSecret("strong-password");
      const { calls } = await deliver(
        rowOf("reply", {
          locale,
          text: `token ${pat} and password=${password}, ${REDACTED}`,
        }),
      );
      const said = JSON.stringify(calls);
      expect(said).not.toContain(REDACTED);
      expect(said.includes(pat)).toBe(false);
      expect(said.includes(password)).toBe(false);
      expect(said).toContain(key);
      expect(said).toContain(value);
    },
  );

  test("a progress note is masked on its first post and on every edit", async () => {
    const pat = fakeSecret("github-pat");
    for (const [ts, method] of [
      [null, "chat.postMessage"],
      ["1700000000.000150", "chat.update"],
    ] as const) {
      const { calls } = await deliver(
        rowOf(
          "progress",
          { locale: "en", text: `Trying ${pat}` },
          { progressKey: "progress:l1" },
        ),
        {
          agentName: "agent",
          taskTitle: null,
          progress: { ts, reposted: false },
        },
      );
      expect(calls.map((call) => call.method)).toEqual([method]);
      expect(JSON.stringify(calls).includes(pat)).toBe(false);
      expect(JSON.stringify(calls)).toContain("[Hidden key: GitHub]");
    }
  });

  test("a secret across the cut of a long reply leaves no piece", async () => {
    const pat = fakeSecret("github-pat");
    for (const before of [2_980, 2_999, 3_970, 11_970, 38_970]) {
      const { calls } = await deliver(
        rowOf("reply", {
          locale: "en",
          text: `${"word ".repeat(before / 5)}${pat} ${"tail ".repeat(200)}`,
        }),
      );
      expect(JSON.stringify(calls).includes(pat.slice(0, 12))).toBe(false);
    }
  });

  test("a person's own words keep what they wrote, and the agent's do not", async () => {
    const pat = fakeSecret("github-pat");
    const body = {
      locale: "en" as const,
      text: `use ${pat}`,
      sender: { username: "Ada" },
    };
    const own = await deliver(rowOf("instruction", body));
    expect(JSON.stringify(own.calls).includes(pat)).toBe(true);
    for (const kind of [
      "reply",
      "notice",
      "failure_notice",
      "conversation_reply",
    ] as const) {
      const row = JSON.stringify(slackMaskedRow(rowOf(kind, body)));
      expect(row.includes(pat)).toBe(false);
    }
    for (const kind of ["instruction", "input_mirror"] as const) {
      expect(slackMaskedRow(rowOf(kind, body)).body).toBe(body);
    }
  });

  test("what a person approves or starts goes out as its card shows it", () => {
    const pat = fakeSecret("github-pat");
    const written = `token ${pat} and ${REDACTED}`;
    const shown = maskForReader(written, "en");
    expect(shown).toContain(REDACTED);
    const body = { locale: "en" as const, text: written };
    const schedule = { kind: "daily" as const, time: "09:00" };
    const post = slackMaskedRow(rowOf("thread_post", body));
    expect(post.body.text).toBe(shown);
    const own = { ...body, members_only: true as const };
    expect(slackMaskedRow(rowOf("thread_post", own)).body.text).toBe(
      "token [Hidden key: GitHub] and [Hidden value]",
    );
    const proposal = { ...body, proposal_id: crypto.randomUUID() } as never;
    expect(slackMaskedBody(proposal).text).toBe(shown);
    const sent = slackMaskedRow(rowOf("task_proposal", proposal));
    expect(sent.body.text).toBe(shown);
    const offered = slackMaskedBody({
      ...body,
      routine_proposal: {
        name: "n",
        instructions: written,
        schedule,
        time_zone: "Asia/Seoul",
      },
      proposals: [{ goal: written }],
    } as never);
    expect(offered).toMatchObject({
      text: "token [Hidden key: GitHub] and [Hidden value]",
      routine_proposal: { instructions: shown },
      proposals: [{ goal: shown }],
    });
  });

  test("a text that could not be checked is not posted, and the row is not begun", async () => {
    const { outcome, calls, begun } = await deliver(
      rowOf("reply", { locale: "en", text: UNCHECKABLE }),
    );
    expect(outcome).toBeInstanceOf(SecretFilterError);
    expect(calls).toEqual([]);
    expect(begun).toBe(false);
  });

  test("a text there was no time to check here is posted all the same, with its secret hidden", async () => {
    const pat = fakeSecret("github-pat");
    const text = `${"An ordinary line of an answer.\n".repeat(200)}${pat}`;
    const { calls, begun } = await whileChecksFail(() =>
      deliver(rowOf("reply", { locale: "en", text })),
    );
    expect(begun).toBe(true);
    const said = JSON.stringify(calls);
    expect(said.includes(pat)).toBe(false);
    expect(said).toContain("An ordinary line of an answer.");
    expect(said).toContain("[Hidden key: GitHub]");
  });

  test("Werft's link and what a button sends back stay as they are", () => {
    const pat = fakeSecret("github-pat");
    const link_url = `https://werft.example/sessions/1?token=${pat}`;
    const button = {
      type: "button",
      action_id: pat,
      value: pat,
      url: link_url,
    };
    const masked = slackMaskedBody({
      text: "Done.",
      link_url,
      blocks: [{ ...button, text: { type: "plain_text", text: pat } }],
    });
    const kept = JSON.stringify({
      text: "Done.",
      link_url,
      blocks: [
        {
          ...button,
          text: { type: "plain_text", text: "[Hidden key: GitHub]" },
        },
      ],
    });
    // Compared as told, not shown: these keep the value on purpose.
    expect(unsaid(JSON.stringify(masked), pat)).toBe(unsaid(kept, pat));
  });
});

describe("every call that shows words", () => {
  const place = { channelId: "C0ROOM", threadTs: "", ts: "1700000000.000200" };

  test("hides a secret in its text, its blocks and its view, whoever makes it", async () => {
    const { slack, calls } = slackThatRecords();
    const pat = fakeSecret("github-pat");
    const text = `here: ${pat}`;
    const blocks = [{ type: "section", text: { type: "mrkdwn", text } }];
    const view = { type: "modal", blocks };
    const message = { ...place, text, blocks };
    const edit = slack.editMessage;
    if (edit === undefined || slack.publishView === undefined) {
      throw new Error("the client edits and publishes");
    }
    await slack.postMessage("t", message);
    await edit("t", message);
    await slack.updateMessage("t", message);
    await slack.postEphemeral("t", { ...message, userId: "U1" });
    await slack.openView("t", { triggerId: "1", view });
    await slack.pushView("t", { triggerId: "1", view });
    await slack.updateView("t", { viewId: "V1", view });
    await slack.publishView("t", { userId: "U1", view });
    expect(calls.map(({ method }) => method).sort()).toEqual([
      "chat.postEphemeral",
      "chat.postMessage",
      "chat.update",
      "chat.update",
      "views.open",
      "views.publish",
      "views.push",
      "views.update",
    ]);
    for (const { method, body } of calls) {
      expect([method, JSON.stringify(body).includes(pat)]).toEqual([
        method,
        false,
      ]);
      expect(JSON.stringify(body)).toContain("[Hidden key: GitHub]");
    }
  });

  test("leaves what signs a window's note as it is, whatever it looks like", async () => {
    const { slack, calls } = slackThatRecords();
    const view = { type: "modal", external_id: fakeSecret("github-pat") };
    await slack.updateView("t", { viewId: "V1", view });
    expect(calls[0]?.body.view).toEqual(view);
  });

  test("sends nothing it could not check", async () => {
    const { slack, calls } = slackThatRecords();
    await expect(
      slack.postMessage("t", { ...place, text: UNCHECKABLE }),
    ).rejects.toBeInstanceOf(SecretFilterError);
    await expect(
      slack.updateMessage("t", { ...place, text: UNCHECKABLE, blocks: [] }),
    ).rejects.toBeInstanceOf(SecretFilterError);
    expect(calls).toEqual([]);
  });
});

describe("a card drawn from the stored request", () => {
  const card = (locale: UserLocale, input: unknown): SurfacePromptCard => ({
    locale,
    decidedVia: "slack",
    linkUrl: null,
    deciderSlackUserId: "U0DECIDER",
    display: {
      kind: "permission",
      tool: "Bash",
      input,
      context: {},
      expiresAt: "2026-12-27T00:00:00.000Z",
      state: "resolved",
      decision: "allow",
      remember: null,
    } as never,
  });

  test.each(LANGUAGES)("in %s hides the command's secret", (locale, key) => {
    const pat = fakeSecret("github-pat");
    const drawn = JSON.stringify(
      slackSettledCard(card(locale, { command: `gh auth login ${pat}` })),
    );
    expect(drawn.includes(pat)).toBe(false);
    expect(drawn).toContain(key);
  });

  test("leaves no piece of one the summary would cut", () => {
    const pat = fakeSecret("github-pat");
    for (let before = 0; before < 400; before += 10) {
      const command = `${"x ".repeat(before / 2)}${pat} end`;
      const drawn = JSON.stringify(slackSettledCard(card("en", { command })));
      expect(drawn.includes(pat.slice(0, 12))).toBe(false);
    }
  });

  test("a question's window hides it before a label is cut", () => {
    const pat = fakeSecret("github-pat");
    for (let before = 0; before < 2_010; before += 30) {
      const prompt = `${"x ".repeat(before / 2)}${pat}?`;
      const view = slackQuestionView(
        [
          {
            prompt,
            options: [{ label: `use ${pat}` }],
            allow_free_text: false,
            multi_select: false,
          } as never,
        ],
        {} as never,
        "en",
      );
      expect(JSON.stringify(view).includes(pat.slice(0, 12))).toBe(false);
    }
  });
});
