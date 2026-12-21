import { afterAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeAnthropicServer, textReply, toolReply } from "./anthropic.ts";
import { startFakeGitHub } from "./github.ts";
import { fakeKubeApi } from "./kube-api.ts";
import { createFakeSlackWebApi } from "./slack.ts";

const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(
      join(import.meta.dir, "../../../../tests/fixtures/contracts", name),
      "utf8",
    ),
  );

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Paths of `expected` that `answered` lacks or answers with another type.
 * Values are not compared, and an expected `null` only asks for the key. An
 * array is judged by its first element.
 */
function gaps(expected: unknown, answered: unknown, path = ""): string[] {
  if (expected === null) return [];
  if (Array.isArray(expected)) {
    if (!Array.isArray(answered)) return [path];
    if (expected.length === 0) return [];
    if (answered.length === 0) return [`${path}[]`];
    return gaps(expected[0], answered[0], `${path}[]`);
  }
  if (isObject(expected)) {
    if (!isObject(answered)) return [path];
    return Object.entries(expected).flatMap(([key, value]) => {
      const at = path === "" ? key : `${path}.${key}`;
      return key in answered ? gaps(value, answered[key], at) : [at];
    });
  }
  return typeof expected === typeof answered ? [] : [path];
}

/** Stream events keyed by what they are, the first of each kind. */
function eventKinds(events: unknown[]): Record<string, unknown> {
  const kinds: Record<string, unknown> = {};
  for (const event of events as {
    type: string;
    content_block?: { type: string };
    delta?: { type?: string };
  }[]) {
    const block = event.content_block?.type ?? event.delta?.type;
    kinds[block === undefined ? event.type : `${event.type}:${block}`] ??=
      event;
  }
  return kinds;
}

describe("the Messages API fake", () => {
  const server = startFakeAnthropicServer({
    content: [
      { type: "text", text: "ok" },
      ...toolReply("get_weather", {}).content,
    ],
    stopReason: "tool_use",
  });
  const failing = startFakeAnthropicServer(textReply("unused"), {
    failWith: { status: 404, type: "not_found_error" },
  });
  afterAll(() => {
    server.stop();
    failing.stop();
  });
  const ask = (url: string, stream = false) =>
    fetch(`${url}/v1/messages`, {
      method: "POST",
      body: JSON.stringify({ messages: [], stream }),
    });

  test("answers a message in the fixture's shape", async () => {
    const answered = await (await ask(server.url)).json();
    expect(gaps(fixture("anthropic/message.json"), answered)).toEqual([
      "container",
      "content[].citations",
      "diagnostics",
      "stop_details",
      "usage.cache_creation",
      "usage.cache_creation_input_tokens",
      "usage.cache_read_input_tokens",
      "usage.output_tokens_details",
      "usage.server_tool_use",
      "usage.service_tier",
      "usage.speed",
    ]);
  });

  test("streams the fixture's events", async () => {
    const text = await (await ask(server.url, true)).text();
    const events = text
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => JSON.parse(line.slice("data: ".length)));
    const expected = fixture("anthropic/message-stream.json") as unknown[];
    expect(gaps(eventKinds(expected), eventKinds(events))).toEqual(["ping"]);
  });

  test("turns a call away in the fixture's shape", async () => {
    const answered = await (await ask(failing.url)).json();
    expect(gaps(fixture("anthropic/error.json"), answered)).toEqual([
      "request_id",
    ]);
  });

  test("lists models in the fixture's shape", async () => {
    const answered = await (await fetch(`${server.url}/v1/models`)).json();
    expect(gaps(fixture("anthropic/models.json"), answered)).toEqual([
      "data[].capabilities",
      "data[].deprecated_at",
      "data[].lifecycle",
      "data[].line",
      "data[].max_input_tokens",
      "data[].max_tokens",
      "data[].retires_at",
    ]);
  });
});

describe("the Slack Web API fake", () => {
  const slack = createFakeSlackWebApi();
  const bot = `xoxb-${randomBytes(12).toString("hex")}`;
  slack.apps.set("A0CONTRACT", {
    appId: "A0CONTRACT",
    clientId: "1.1",
    clientSecret: randomBytes(16).toString("hex"),
    signingSecret: randomBytes(16).toString("hex"),
    manifest: {},
    botTokens: [bot],
  });
  const call = async (method: string, token: string, body = {}) => {
    const response = await slack.handle(
      new Request(`http://slack.test/api/${method}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    );
    return response?.json();
  };

  test("answers auth.test in the fixture's shape", async () => {
    const answered = await call("auth.test", bot);
    expect(gaps(fixture("slack/auth.test.json"), answered)).toEqual([
      "url",
      "team",
      "user",
    ]);
  });

  test("answers chat.postMessage in the fixture's shape", async () => {
    const answered = await call("chat.postMessage", bot, {
      channel: "C0CONTRACT",
      text: "hi",
    });
    expect(gaps(fixture("slack/chat.postMessage.json"), answered)).toEqual([
      "message",
    ]);
  });

  test("refuses a call in the fixture's shape", async () => {
    const answered = await call("chat.postMessage", "unknown");
    expect(gaps(fixture("slack/auth.test-error.json"), answered)).toEqual([]);
  });
});

describe("the GitHub fake", () => {
  test("issues an installation token in the fixture's shape", async () => {
    const app = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const github = await startFakeGitHub({
      appId: 7,
      publicKey: app.publicKey
        .export({ type: "spki", format: "pem" })
        .toString(),
    });
    try {
      await github.createRepository("acme", "app", { "README.md": "hi\n" });
      const encode = (value: unknown) =>
        Buffer.from(JSON.stringify(value)).toString("base64url");
      const now = Math.floor(Date.now() / 1000);
      const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iss: 7, iat: now - 30, exp: now + 500 })}`;
      const jwt = `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), app.privateKey).toString("base64url")}`;
      const response = await fetch(
        `${github.origin}/app/installations/9/access_tokens`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${jwt}` },
          body: JSON.stringify({
            repositories: ["app"],
            permissions: { issues: "write", contents: "read" },
          }),
        },
      );
      expect(
        gaps(fixture("github/installation-token.json"), await response.json()),
      ).toEqual(["repositories[].node_id"]);
    } finally {
      await github.stop();
    }
  });
});

describe("the Kubernetes API fake", () => {
  const kube = fakeKubeApi({
    kinds: [{ apiVersion: "apps/v1", kind: "Deployment" }],
    objects: [],
  });
  const get = (path: string) =>
    kube.fetch(new Request(`http://kube.test${path}`)).json();

  test.each([
    ["/api", "api-versions", ["serverAddressByClientCIDRs"]],
    ["/apis", "api-group-list", []],
    [
      "/apis/apps/v1",
      "api-resource-list",
      [
        "resources[].categories",
        "resources[].shortNames",
        "resources[].storageVersionHash",
      ],
    ],
    [
      "/api/v1/namespaces",
      "status-not-found",
      ["metadata", "message", "details"],
    ],
  ])("answers %s in the fixture's shape", async (path, name, omitted) => {
    expect(gaps(fixture(`kube/${name}.json`), await get(path))).toEqual(
      omitted,
    );
  });
});
