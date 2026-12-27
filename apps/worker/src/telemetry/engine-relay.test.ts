import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import type { ClaimEngineTelemetry } from "@werft-ai/contracts";
import { SecretScrubber } from "@werft-ai/system";
import { EngineTelemetryRelay } from "./engine-relay.ts";

const claim: ClaimEngineTelemetry = {
  ingest_url: "http://api.internal:4319/",
  signals: ["logs", "traces"],
  include_content: true,
  metrics: null,
};

const relays: EngineTelemetryRelay[] = [];
afterEach(() => {
  for (const relay of relays.splice(0)) relay.stop();
});

type Sent = {
  url: string;
  headers: Headers;
  body: string;
  redirect: string | undefined;
};

function relayTo(answer: () => Promise<Response> = async () => new Response()) {
  const state = {
    answer,
    nowMs: 0,
    sent: [] as Sent[],
    warned: [] as Record<string, unknown>[],
  };
  const relay = new EngineTelemetryRelay({
    now: () => state.nowMs,
    timeoutMs: 50,
    warn: (_, fields) => state.warned.push(fields),
    async fetch(url, init) {
      state.sent.push({
        url,
        headers: new Headers(init.headers),
        body: String(init.body),
        redirect: init.redirect,
      });
      return Promise.race([
        state.answer(),
        new Promise<never>((_, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        }),
      ]);
    },
  });
  relays.push(relay);
  const engine = relay.open(claim);
  if (engine === undefined) throw new Error("the relay did not open");
  return { relay, engine, state };
}

const post = (endpoint: string, signal: string, body: unknown = {}) =>
  fetch(`${endpoint}/v1/${signal}`, {
    method: "POST",
    body: JSON.stringify(body),
  });

const senderOf = (credential: string, ...secrets: string[]) => ({
  credentials: { authorization: `Bearer ${credential}` },
  scrubber: new SecretScrubber([credential, ...secrets]),
});
const secret = () => randomBytes(24).toString("base64url");

test("[보안] what an engine writes goes on under the session's credential, which its address does not hold, with the secrets known here taken out", async () => {
  const { relay, engine, state } = relayTo();
  const [credential, held] = [secret(), secret()];
  relay.hold(engine, senderOf(credential, held));
  expect(JSON.stringify(engine)).not.toContain(credential);
  const answer = await post(engine.endpoint, "logs", {
    said: [`printed ${held}`, `and ${credential}`],
  });
  expect(answer.status).toBe(200);
  expect(state.sent).toHaveLength(1);
  const [sent] = state.sent;
  expect(sent?.url).toBe("http://api.internal:4319/v1/engine/logs");
  expect(sent?.headers.get("authorization")).toBe(`Bearer ${credential}`);
  expect(sent?.redirect).toBe("error");
  expect(sent?.body).toContain("printed ");
  expect(sent?.body).not.toContain(held);
  expect(sent?.body).not.toContain(credential);
});

test("[보안] only the address one engine was given is heard, and only to write", async () => {
  const { relay, engine, state } = relayTo();
  relay.hold(engine, senderOf(secret()));
  const { origin } = new URL(engine.endpoint);
  const asked = await Promise.all([
    post(`${origin}/${"0".repeat(32)}`, "logs"),
    post(origin, "logs"),
    post(engine.endpoint, "profiles"),
    fetch(`${engine.endpoint}/v1/logs`),
    fetch(`${engine.endpoint}/v1/logs`, { method: "POST", body: "{" }),
  ]);
  expect(asked.map(({ status }) => status)).toEqual([404, 404, 404, 404, 400]);
  relay.close(engine);
  expect((await post(engine.endpoint, "logs")).status).toBe(404);
  expect(state.sent).toEqual([]);
});

test("[보안] data goes on under the turn that runs, a while after it ends, and under none before a first or after that while", async () => {
  const { relay, engine, state } = relayTo();
  const heard = async () => {
    state.sent.length = 0;
    expect((await post(engine.endpoint, "traces")).status).toBe(200);
    return state.sent.map(({ headers }) => headers.get("authorization"));
  };
  expect(await heard()).toEqual([]);
  relay.hold(engine, senderOf("first"));
  expect(await heard()).toEqual(["Bearer first"]);
  relay.release(engine);
  state.nowMs += 120_000;
  expect(await heard()).toEqual(["Bearer first"]);
  state.nowMs += 1;
  expect(await heard()).toEqual([]);
  relay.hold(engine, senderOf("second"));
  expect(await heard()).toEqual(["Bearer second"]);
});

test("an ingest that refuses, hangs or is gone is answered soon, and told of once until it is back", async () => {
  const { relay, engine, state } = relayTo(() => new Promise(() => {}));
  relay.hold(engine, senderOf(secret()));
  const began = performance.now();
  expect((await post(engine.endpoint, "logs")).status).toBe(503);
  expect(performance.now() - began).toBeLessThan(2_000);
  state.answer = async () => {
    throw new Error("Unable to connect");
  };
  expect((await post(engine.endpoint, "logs")).status).toBe(503);
  expect(state.warned).toMatchObject([{ relay: "telemetry" }]);
  state.answer = async () => new Response("why", { status: 429 });
  const refused = await post(engine.endpoint, "logs");
  expect([refused.status, await refused.text()]).toEqual([429, ""]);
  state.answer = async () => {
    throw new Error("Unable to connect");
  };
  await post(engine.endpoint, "logs");
  expect(state.warned).toHaveLength(2);
});
