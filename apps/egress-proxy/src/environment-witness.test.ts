import { afterEach, describe, expect, test } from "bun:test";
import { startFakeEgressAuthorizer } from "@werft-ai/testkit/fakes/egress-authorizer";
import { startAddressReports } from "./address-report.ts";
import { startCredentialProxy } from "./credential.ts";
import {
  createEnvironmentWitness,
  createRefusalJournal,
  type Refusal,
  type RefusalJournal,
  refusalIn,
} from "./environment-witness.ts";
import { createPackageInstallReporter } from "./package-security/package-install-report.ts";
import { startEgressProxy } from "./proxy.ts";

const quiet = () => {};
const logger = { debug: quiet, error: quiet, info: quiet, warn: quiet };
const TOKEN = "fixture";
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** An authorizer that answers each path as told and keeps what it is sent. */
function authorizer(answers: Record<string, () => Response>) {
  const heard: { path: string; body: unknown }[] = [];
  const server = startFakeEgressAuthorizer(({ path, body }) => {
    heard.push({ path, body: JSON.parse(body) });
    return answers[path]?.() ?? new Response(null, { status: 204 });
  });
  cleanups.push(server.stop);
  return {
    url: server.url,
    at: (path: string) =>
      heard.filter((one) => one.path === path).map(({ body }) => body),
  };
}

async function until(done: () => boolean) {
  for (let tried = 0; !done(); tried += 1) {
    if (tried > 300) throw new Error("not reached in 3s");
    await Bun.sleep(10);
  }
}

const refuse = (journal: RefusalJournal, client: string, refusal: Refusal) =>
  journal.asked(client).refused(refusal);

describe("the journal", () => {
  let at = 0;
  const journal = () => {
    at = 0;
    const made = createRefusalJournal(() => at);
    at = 1_000;
    return made;
  };

  test("tells one client's refusals, each host once, and no other's", () => {
    const refusals = journal();
    refuse(refusals, "::ffff:10.0.0.9", { kind: "address", host: "b.example" });
    refuse(refusals, "10.0.0.9", { kind: "address", host: "b.example" });
    refuse(refusals, "10.0.0.8", { kind: "address", host: "c.example" });
    refuse(refusals, "10.0.0.8", { kind: "other" });
    expect(refusals.of("10.0.0.9", 500, 0)).toEqual({
      complete: true,
      hosts: ["b.example"],
      refused: false,
    });
  });

  test("leaves out what another worker was refused at the address since", () => {
    const refusals = journal();
    at = 1_400;
    refuse(refusals, "10.0.0.9", { kind: "address", host: "later.example" });
    at = 1_500;
    expect(refusals.of("10.0.0.9", 600, 200).hosts).toEqual([]);
    expect(refusals.of("10.0.0.9", 600, 50).hosts).toEqual(["later.example"]);
  });

  test("is not complete for a time before this proxy started", () => {
    expect(journal().of("10.0.0.9", 1_000, 0).complete).toBe(false);
  });

  test("is not complete once it had to let go of some of that time", () => {
    const refusals = journal();
    for (let one = 0; one < 10_001; one += 1) {
      refuse(refusals, "10.0.0.8", { kind: "other" });
    }
    at = 1_500;
    expect(refusals.of("10.0.0.9", 600, 0).complete).toBe(false);
    expect(refusals.of("10.0.0.9", 400, 0).complete).toBe(true);
  });

  test("is complete only once each request begun in that time was passed", () => {
    const refusals = journal();
    const one = refusals.asked("10.0.0.9");
    const of = (endedMs = 0) => refusals.of("10.0.0.9", 600, endedMs).complete;
    at = 1_500;
    expect(of()).toBe(false);
    // Begun before the preparation ended, whenever it ends itself.
    expect(of(200)).toBe(false);
    one.passed();
    expect(of()).toBe(true);
    one.refused({ kind: "unanswered" });
    one.passed();
    expect(of()).toBe(false);
  });

  test("has a refusal of what was asked before the end, however late it came", () => {
    const refusals = journal();
    const one = refusals.asked("10.0.0.9");
    at = 1_500;
    one.refused({ kind: "address", host: "b.example" });
    expect(refusals.of("10.0.0.9", 600, 200).hosts).toEqual(["b.example"]);
  });

  test("is not complete where another of the worker's addresses may have asked", () => {
    const refusals = journal();
    refusals.asked("fd00::9").refused({ kind: "other" });
    expect(refusals.of("10.0.0.9", 500, 0).complete).toBe(false);
    expect(refusals.of("fd00::8", 500, 0).complete).toBe(true);
  });

  test("is not complete where a request could not be judged", () => {
    const refusals = journal();
    refuse(refusals, "10.0.0.9", { kind: "unanswered" });
    expect(refusals.of("10.0.0.9", 500, 0).complete).toBe(false);
  });
});

test("an answer that a registry holds no such thing is no refusal", () => {
  expect([200, 304, 404, 410].map(refusalIn)).toEqual([null, null, null, null]);
  const kinds = (...of: number[]) => of.map((one) => refusalIn(one)?.kind);
  expect(new Set(kinds(401, 403, 422))).toEqual(new Set(["other"]));
});

test("one that has no time for it now leaves the record incomplete", () => {
  for (const status of [408, 425, 429, 502, 503]) {
    expect([status, refusalIn(status)?.kind]).toEqual([status, "unanswered"]);
  }
});

test("the forward port notes an address off the lists, with or without a trace id", async () => {
  const refusals = createRefusalJournal();
  const proxy = await startEgressProxy({
    hostname: "127.0.0.1",
    port: 0,
    logger,
    policy: { allow: [], allowPrivate: [] },
    refusals,
  });
  cleanups.push(() => proxy.stop());
  const answer = await fetch("http://files.example/a?b=c", {
    proxy: `http://127.0.0.1:${proxy.port}`,
  });
  expect(answer.status).toBe(403);
  // Where Go's files are is open to the packages route's redirect alone.
  const go = await fetch(
    "http://storage.googleapis.com/proxy-golang-org-prod/a1-x.zip",
    { proxy: `http://127.0.0.1:${proxy.port}` },
  );
  expect(go.status).toBe(403);
  expect(refusals.of("127.0.0.1", 10, 0)).toMatchObject({
    hosts: ["files.example", "storage.googleapis.com"],
  });
});

test("a credential route notes what it refuses", async () => {
  const { url } = authorizer({
    "/authorize": () => Response.json({}, { status: 403 }),
  });
  const refusals = createRefusalJournal();
  const proxy = startCredentialProxy({
    hostname: "127.0.0.1",
    port: 0,
    logger,
    policy: { allow: [], allowPrivate: [] },
    authorizer: { url, token: TOKEN },
    refusals,
  });
  cleanups.push(() => proxy.stop());
  const answer = await fetch(
    `http://127.0.0.1:${proxy.port}/packages/npm/left-pad`,
    { headers: { authorization: `Bearer ${TOKEN}` } },
  );
  expect(answer.status).toBe(403);
  expect(refusals.of("127.0.0.1", 10_000, 0).refused).toBe(true);
});

describe("the answer to the API's question", () => {
  const asked = (installsTold: () => Promise<boolean>) => {
    const question = {
      environment: {
        id: "build",
        client: "10.0.0.9",
        for_ms: 500,
        ended_ms: 0,
      },
    };
    const api = authorizer({
      "/component-addresses": () => Response.json(question),
    });
    let at = 0;
    const journal = createRefusalJournal(() => at);
    at = 1_000;
    refuse(journal, "10.0.0.9", { kind: "address", host: "files.example" });
    const options = { authorizerUrl: api.url, token: TOKEN, logger };
    const reports = startAddressReports({
      ...options,
      interfaces: () => ["10.0.0.2"],
      repeatMs: 20,
      watchMs: 5,
      asked: createEnvironmentWitness({
        ...options,
        journal,
        installsTold,
        files: { tell: async () => true, forget() {} },
      }),
    });
    cleanups.push(reports.stop);
    return api;
  };

  test("goes out under the id of the address reports", async () => {
    const api = asked(async () => true);
    await until(() => api.at("/environment-witnesses").length > 0);
    const [report] = api.at("/component-addresses") as { instance: string }[];
    expect(api.at("/environment-witnesses")[0]).toEqual({
      id: "build",
      instance: report?.instance,
      complete: true,
      hosts: ["files.example"],
      refused: false,
    });
  });

  test("is not complete where a package it gave was not told", async () => {
    const api = asked(async () => false);
    await until(() => api.at("/environment-witnesses").length > 0);
    expect(api.at("/environment-witnesses")[0]).toMatchObject({
      complete: false,
    });
  });
});

describe("whether every install was told", () => {
  const install = {
    token: TOKEN,
    attemptId: null,
    registry: "npm",
    package: "left-pad",
    version: "1.3.0",
  };
  const reporter = (status: number, settleMs = 1_000) => {
    const api = authorizer({
      "/package-installs": () => new Response(null, { status }),
    });
    return {
      api,
      report: createPackageInstallReporter({
        authorizerUrl: api.url,
        token: TOKEN,
        logger,
        gatheredMs: 20,
        retryMs: 20,
        settleMs,
      }),
    };
  };

  test("waits for those on their way", async () => {
    const { api, report } = reporter(204);
    report(install);
    expect(await report.settled(10_000)).toBe(true);
    expect(api.at("/package-installs")).toHaveLength(1);
  });

  test("is no where the API refused one, or never took it", async () => {
    const refused = reporter(400);
    refused.report(install);
    expect(await refused.report.settled(10_000)).toBe(false);
    const away = reporter(503, 100);
    away.report(install);
    expect(await away.report.settled(10_000)).toBe(false);
  });
});
