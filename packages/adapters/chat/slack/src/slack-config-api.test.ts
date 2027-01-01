import { describe, expect, test } from "bun:test";
import { type AddressInfo, createServer } from "node:net";
import { SLACK_CHANNEL_THREAD_TS } from "@werft-ai/contracts";
import {
  createSlackBotApi,
  createSlackConfigApi,
  SlackApiError,
} from "./slack-config-api.ts";

const INPUT = {
  clientId: "9000.1",
  clientSecret: crypto.randomUUID(),
  code: crypto.randomUUID(),
  redirectUri: "https://console.example.ts.net/agents/a/slack/callback",
};

async function failureOf(
  answer: () => Response | Promise<Response>,
  call: (api: ReturnType<typeof createSlackConfigApi>) => Promise<unknown> = (
    api,
  ) => api.exchangeInstallCode(INPUT),
) {
  const api = createSlackConfigApi({
    apiUrl: "http://slack.invalid/api",
    fetch: (async () => answer()) as unknown as typeof fetch,
  });
  const error = await call(api).then(
    () => null,
    (caught: unknown) => caught,
  );
  if (!(error instanceof SlackApiError)) throw new Error("no SlackApiError");
  for (const value of [INPUT.clientSecret, INPUT.code]) {
    expect(`${error.message} ${error.code}`.includes(value)).toBe(false);
  }
  return {
    method: error.method,
    failure: error.failure,
    httpStatus: error.httpStatus,
    code: error.code,
    answered: error.answered,
  };
}

describe("chat.postEphemeral", () => {
  async function bodyOf(threadTs: string) {
    const bodies: unknown[] = [];
    await createSlackBotApi({
      apiUrl: "http://slack.invalid/api",
      fetch: (async (_url: string, init: RequestInit) => {
        bodies.push(JSON.parse(String(init.body)));
        return Response.json({ ok: true, message_ts: "200.000200" });
      }) as unknown as typeof fetch,
    }).postEphemeral("xoxb-fixture", {
      channelId: "C0OPS",
      userId: "U0READER",
      threadTs,
      text: "This channel is waiting for approval.",
    });
    return bodies[0];
  }

  test("goes in the thread it names", async () => {
    expect(await bodyOf("100.000100")).toMatchObject({
      channel: "C0OPS",
      user: "U0READER",
      thread_ts: "100.000100",
    });
  });

  test("names no thread for the channel itself", async () => {
    const body = await bodyOf("");
    expect(body).toMatchObject({ channel: "C0OPS", user: "U0READER" });
    expect(body).not.toHaveProperty("thread_ts");
  });
});

describe("views.publish", () => {
  test("draws the Home tab for the one person it names", async () => {
    const calls: { url: string; body: unknown }[] = [];
    await createSlackBotApi({
      apiUrl: "http://slack.invalid/api",
      fetch: (async (url: string, init: RequestInit) => {
        calls.push({ url, body: JSON.parse(String(init.body)) });
        return Response.json({ ok: true, view: { id: "V0HOME" } });
      }) as unknown as typeof fetch,
    }).publishView?.("xoxb-fixture", {
      userId: "U0READER",
      view: { type: "home", blocks: [] },
    });
    expect(calls).toEqual([
      {
        url: "http://slack.invalid/api/views.publish",
        body: { user_id: "U0READER", view: { type: "home", blocks: [] } },
      },
    ]);
  });
});

describe("what a read of channels takes from Slack's answer", () => {
  const answering = (answer: object) =>
    createSlackBotApi({
      apiUrl: "http://slack.invalid/api",
      fetch: (async () =>
        Response.json({ ok: true, ...answer })) as unknown as typeof fetch,
    });

  test("a channel's history says there is more when Slack says so, or sent more than was asked for", async () => {
    const posts = ["300.1", "200.1", "100.1"].map((ts) => ({ ts, text: "t" }));
    for (const [sent, hasMore, more] of [
      [2, false, false],
      [2, true, true],
      [3, false, true],
    ] as const) {
      const read = await answering({
        messages: posts.slice(0, sent),
        has_more: hasMore,
      }).channelHistory("xoxb-fixture", {
        channelId: "C0OPS",
        oldest: "0",
        latest: "900",
        limit: 2,
      });
      expect(read.messages).toHaveLength(2);
      expect(read.more).toBe(more);
    }
  });

  test("a thread's post with files is a post like any other, its files named", async () => {
    const post = { ts: "100.1", user: "U1", text: "the plan" };
    const { messages } = await answering({
      messages: [
        post,
        { ...post, subtype: "file_share", files: [{ id: "F1", name: "n" }] },
      ],
    }).threadReplies("xoxb-fixture", {
      channelId: "C0OPS",
      threadTs: "100.1",
      limit: 2,
    });
    expect(messages).toStrictEqual([
      post,
      {
        ...post,
        text: "the plan\n\n\u{1F4CE} n",
        files: [{ id: "F1", name: "n" }],
      },
    ]);
  });

  test("a whole channel's posts are paged only when asked from a time", async () => {
    const api = answering({
      messages: [{ ts: "100.1", user: "U1", text: "hi" }],
      response_metadata: { next_cursor: "older" },
    });
    const ask = {
      channelId: "D0DM",
      threadTs: SLACK_CHANNEL_THREAD_TS,
      limit: 1,
    };
    const last = await api.threadReplies("xoxb-fixture", ask);
    const since = await api.threadReplies("xoxb-fixture", {
      ...ask,
      oldest: "90.1",
    });
    expect([last.nextCursor, since.nextCursor]).toEqual([null, "older"]);
  });

  test("a found post names its channel, author and thread where Slack did", async () => {
    const post = {
      team_id: "T1",
      channel_id: "C0OPS",
      message_ts: "100.1",
      content: "words",
    };
    const found = await answering({
      results: {
        messages: [
          { ...post, channel_name: "ops", author_user_id: "U1" },
          { ...post, is_author_bot: true },
          {
            ...post,
            permalink:
              "https://acme.slack.com/archives/C0OPS/p1001?thread_ts=90.5&cid=C0OPS",
          },
        ],
      },
    }).searchPublicMessages("xoxb-fixture", { query: "words", pass: "given" });
    const read = {
      teamId: "T1",
      channelId: "C0OPS",
      ts: "100.1",
      text: "words",
    };
    expect(found).toStrictEqual([
      { ...read, channelName: "ops", user: "U1" },
      { ...read, subtype: "bot_message" },
      { ...read, threadTs: "90.5" },
    ]);
  });
});

describe("conversations.open", () => {
  const openWith = (answer: unknown) => {
    const calls: { url: string; body: string }[] = [];
    const api = createSlackBotApi({
      apiUrl: "http://slack.invalid/api",
      fetch: (async (url: string, init: RequestInit) => {
        calls.push({ url, body: String(init.body) });
        return Response.json(answer);
      }) as unknown as typeof fetch,
    });
    return {
      calls,
      open: () => api.openDirectMessage("xoxb-fixture", "U0ADA"),
    };
  };

  test("opens the app's DM with that one person and gives its D channel", async () => {
    const { calls, open } = openWith({ ok: true, channel: { id: "D0ADA" } });
    expect(await open()).toBe("D0ADA");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toEndWith("/conversations.open");
    expect(new URLSearchParams(calls[0]?.body).get("users")).toBe("U0ADA");
  });

  test("an answer naming no DM channel is no answer to post into", async () => {
    for (const channel of [{ id: "C0OPS" }, {}]) {
      const { open } = openWith({ ok: true, channel });
      await expect(open()).rejects.toThrow();
    }
  });

  test("a refusal is Slack's answer, with its code", async () => {
    const { open } = openWith({ ok: false, error: "missing_scope" });
    const error = await open().then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(SlackApiError);
    expect(error).toMatchObject({ code: "missing_scope", answered: true });
  });
});

describe("conversations.info for a session's start channel", () => {
  test.each([
    ["a public channel", { is_private: false }, false],
    ["a private channel", { is_private: true }, true],
    ["an answer with no is_private", {}, true],
    ["a group DM", { is_private: false, is_mpim: true }, true],
  ])("%s", async (_, flags, isPrivate) => {
    const api = createSlackBotApi({
      apiUrl: "http://slack.invalid/api",
      fetch: (async () =>
        Response.json({
          ok: true,
          channel: { id: "C0OPS", name: "ops", ...flags },
        })) as unknown as typeof fetch,
    });
    expect(await api.channelNamed?.("xoxb-fixture", "C0OPS")).toEqual({
      name: "ops",
      isPrivate,
    });
  });
});

describe("the bot token's scopes", () => {
  const scopesOf = (headers: Record<string, string>) =>
    createSlackConfigApi({
      apiUrl: "http://slack.invalid/api",
      fetch: (async () =>
        Response.json(
          { ok: true, user_id: "U1", team_id: "T1" },
          { headers },
        )) as unknown as typeof fetch,
    }).botScopes("xoxb-fixture");

  test("come from auth.test's X-OAuth-Scopes header, trimmed", async () => {
    expect(
      await scopesOf({ "X-OAuth-Scopes": "chat:write, reactions:write,," }),
    ).toEqual(["chat:write", "reactions:write"]);
  });

  test("are not known when Slack sends no header", async () => {
    expect(await scopesOf({})).toBeNull();
  });
});

describe("a post over a connection Slack closes", () => {
  /** Answers `answers` posts on a connection, then closes it as the next comes. */
  async function closing(answers: number) {
    const received: string[] = [];
    const server = createServer((socket) => {
      let taken = "";
      let served = 0;
      socket.on("error", () => {});
      socket.on("data", (bytes) => {
        taken += bytes.toString();
        const text = /"text":"([^"]*)"/.exec(taken)?.[1];
        if (text === undefined) return;
        taken = "";
        if (served === answers) {
          // Closed before the post was read, unless it was never answered.
          if (answers === 0) received.push(text);
          socket.destroy();
          return;
        }
        served += 1;
        received.push(text);
        const body = JSON.stringify({ ok: true, ts: "1.1", view: { id: "V" } });
        socket.write(
          `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`,
        );
      });
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    const api = createSlackBotApi({ apiUrl: `http://127.0.0.1:${port}` });
    const post = (text: string) =>
      api.postMessage("", { channelId: "C0ROOM", threadTs: "", text });
    return { api, received, post, server };
  }

  test("none is lost to one left idle, and none is sent twice", async () => {
    const { received, post, server } = await closing(1);
    try {
      for (const text of ["one", "two", "three"]) {
        expect((await post(text)).httpStatus).toBe(200);
      }
      expect(received).toEqual(["one", "two", "three"]);
    } finally {
      server.close();
    }
  });

  test("a window opens and is filled, and a post is changed, each once", async () => {
    const { api, received, server } = await closing(1);
    const view = (text: string) => ({ view: { text } });
    try {
      for (const text of ["one", "two"]) {
        await api.openView?.("", { triggerId: "t", ...view(`open ${text}`) });
        await api.pushView?.("", { triggerId: "t", ...view(`push ${text}`) });
        await api.updateView?.("", { viewId: "V", ...view(`fill ${text}`) });
        await api.publishView?.("", { userId: "U", ...view(`home ${text}`) });
        await api.updateMessage?.("", {
          channelId: "C0ROOM",
          ts: "1.1",
          text: `change ${text}`,
          blocks: [],
        });
      }
      const each = ["open", "push", "fill", "home", "change"];
      expect(received).toEqual([
        ...each.map((what) => `${what} one`),
        ...each.map((what) => `${what} two`),
      ]);
    } finally {
      server.close();
    }
  });

  test("one Slack took and did not answer is not sent again", async () => {
    const { received, post, server } = await closing(0);
    try {
      const error = await post("one").catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(SlackApiError);
      expect((error as SlackApiError).answered).toBe(false);
      expect(received).toEqual(["one"]);
    } finally {
      server.close();
    }
  });
});

describe("how an oauth.v2.access call failed", () => {
  test("no answer is unreachable, with no status", async () => {
    expect(
      await failureOf(() => {
        throw new TypeError("fetch failed");
      }),
    ).toEqual({
      method: "oauth.v2.access",
      failure: "unreachable",
      httpStatus: null,
      code: "unreachable",
      answered: false,
    });
  });

  test("a non-JSON 5xx is http_status with that status", async () => {
    expect(
      await failureOf(
        () => new Response("<html>Bad Gateway</html>", { status: 502 }),
      ),
    ).toMatchObject({
      failure: "http_status",
      httpStatus: 502,
      code: "http_502",
      answered: false,
    });
  });

  test("ok:false is Slack's error code, answered unless the status is 5xx", async () => {
    expect(
      await failureOf(() =>
        Response.json({ ok: false, error: "invalid_code" }),
      ),
    ).toMatchObject({
      failure: "slack_error",
      httpStatus: 200,
      code: "invalid_code",
      answered: true,
    });
    expect(
      await failureOf(() =>
        Response.json({ ok: false, error: "internal_error" }, { status: 503 }),
      ),
    ).toMatchObject({
      failure: "slack_error",
      httpStatus: 503,
      code: "internal_error",
      answered: false,
    });
  });

  test("Slack's own error is slack_error even when it reads like one of ours", async () => {
    for (const reserved of ["timeout", "unreachable", "unexpected_answer"]) {
      expect(
        await failureOf(() => Response.json({ ok: false, error: reserved })),
      ).toMatchObject({ failure: "slack_error", code: reserved });
    }
  });

  test("ok:false with no readable error is http_status", async () => {
    expect(
      await failureOf(() =>
        Response.json({ ok: false, error: "Not A Code" }, { status: 503 }),
      ),
    ).toMatchObject({
      failure: "http_status",
      httpStatus: 503,
      code: "http_503",
      answered: false,
    });
  });

  test("a 429 is Slack's ratelimited, answered", async () => {
    expect(
      await failureOf(
        () =>
          new Response(null, { status: 429, headers: { "Retry-After": "3" } }),
      ),
    ).toMatchObject({
      failure: "slack_error",
      httpStatus: 429,
      code: "ratelimited",
      answered: true,
    });
  });

  test("the bot check names auth.test when it fails", async () => {
    expect(
      await failureOf(
        () => new Response("<html>", { status: 502 }),
        (api) => api.botIdentity(INPUT.code),
      ),
    ).toMatchObject({
      method: "auth.test",
      failure: "http_status",
      httpStatus: 502,
    });
  });

  test("bots.info is named when auth.test passed and it failed", async () => {
    const answers = [
      Response.json({
        ok: true,
        team_id: "T0TEAM",
        user_id: "U0BOT",
        bot_id: "B0BOT",
      }),
      Response.json({ ok: false, error: "bot_not_found" }),
    ];
    expect(
      await failureOf(
        () => answers.shift() ?? new Response(null, { status: 500 }),
        (api) => api.botIdentity(INPUT.code),
      ),
    ).toMatchObject({
      method: "bots.info",
      failure: "slack_error",
      httpStatus: 200,
      code: "bot_not_found",
    });
  });

  test("a body that times out after the headers is a timeout with the status", async () => {
    const stalled = new ReadableStream({
      pull(controller) {
        controller.error(new DOMException("timed out", "TimeoutError"));
      },
    });
    expect(
      await failureOf(() => new Response(stalled, { status: 200 })),
    ).toMatchObject({
      failure: "timeout",
      httpStatus: 200,
      code: "timeout",
      answered: false,
    });
  });

  test("invalid_manifest keeps Slack's errors array as message and pointer lines, nothing else of the body", async () => {
    const leaked = crypto.randomUUID();
    const api = createSlackConfigApi({
      apiUrl: "http://slack.invalid/api",
      fetch: (async () =>
        Response.json({
          ok: false,
          error: "invalid_manifest",
          errors: [
            {
              message: "The description cannot be empty",
              pointer: "/features/agent_view/agent_description",
              extra: leaked,
            },
            { message: 7 },
          ],
          credentials: { client_secret: leaked },
        })) as unknown as typeof fetch,
    });
    const error = await api.createApp(crypto.randomUUID(), {}).then(
      () => null,
      (caught: unknown) => caught,
    );
    if (!(error instanceof SlackApiError)) throw new Error("no SlackApiError");
    expect(error.code).toBe("invalid_manifest");
    expect(error.details).toEqual([
      "/features/agent_view/agent_description: The description cannot be empty",
    ]);
    expect(JSON.stringify(error.details)).not.toContain(leaked);
  });

  test("the errors lines are bounded in count and length, and a missing pointer leaves the bare message", async () => {
    const api = createSlackConfigApi({
      apiUrl: "http://slack.invalid/api",
      fetch: (async () =>
        Response.json({
          ok: false,
          error: "invalid_manifest",
          errors: [
            { message: "m".repeat(500) },
            ...Array.from({ length: 20 }, () => ({ message: "again" })),
          ],
        })) as unknown as typeof fetch,
    });
    const error = await api.createApp("fixture-token", {}).then(
      () => null,
      (caught: unknown) => caught,
    );
    if (!(error instanceof SlackApiError)) throw new Error("no SlackApiError");
    expect(error.details).toHaveLength(10);
    expect(error.details[0]).toBe("m".repeat(300));
    expect(error.details[1]).toBe("again");
  });

  test("an ok:true answer that does not parse is unexpected_answer, without its body", async () => {
    expect(
      await failureOf(() =>
        Response.json({
          ok: true,
          access_token: INPUT.code,
          token_type: "user",
          scope: "",
          app_id: "A0APP",
        }),
      ),
    ).toEqual({
      method: "oauth.v2.access",
      failure: "unexpected_answer",
      httpStatus: 200,
      code: "unexpected_answer",
      answered: false,
    });
  });
});
