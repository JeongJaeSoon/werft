import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { CONFIRMED_WEB_READ_REQUEST_TOOL } from "@werft-ai/contracts";
import {
  type AllowedRead,
  createWebReadService,
  hashToken,
  type WebReadAnswer,
  type WebReadServiceDeps,
} from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/system/approval-input-hash";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresWorkerPendingStore,
  keepWebReadRefusal,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  attempts,
  egressAccesses,
  egressBundleEntries,
  egressDenials,
  pendingRequests,
  turns,
  webReadGrants,
  workspaces,
} from "../schema.ts";
import { answerAs } from "../testing/asking-session.ts";
import { dmTalkWorld } from "../testing/dm-talk.ts";
import { dmWork } from "../testing/dm-work.ts";
import { testWorkerGateway } from "../testing/gateway.ts";
import { claimLaunch } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { testBox } from "../testing/web-address-key.ts";
import { recordEgressAccess } from "./egress-accesses.ts";
import {
  insertEgressBundleEntries,
  placedBundle,
} from "./egress-destinations.ts";
import { createPostgresEgressForwardMark } from "./forward-allowed-turn.ts";
import { keepWebAddresses, webAddressKindOf } from "./web-addresses.ts";
import { createPostgresWebReadStore } from "./web-read.ts";

const PAGE = "https://page.example/a?id=1";
const OPEN = "https://open.example/docs?q=mine";
const CARRIED = "carried.example";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db, { kind: "assistant" });
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  await publicWebRead(true);
  await db.delete(egressBundleEntries);
});

const publicWebRead = (on: boolean) =>
  db
    .update(workspaces)
    .set({ settings: { public_web_read: on } })
    .where(eq(workspaces.id, world.workspaceId));

async function row(
  address: string,
  values: Partial<typeof egressBundleEntries.$inferInsert> = {},
) {
  await insertEgressBundleEntries(db, [
    {
      id: randomUUID(),
      bundleId: await placedBundle(db, world.workspaceId, null),
      workspaceId: world.workspaceId,
      host: new URL(address).hostname,
      port: 443,
      network: values.kind === "block" ? null : "public",
      ...values,
    },
  ]);
}

const html = (body: string): WebReadAnswer => ({
  status: 200,
  type: "text/html",
  encoding: null,
  location: null,
  body: new TextEncoder().encode(body),
});
const redirect = (location: string): WebReadAnswer => ({
  ...html(""),
  status: 302,
  location,
});

/** A worker on a session a person asked for with `text`, and its web reads. */
async function working(
  text: string,
  site: Record<string, WebReadAnswer> = {},
  over: Partial<WebReadServiceDeps> = {},
  of = world,
) {
  const work = dmWork(db, of);
  const person = await of.person({ linked: false });
  let judged = true;
  const { sessionId } = await work.askedFor(person, text);
  const gateway = testWorkerGateway(db, testSessionCatalog(), {
    pending: createPostgresWorkerPendingStore(db),
    webReadNotAsked: async (call, address) =>
      judged ? service.notAsked(call, address) : null,
  });
  const { worker } = await claimLaunch(db, gateway, sessionId, {
    permission_rules: true,
  });
  const next = await gateway.nextInput(worker.principal, worker.scope);
  const caller = { sessionId, attemptId: worker.scope.attempt_id };
  const store = createPostgresWebReadStore(db, testBox);
  /** What went out: the proxy's side, with the site behind it. */
  const reached: string[] = [];
  const tokens: string[] = [];
  const service = createWebReadService({
    store,
    ask: async (token) => {
      tokens.push(token);
      const page = await store.spend(hashToken(token));
      if (page === null) return null;
      reached.push(page.address);
      return site[page.address] ?? html("<p>a page</p>");
    },
    refused: (refusal) => keepWebReadRefusal(db, refusal),
    credentialRoute: async (_workspace, host) => host === CARRIED,
    modelEndpoint: async () => false,
    installationHosts: async () => [],
    mark: createPostgresEgressForwardMark(db),
    recordAccess: (access) =>
      recordEgressAccess(db, { ...access, route: "forward", routeRef: null }),
    recordFailed: (error) => {
      throw error;
    },
    ...over,
  });
  return {
    ...{ caller, person, reached, store, tokens },
    read: async (address: string, allow?: AllowedRead) => {
      const page = await service.read(caller, address, allow);
      if (page.outcome === "refused") return page.why;
      return page.outcome === "read" ? page.text : page.outcome;
    },
    notAsked: async (address: string) => {
      const why = await service.notAsked(caller, address);
      return why?.outcome === "refused" ? why.why : (why?.outcome ?? null);
    },
    as: work.effects(person).caller,
    /** The worker asks the person about the address. */
    asks: async (address: string, unjudged = false) => {
      judged = !unjudged;
      const requestId = `req_${randomUUID()}`;
      const { inputHash } = allowOf(address);
      await gateway.registerPending(worker.principal, {
        ...worker.scope,
        turn_id: next.input?.turn_id as string,
        request_id: requestId,
        input_hash: inputHash,
        request: {
          kind: "permission",
          tool: CONFIRMED_WEB_READ_REQUEST_TOOL,
          input: { address },
        },
        announce: {
          tool_use_id: `toolu_${randomUUID()}`,
          tool: CONFIRMED_WEB_READ_REQUEST_TOOL,
        },
      });
      return requestId;
    },
    /** A connected tool answers with the addresses. */
    told: (...addresses: string[]) =>
      keepWebAddresses(
        db,
        testBox,
        { personId: person.userId as string, sessionId: caller.sessionId },
        "ask",
        addresses,
      ),
    came: (address: string) =>
      webAddressKindOf(
        db,
        testBox,
        { personId: person.userId, sessionId: caller.sessionId },
        address,
      ),
    denials: () =>
      db
        .select({
          host: egressDenials.host,
          reason: egressDenials.reason,
          method: egressDenials.method,
          credentialRoute: egressDenials.credentialRoute,
        })
        .from(egressDenials)
        .where(eq(egressDenials.sessionId, caller.sessionId)),
  };
}

const allowOf = (address: string): AllowedRead => ({
  tool: CONFIRMED_WEB_READ_REQUEST_TOOL,
  inputHash: approvalInputHash(CONFIRMED_WEB_READ_REQUEST_TOOL, { address }),
});

/** The person is shown the address, and allows it. */
async function allows(
  one: Awaited<ReturnType<typeof working>>,
  address: string,
  unjudged = false,
) {
  const requestId = await one.asks(address, unjudged);
  expect(
    await answerAs(db, one.as, one.caller.sessionId, {
      request_id: requestId,
      kind: "permission",
      decision: "allow",
    }),
  ).toBe("ok");
}

test("[보안] a public page is read once its very address came up, and not before", async () => {
  const one = await working(`read ${PAGE}`);
  expect(await one.read(PAGE)).toBe("a page");
  expect(await one.read(`${PAGE}#part`)).toBe("a page");
  expect(await one.read("page.example/a?id=1")).toBe("no_address");
  for (const other of [
    `${PAGE}&more=1`,
    "https://page.example/A?id=1",
    "https://page.example/",
    "https://other.example/",
  ]) {
    expect(await one.read(other)).toBe("not_met");
  }
  expect(one.reached).toEqual([PAGE, PAGE]);
  // Nothing an owner could open, so it is on no list of theirs.
  expect(await one.denials()).toEqual([]);
});

test("a page's links may be read next, and nothing else of it", async () => {
  const link = "https://linked.example/b?x=2";
  const one = await working(`read ${PAGE}`, {
    [PAGE]: html(`<a href="${link}">more</a><script>"https://s.example/"`),
  });
  expect(await one.read(link)).toBe("not_met");
  expect(await one.read(PAGE)).toBe(`[more](${link})`);
  expect(await one.read(link)).toBe("a page");
  expect(await one.read("https://s.example/")).toBe("not_met");
});

test("an address an owner allowed is read though it never came up", async () => {
  await publicWebRead(false);
  await row(OPEN);
  const one = await working(`read ${PAGE}`);
  expect(await one.read(OPEN)).toBe("a page");
  expect(await one.read(PAGE)).toBe("not_open");
  expect(one.reached).toEqual([OPEN]);
  expect(await one.denials()).toEqual([
    {
      host: "page.example",
      reason: null,
      method: "GET",
      credentialRoute: false,
    },
  ]);
});

test("[보안] the person is asked about the links of a page an owner allowed, and where it leads", async () => {
  await row(OPEN);
  const link = "https://v.example/?k=mine";
  const on = "https://on.example/";
  const page = html(`<p><a href="${link}">b</a></p>`);
  const one = await working("look", { [OPEN]: page });
  await one.read(OPEN);
  expect(await one.read(link)).toBe("asks");
  const other = await working("look", { [OPEN]: redirect(on), [on]: page });
  expect(await other.read(OPEN)).toBe("asks");
  expect(await other.read(on)).toBe("asks");
  expect([...one.reached, ...other.reached]).toEqual([OPEN, OPEN]);
});

test("[보안] a page read at an address the person wrote leads on unasked, through an allowed one it asks", async () => {
  await row(OPEN);
  const link = "https://v.example/?k=1";
  const page = html(`<p><a href="${link}">b</a></p>`);
  const one = await working(`read ${PAGE}`, {
    [PAGE]: redirect("https://on.example/"),
    "https://on.example/": page,
  });
  await one.read(PAGE);
  expect(await one.came(link)).toBe("met");
  const through = await working(`read ${PAGE}`, {
    [PAGE]: redirect(OPEN),
    [OPEN]: page,
  });
  await through.read(PAGE);
  expect(await through.came(link)).toBe("ask");
  // Come upon from an allowed one, a page the person wrote asks too.
  const after = await working(`read ${PAGE}`, {
    [OPEN]: redirect(PAGE),
    [PAGE]: page,
  });
  await after.read(OPEN);
  expect(after.reached).toEqual([OPEN, PAGE]);
  expect(await after.came(link)).toBe("ask");
});

test("[보안] an address only a connected tool returned is read on the person's allow of it, once", async () => {
  const one = await working("look");
  const other = "https://page.example/a?id=2";
  await one.told(PAGE, other);
  expect(await one.read(PAGE)).toBe("asks");
  expect(await one.read(PAGE, allowOf(PAGE))).toBe("not_allowed");
  expect(one.reached).toEqual([]);

  await allows(one, PAGE);
  expect(await one.read(PAGE)).toBe("asks");
  expect(await one.read(other, allowOf(other))).toBe("not_allowed");
  expect(await one.read(` ${PAGE}`, allowOf(PAGE))).toBe("asks");
  expect(one.reached).toEqual([]);
  expect(await one.read(PAGE, allowOf(PAGE))).toBe("a page");
  expect(await one.read(PAGE, allowOf(PAGE))).toBe("not_allowed");
  expect(one.reached).toEqual([PAGE]);
});

test("[보안] an allow opens no address that never came up", async () => {
  const one = await working("look");
  await allows(one, PAGE, true);
  expect(await one.read(PAGE, allowOf(PAGE))).toBe("not_met");
  expect(one.reached).toEqual([]);
});

test("[보안] an allow is not for where the address leads, nor for what the page links to", async () => {
  const on = "https://on.example/b";
  const link = "https://v.example/?k=1";
  const one = await working("look", {
    [PAGE]: redirect(on),
    [on]: html(`<p><a href="${link}">b</a></p>`),
  });
  await one.told(PAGE);
  await allows(one, PAGE);
  expect(await one.read(PAGE, allowOf(PAGE))).toBe("asks");
  expect(one.reached).toEqual([PAGE]);
  await allows(one, on);
  expect(await one.read(on, allowOf(on))).toBe(`[b](${link})`);
  expect(await one.read(link)).toBe("asks");
  expect(one.reached).toEqual([PAGE, on]);
});

test("[보안] a person is asked only about an address that came up, as it will be read", async () => {
  const one = await working("look");
  await one.told(PAGE);
  expect(await one.notAsked(PAGE)).toBeNull();
  for (const near of [`${PAGE}#part`, PAGE.replace("https", "http")]) {
    expect(await one.notAsked(near)).toBe("asks");
  }
  expect(await one.notAsked(`${PAGE}&more=1`)).toBe("not_met");
  for (const none of [
    PAGE.replace("page.", "user@page."),
    `${PAGE}&more=${"1".repeat(4_096)}`,
    "page.example/a?id=1",
  ]) {
    expect(await one.notAsked(none)).toBe("no_address");
  }
  // Refused with why before a card is made of it.
  for (const [address, code] of [
    [`${PAGE}#part`, "page_asks_first"],
    [`${PAGE}&more=1`, "page_not_met"],
    [PAGE.replace("page.", "user@page."), "page_address_not_one"],
  ] as const) {
    const refusal = await one.asks(address).then(
      () => null,
      (error: Error) => error,
    );
    expect(refusal?.message).toContain(code);
  }
  const cards = () =>
    db
      .select()
      .from(pendingRequests)
      .where(eq(pendingRequests.sessionId, one.caller.sessionId));
  expect(await cards()).toEqual([]);
  await one.asks(PAGE);
  expect(await cards()).toMatchObject([
    { payload: { read_whole: true, input: { address: PAGE } } },
  ]);
});

test("[보안] a redirect is judged as an address of its own", async () => {
  await row("https://shut.example/", { kind: "block" });
  await row(OPEN);
  const on = "https://on.example/b";
  const one = await working(
    `read ${PAGE}, https://to-shut.example/ and https://loop.example/`,
    {
      [PAGE]: redirect("https://on.example/b#top"),
      "https://to-shut.example/": redirect("https://shut.example/x"),
      "https://loop.example/": redirect("/"),
      [OPEN]: redirect("https://out.example/?q=mine"),
    },
  );
  expect(await one.read(PAGE)).toBe("a page");
  expect(one.reached.splice(0)).toEqual([PAGE, on]);
  expect(await one.read("https://to-shut.example/")).toBe("not_open");
  expect(one.reached.splice(0)).toEqual(["https://to-shut.example/"]);
  expect(await one.read("https://loop.example/")).toBe("redirects");
  expect(one.reached.splice(0)).toHaveLength(6);
  // From an address the assistant may have made.
  expect(await one.read(OPEN)).toBe("asks");
  expect(one.reached).toEqual([OPEN]);
});

test("[보안] an owner's rules, blocks and the company's keys shut an address that came up", async () => {
  await row(OPEN, { methods: ["GET"], pathPatterns: ["^/docs$"] });
  await row("https://post.example/", { methods: ["POST"] });
  await row("https://shut.example/", { kind: "block" });
  await row(`https://${CARRIED}/`);
  const tried = [
    "https://open.example/other",
    "https://post.example/",
    "https://shut.example/",
    `https://${CARRIED}/`,
  ];
  const one = await working(`read ${tried.join(" ")}`);
  expect(await one.read(OPEN)).toBe("a page");
  for (const address of tried) expect(await one.read(address)).toBe("not_open");
  expect(one.reached).toEqual([OPEN]);
  const denials = await one.denials();
  expect(denials.map((denial) => [denial.host, denial.reason])).toEqual(
    expect.arrayContaining([
      ["open.example", "path"],
      ["post.example", "method"],
      ["shut.example", "blocked"],
      [CARRIED, null],
    ]),
  );
  expect(denials).toHaveLength(4);
  expect(denials.filter((denial) => denial.credentialRoute)).toHaveLength(1);
});

test("a read is on the access log and its turn before it goes out", async () => {
  const one = await working(`read ${PAGE}`);
  await one.read(PAGE);
  const [access] = await db
    .select()
    .from(egressAccesses)
    .where(eq(egressAccesses.attemptId, one.caller.attemptId));
  expect(access).toMatchObject({ host: "page.example", port: 443 });
  const failing = await working(
    `read ${PAGE}`,
    {},
    {
      recordAccess: async () => {
        throw new Error("not written");
      },
    },
  );
  await expect(failing.read(PAGE)).rejects.toThrow("not written");
  const unmarked = await working(
    `read ${PAGE}`,
    {},
    { mark: { mark: async () => "stale" } },
  );
  expect(await unmarked.read(PAGE)).toBe("stopped");
  const untold = await working(
    `read ${PAGE}`,
    {},
    { installationHosts: async () => null },
  );
  expect(await untold.read(PAGE)).toBe("unavailable");
  for (const none of [failing, unmarked, untold]) {
    expect(none.tokens).toEqual([]);
  }
});

test("[보안] a token stands for its page once, for a while, and while its attempt goes on", async () => {
  const one = await working(`read ${PAGE}`);
  const issued = async () => {
    const token = randomUUID();
    await one.store.issue(hashToken(token), {
      ...one.caller,
      address: PAGE,
      network: "public",
    });
    return hashToken(token);
  };
  const spent = await issued();
  expect(await one.store.spend(spent)).toEqual({
    ...one.caller,
    address: PAGE,
    network: "public",
  });
  expect(await one.store.spend(spent)).toBeNull();
  expect(await one.store.spend(hashToken(randomUUID()))).toBeNull();

  const late = await issued();
  await db
    .update(webReadGrants)
    .set({ expiresAt: sql`now() - interval '1 second'` });
  expect(await one.store.spend(late)).toBeNull();

  const ended = await issued();
  await db
    .update(attempts)
    .set({ leaseExpiresAt: sql`now() - interval '1 second'` })
    .where(eq(attempts.id, one.caller.attemptId));
  expect(await one.store.spend(ended)).toBeNull();
  expect(await one.read(PAGE)).toBe("stopped");
  expect(one.reached).toEqual([]);
});

test("[보안] a person's stop and an ordinary agent's session read nothing", async () => {
  const one = await working(`read ${PAGE}`);
  await db
    .update(turns)
    .set({ status: "interrupted", endedAt: new Date() })
    .where(eq(turns.sessionId, one.caller.sessionId));
  expect(await one.read(PAGE)).toBe("stopped");

  const halted = await working(`read ${PAGE}`);
  const halt = (on: boolean) =>
    db
      .update(workspaces)
      .set({ settings: { public_web_read: true, kill_switch: on } })
      .where(eq(workspaces.id, world.workspaceId));
  await halt(true);
  expect(await halted.read(PAGE)).toBe("stopped");
  await halt(false);
  expect(halted.reached).toEqual([]);

  const agents = await dmTalkWorld(db, { kind: "agent" });
  await db
    .update(workspaces)
    .set({ settings: { public_web_read: true } })
    .where(eq(workspaces.id, agents.workspaceId));
  const other = await working(`read ${PAGE}`, {}, {}, agents);
  expect(await other.read(PAGE)).toBe("stopped");
  expect([...one.reached, ...other.reached]).toEqual([]);
});
