import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { playChat } from "../scripts/seat-load/company-chat.ts";
import { apiErrorRow } from "../scripts/seat-load/report.ts";
import { parseScenario, rngOf } from "../scripts/seat-load/scenario.ts";

const root = join(import.meta.dir, "..");
const sceneDir = join(root, "scripts/seat-load/scenarios");

describe("seat-load scenes", () => {
  test("every scene file parses and is named after its id", async () => {
    const files = (await readdir(sceneDir))
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(files).toHaveLength(13);
    for (const file of files) {
      const parsed = parseScenario(
        JSON.parse(await readFile(join(sceneDir, file), "utf8")),
      );
      expect(`${parsed.id}.json`).toBe(file);
    }
  });
});

describe("seat-load result", () => {
  test("main.ts still writes run.rows.launches with reserved and claimed", async () => {
    // The shape warm-replay reads; main.ts has no exported result type.
    const main = await readFile(
      join(root, "scripts/seat-load/main.ts"),
      "utf8",
    );
    expect(main).toContain(
      "'launches', coalesce((select json_agg(json_build_object('session_id', w.session_id,",
    );
    expect(main).toMatch(/'reserved', \$\{epoch\("w\.slot_reserved_at"\)\}/);
    expect(main).toMatch(
      /'claimed', \(select \$\{epoch\("min\(a\.started_at\)"\)\}/,
    );
    expect(main).toMatch(/\n {2}run: \{\n[\s\S]*?\n {4}rows,\n {2}\},\n/);
  });
});

describe("the fake model's delay is off unless a load run sets it", () => {
  test("no product compose file sets FAKE_MESSAGES_LATENCY or FAKE_MESSAGES_BUCKET; the e2e overlay passes them through empty", async () => {
    const infra = (await readdir(join(root, "infra"))).filter((f) =>
      f.endsWith(".yml"),
    );
    for (const file of infra) {
      const text = await readFile(join(root, "infra", file), "utf8");
      expect(text).not.toContain("FAKE_MESSAGES_LATENCY");
      expect(text).not.toContain("FAKE_MESSAGES_BUCKET");
    }
    const e2e = await readFile(join(root, "tests/e2e/compose.yml"), "utf8");
    expect(e2e).toMatch(/FAKE_MESSAGES_LATENCY: \$\{FAKE_MESSAGES_LATENCY:-\}/);
    expect(e2e).toMatch(/FAKE_MESSAGES_BUCKET: \$\{FAKE_MESSAGES_BUCKET:-\}/);
    expect(
      e2e.match(/EXECUTION_SLOT_LIMIT: \$\{E2E_EXECUTION_SLOT_LIMIT:-18\}/g),
    ).toHaveLength(2);
  });
});

describe("seat-load company scenes", () => {
  describe("playChat's events", () => {
    // One mention at scene second 0, to an events endpoint answering `statuses` in turn.
    // "no answer": the mock got none from the endpoint. Waits of 60 s or more
    // are recorded and skipped, the clock moved on by them; `answerFirst`
    // posts the agent's answer on the first try, so a mention whose every
    // try fails still ends the play.
    const playOne = async (
      statuses: (number | "no answer")[],
      answerFirst = false,
    ) => {
      const agentId = crypto.randomUUID();
      const sent: Record<string, unknown>[] = [];
      const posted: { method: string; channelId: string; threadTs: string }[] =
        [];
      const errors: ReturnType<typeof apiErrorRow>[] = [];
      const waits: number[] = [];
      const realFetch = globalThis.fetch;
      const realSleep = Bun.sleep;
      const realNow = Date.now;
      let skippedMs = 0;
      Date.now = () => realNow() + skippedMs;
      (Bun as { sleep: unknown }).sleep = (ms: number) => {
        if (ms < 60_000) return realSleep(ms);
        waits.push(ms);
        skippedMs += ms;
        return Promise.resolve();
      };
      globalThis.fetch = (async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1],
      ) => {
        const url = new URL(String(input));
        if (url.pathname === "/fake/events") {
          const body = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          > & { event: { channel: string; ts: string } };
          const status = statuses[sent.length] ?? 200;
          sent.push(body);
          if (status === 200 || (answerFirst && sent.length === 1))
            posted.push({
              method: "chat.postMessage",
              channelId: body.event.channel,
              threadTs: body.event.ts,
            });
          if (status === "no answer")
            return new Response("fetch failed", { status: 500 });
          return Response.json({ ok: true, status });
        }
        if (url.pathname === "/fake/messages")
          return Response.json({
            messages: posted.slice(Number(url.searchParams.get("after"))),
          });
        return new Response("not found", { status: 404 });
      }) as typeof fetch;
      try {
        const startedMs = Date.now();
        const chat = await playChat({
          slackUrl: "http://slack.test",
          chat: {
            slots: 1,
            channels: 1,
            people: 1,
            mentions: [[0, 0]],
            posts: [],
            replies: [],
          },
          channels: [{ agentId, appId: "A1", id: "C1" }],
          tag: "abc",
          startedMs,
          stopAtMs: startedMs + 200,
          random: rngOf(1),
          onError: (error) =>
            errors.push(apiErrorRow(error, startedMs, startedMs)),
        });
        return { agentId, sent, errors, waits, chat };
      } finally {
        globalThis.fetch = realFetch;
        (Bun as { sleep: unknown }).sleep = realSleep;
        Date.now = realNow;
      }
    };

    test("an event the endpoint answers 503 goes again with retry_num 1 and the same event_id, and the 503 is an API error", async () => {
      const { agentId, sent, errors, chat } = await playOne([503, 200]);
      expect(
        sent.map((body) => [body.url, body.event_id, body.retry_num]),
      ).toEqual([
        [`http://api:3000/v1/slack/events/${agentId}`, "Evabc1", undefined],
        [`http://api:3000/v1/slack/events/${agentId}`, "Evabc1", 1],
      ]);
      expect(errors).toEqual([
        { t_sec: 0, route: "POST /v1/slack/events/:id", status: 503 },
      ]);
      expect(
        chat.mentions.map((m) =>
          m.responses.map((r) => [r.retry_num, r.status]),
        ),
      ).toEqual([
        [
          [0, 503],
          [1, 200],
        ],
      ]);
      expect(chat.answered).toBe(1);
    }, 15_000);

    test("an event the endpoint takes goes once, with no retry_num", async () => {
      const { sent, errors, chat } = await playOne([200]);
      expect(sent.map((body) => [body.event_id, body.retry_num])).toEqual([
        ["Evabc1", undefined],
      ]);
      expect(errors).toEqual([]);
      expect(
        chat.mentions.map((m) =>
          m.responses.map((r) => [r.retry_num, r.status]),
        ),
      ).toEqual([[[0, 200]]]);
    }, 15_000);

    test("an event the endpoint never takes goes four times as Slack sends it: retry_num 1 at once, 2 after 60 s, 3 after 300 s, one event_id, four API errors", async () => {
      const { sent, errors, waits, chat } = await playOne(
        [503, 503, 503, 503],
        true,
      );
      expect(sent.map((body) => [body.event_id, body.retry_num])).toEqual([
        ["Evabc1", undefined],
        ["Evabc1", 1],
        ["Evabc1", 2],
        ["Evabc1", 3],
      ]);
      expect(waits).toEqual([60_000, 300_000]);
      expect(errors).toEqual(
        Array(4).fill({
          t_sec: 0,
          route: "POST /v1/slack/events/:id",
          status: 503,
        }),
      );
      expect(
        chat.mentions.map((m) =>
          m.responses.map((r) => [r.retry_num, r.status]),
        ),
      ).toEqual([
        [
          [0, 503],
          [1, 503],
          [2, 503],
          [3, 503],
        ],
      ]);
      // The scene ended 0.2 s in: retries 2 and 3 went 60 s and 360 s on.
      expect(chat.retries_after_end).toEqual({
        retries: 2,
        last_retry_sec: chat.mentions[0]?.responses[3]?.t_sec,
      });
      expect(chat.retries_after_end.last_retry_sec).toBeGreaterThanOrEqual(360);
      expect(chat.retries_after_end.last_retry_sec).toBeLessThan(361);
    }, 15_000);

    test("a 500, a 429 and no answer at all are sent again just as a 503 is", async () => {
      for (const status of [500, 429] as const) {
        const { sent, errors } = await playOne(Array(4).fill(status), true);
        expect(sent.map((body) => body.retry_num)).toEqual([
          undefined,
          1,
          2,
          3,
        ]);
        expect(errors.map((e) => e.status)).toEqual([
          status,
          status,
          status,
          status,
        ]);
      }
      const { sent, errors, chat } = await playOne(
        Array(4).fill("no answer"),
        true,
      );
      expect(sent.map((body) => body.retry_num)).toEqual([undefined, 1, 2, 3]);
      expect(errors).toEqual(
        Array(4).fill({ t_sec: 0, route: "POST /fake/events", status: 500 }),
      );
      expect(chat.mentions[0]?.responses.map((r) => r.status)).toEqual([
        null,
        null,
        null,
        null,
      ]);
    }, 15_000);
  });

  test("E2E_SLACK publishes the mock Slack on loopback only, and no product compose file does", async () => {
    const run = await readFile(join(root, "tests/e2e/run.sh"), "utf8");
    expect(run).toContain(
      "slack_files=(-f infra/compose.mock-slack.yml -f infra/compose.conversation-runtime.yml -f tests/e2e/compose.slack.yml)",
    );
    expect(run).toContain(
      'export E2E_SLACK_URL="http://127.0.0.1:$(dc port mock-slack 4020',
    );
    const overlay = await readFile(
      join(root, "tests/e2e/compose.slack.yml"),
      "utf8",
    );
    expect(overlay).toContain('- "127.0.0.1::4020"');
    const mockSlack = await readFile(
      join(root, "infra/compose.mock-slack.yml"),
      "utf8",
    );
    expect(mockSlack).not.toMatch(/^\s*ports:/m);
  });
});
