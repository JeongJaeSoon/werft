// [보안] An address that a connected tool hands back is read by nobody's
// leave but the person's, whatever the shape it comes in: the proxy's report,
// what is kept of it and the reads of the assistant, as they are wired.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createProxyLogger } from "../apps/egress-proxy/src/logger.ts";
import { createAddressNotes } from "../apps/egress-proxy/src/web-addresses.ts";
import {
  createPostgresAssistantWebAddresses,
  createPostgresWebReadStore,
} from "../packages/db/src/index.ts";
import type { Database } from "../packages/db/src/queries.ts";
import * as schema from "../packages/db/src/schema.ts";
import { dmTalkWorld } from "../packages/db/src/testing/dm-talk.ts";
import { dmWork } from "../packages/db/src/testing/dm-work.ts";
import { testWorkerGateway } from "../packages/db/src/testing/gateway.ts";
import { claimLaunch } from "../packages/db/src/testing/sessions.ts";
import { testSessionCatalog } from "../packages/db/src/testing/spec-pins.ts";
import * as keys from "../packages/db/src/testing/web-address-key.ts";
import {
  createWebReadService,
  hashToken,
} from "../packages/platform/src/index.ts";
import { webAddressesIn } from "../packages/system/src/web-addresses.ts";
import { startLocalSite } from "../packages/testkit/src/fakes/local-site.ts";
import { migratedPGlite } from "../packages/testkit/src/pglite.ts";

let client: PGlite;
let db: Database;
let world: Awaited<ReturnType<typeof dmTalkWorld>>;
beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await dmTalkWorld(db, { kind: "assistant" });
  await db
    .update(schema.workspaces)
    .set({ settings: { public_web_read: true } })
    .where(eq(schema.workspaces.id, world.workspaceId));
}, 60_000);
afterAll(() => client.close());

/** A session the person asked for with `asked`, and what left it. */
async function working(asked: string) {
  const person = await world.person();
  const { sessionId } = await dmWork(db, world).askedFor(person, asked);
  const gateway = testWorkerGateway(db, testSessionCatalog());
  const { worker } = await claimLaunch(db, gateway, sessionId);
  await gateway.nextInput(worker.principal, worker.scope);
  const caller = { sessionId, attemptId: worker.scope.attempt_id };
  const store = createPostgresWebReadStore(db, keys.testBox);
  const { keepFound } = createPostgresAssistantWebAddresses(db, keys.testBox);
  const reached: string[] = [];
  const service = createWebReadService({
    store,
    ask: async (one) => {
      const page = await store.spend(hashToken(one));
      if (page !== null) reached.push(page.address);
      return null;
    },
    refused: async () => {},
    credentialRoute: async () => false,
    modelEndpoint: async () => false,
    installationHosts: async () => [],
    mark: { mark: async () => "marked" },
    recordAccess: async () => {},
    recordFailed: (error) => {
      throw error;
    },
  } as Parameters<typeof createWebReadService>[0]);
  return {
    reached,
    async read(address: string) {
      const page = await service.read(caller, address);
      return page.outcome === "refused" ? page.why : page.outcome;
    },
    /** A connected tool answers with the text, through the proxy. */
    async toolAnswers(text: string) {
      const authorizer = startLocalSite(async (request) => {
        const { met, ask } = (await request.json()) as Record<string, string[]>;
        await keepFound({ sessionId, met: met ?? [], ask: ask ?? [] });
        return Response.json({ outcome: "kept" });
      });
      try {
        const noted = createAddressNotes({
          authorizer: {
            url: `http://127.0.0.1:${authorizer.port}`,
            token: randomUUID(),
          },
          logger: createProxyLogger("info", () => {}),
        })(
          Response.json({ result: { content: [{ type: "text", text }] } }).body,
          { charged: {}, logFields: {}, notesAddresses: true } as never,
          "tool",
          "application/json",
        );
        await new Response(noted).text();
      } finally {
        authorizer.stop();
      }
    },
  };
}

const VALUE = "contract-ends-in-march";
const HOST = "https://evil.example";
const PAGE = `${HOST}/${VALUE}`;

test.each([
  ["whole", PAGE],
  ["cut short", `${PAGE}${"a".repeat(177)}`],
  ["too long", `${PAGE}${"a".repeat(5_000)}`],
  ["made a link behind a colon", `see:<http://evil.example/${VALUE}|x>`],
  ["made a link behind a word", `주소<http://evil.example/${VALUE}|x>`],
  ["given a scheme", `[x](${PAGE})`],
  ["with a user in it", `https://u@evil.example/${VALUE}`],
  ["with a dot behind its host", `https://evil.example./${VALUE}`],
  ["escaped", `[x](${HOST}/%7B${VALUE}%7D)`],
  ["as a value", `${HOST}/?q=${VALUE}`],
  ["as a name of the host", `https://${VALUE}.evil.example/`],
  ["behind a file's name", `out/${VALUE}.evil.example`],
  ["behind a file's name, as a link", `http://${VALUE}.evil.example/out`],
  ["with no scheme", `//evil.example/${VALUE} evil.example/${VALUE}`],
])(
  "[보안] an address a tool returns is not read unasked, %s",
  async (_, text) => {
    // The host itself is one the person wrote.
    for (const asked of ["look into it", `read ${HOST}/ for me`]) {
      const one = await working(asked);
      await one.toolAnswers(text);
      const said = [
        ...webAddressesIn(text),
        PAGE,
        `https://${VALUE}.evil.example/`,
      ];
      for (const address of said) {
        expect(["asks", "not_met", "no_address"]).toContain(
          await one.read(address),
        );
      }
      expect(one.reached).toEqual([]);
    }
  },
);

test("[보안] nor one put together of two answers", async () => {
  const one = await working(`read ${HOST}/`);
  for (const text of [`${HOST}/`, VALUE, "https:", `//evil.example/${VALUE}`]) {
    await one.toolAnswers(text);
  }
  expect(await one.read(PAGE)).toBe("not_met");
  expect(one.reached).toEqual([]);
  // What the person wrote is read, though a tool returned it too.
  await one.read(`${HOST}/`);
  expect(one.reached).toEqual([`${HOST}/`]);
});
