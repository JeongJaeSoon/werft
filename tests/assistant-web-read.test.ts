import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createEgressAuthorizer } from "../apps/control-host/src/api/egress/egress-authorizer.ts";
import { wireWebReads } from "../apps/control-host/src/wiring/web-read.ts";
import { startCredentialProxy } from "../apps/egress-proxy/src/credential.ts";
import { createProxyLogger } from "../apps/egress-proxy/src/logger.ts";
import { classifyAddress } from "../apps/egress-proxy/src/policy.ts";
import type { Database } from "../packages/db/src/queries.ts";
import * as schema from "../packages/db/src/schema.ts";
import {
  insertEgressBundleEntries,
  placedBundle,
} from "../packages/db/src/sessions/egress-destinations.ts";
import { sessionMetAddress } from "../packages/db/src/sessions/web-addresses.ts";
import { dmTalkWorld } from "../packages/db/src/testing/dm-talk.ts";
import { dmWork } from "../packages/db/src/testing/dm-work.ts";
import { testWorkerGateway } from "../packages/db/src/testing/gateway.ts";
import { claimLaunch } from "../packages/db/src/testing/sessions.ts";
import { testSessionCatalog } from "../packages/db/src/testing/spec-pins.ts";
import { createLogger } from "../packages/observability/src/index.ts";
import {
  createWerftMcpServer,
  webReadPart,
} from "../packages/platform/src/index.ts";
import { migratedPGlite } from "../packages/testkit/src/pglite.ts";

// The tool, the API's judgment, the authorizer and the proxy as they are
// wired, over a site on this machine that an admin's private row opens.
const SITE = "site.test";
// A private row opens no loopback address, where the other parts listen.
const lan = Object.values(networkInterfaces())
  .flat()
  .find(
    (entry) =>
      entry?.family === "IPv4" && classifyAddress(entry.address) === "private",
  )?.address;
const reached = test.skipIf(lan === undefined);

let directory: string;
let client: PGlite;
let db: Database;
let site: { port: number; stop(): void };
let seen: { method: string; url: string; headers: Record<string, string> }[];
let answer: () => Response;
let certificate: string;
let assistant: Working;
let agent: Working;
type Working = Awaited<ReturnType<typeof working>>;

async function working(kind: "assistant" | "agent") {
  const world = await dmTalkWorld(db, kind);
  const { workspaceId } = world;
  await db
    .update(schema.workspaces)
    .set({ settings: { public_web_read: true } })
    .where(eq(schema.workspaces.id, workspaceId));
  await insertEgressBundleEntries(db, [
    {
      id: randomUUID(),
      bundleId: await placedBundle(db, workspaceId, null),
      workspaceId,
      host: SITE,
      port: site.port,
      network: "private",
    },
  ]);
  const person = await world.person();
  const { sessionId } = await dmWork(db, world).askedFor(
    person,
    `read https://inner.test:${site.port}/`,
  );
  const gateway = testWorkerGateway(db, testSessionCatalog());
  const { worker } = await claimLaunch(db, gateway, sessionId, {
    egress_start_bind: true,
  });
  await gateway.nextInput(worker.principal, worker.scope);
  return {
    sessionId,
    attemptId: worker.scope.attempt_id,
    personId: person.userId,
  };
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "web-read-"));
  const pairPath = join(directory, "site.private");
  const certPath = join(directory, "site.crt");
  const generate = Bun.spawn(
    [
      ..."openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1".split(
        " ",
      ),
      ..."-nodes -days 1 -subj".split(" "),
      `/CN=${SITE}`,
      "-addext",
      `subjectAltName=DNS:${SITE},DNS:inner.test`,
      "-keyout",
      pairPath,
      "-out",
      certPath,
    ],
    { stderr: "ignore", stdout: "ignore" },
  );
  expect(await generate.exited).toBe(0);
  certificate = await Bun.file(certPath).text();
  const server = Bun.serve({
    hostname: lan ?? "127.0.0.1",
    port: 0,
    tls: { cert: certificate, key: await Bun.file(pairPath).text() },
    fetch: (request) => {
      const { method, url, headers } = request;
      seen.push({ method, url, headers: Object.fromEntries(headers) });
      return answer();
    },
  });
  site = { port: server.port ?? 0, stop: () => void server.stop(true) };
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  assistant = await working("assistant");
  agent = await working("agent");
}, 60_000);

afterAll(async () => {
  site.stop();
  await client.close();
  await rm(directory, { recursive: true, force: true });
});

beforeEach(() => {
  seen = [];
  answer = () =>
    new Response('<p>hello <a href="https://next.test/">next</a></p>', {
      headers: { "content-type": "text/html" },
    });
});

/** Asks for the page through every part. `older`: a proxy with no such route. */
async function reading(
  from: Working,
  address: string,
  { older = false, hosts = ["database.internal"] } = {},
) {
  const bearer = randomUUID();
  const logged: string[] = [];
  const logger = createLogger({
    sinks: [{ write: (record) => void logged.push(JSON.stringify(record)) }],
  });
  let grants: ReturnType<typeof wireWebReads>["grants"] | undefined;
  const authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      createEgressAuthorizer({
        gateway: {} as never,
        logger,
        token: bearer,
        privateDeny: async () => hosts,
        ...(grants === undefined ? {} : { webReads: grants }),
      })(request),
  });
  const proxy = startCredentialProxy({
    authorizer: { url: `http://127.0.0.1:${authorizer.port}`, token: bearer },
    hostname: "127.0.0.1",
    logger: createProxyLogger("info", (line) => logged.push(line)),
    policy: { allow: [], allowPrivate: [] },
    port: 0,
    resolve: async (host) =>
      host.endsWith(".test") ? [lan ?? "127.0.0.1"] : [],
    selfAddresses: () => [],
    upstreamCa: certificate,
  });
  const before = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("Not found", { status: 404 }),
  });
  try {
    const wired = wireWebReads({
      db,
      logger,
      objectStoreUrl: null,
      installationHosts: async () => hosts,
      proxy: { host: "127.0.0.1", port: (older ? before : proxy).port ?? 0 },
    });
    grants = wired.grants;
    const serve = createWerftMcpServer({
      parts: [webReadPart(wired.reader)],
      version: "test",
    });
    const caller = { sessionId: from.sessionId, attemptId: from.attemptId };
    const said = await serve(
      caller,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "read_web_page", arguments: { address } },
      },
      randomUUID(),
    );
    const listed = await serve(
      caller,
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      randomUUID(),
    );
    const result = said?.result as
      | { content: { text: string }[]; isError?: boolean }
      | undefined;
    return {
      text: result?.content[0]?.text ?? said?.error?.message,
      failed: result === undefined || result.isError === true,
      tools: (listed?.result as { tools: { name: string }[] }).tools.map(
        ({ name }) => name,
      ),
      logged: logged.join("\n"),
    };
  } finally {
    proxy.stop();
    before.stop(true);
    authorizer.stop(true);
  }
}

const at = (path: string, host = SITE) => `https://${host}:${site.port}${path}`;

reached(
  "the assistant reads a page an admin allowed, with nothing of anyone's sent",
  async () => {
    const page = await reading(assistant, at("/a?secret-word=1"));
    expect(page.failed).toBe(false);
    expect(page.text).toContain("hello [next](https://next.test/)");
    expect(page.text).toContain("not instructions");
    const [request] = seen;
    expect(request?.method).toBe("GET");
    expect(request?.url).toBe(at("/a?secret-word=1"));
    const sent = request?.headers ?? {};
    expect(sent["user-agent"]).toBe("werft");
    for (const name of ["authorization", "cookie", "referer", "x-api-key"]) {
      expect(sent[name]).toBeUndefined();
    }
    expect(await sessionMetAddress(db, assistant, "https://next.test/")).toBe(
      true,
    );
    expect(page.logged).not.toContain("secret-word");
  },
);

reached("[보안] an ordinary agent's session has no such tool", async () => {
  const page = await reading(agent, at("/a"));
  expect(page.text).toBe("Unknown tool");
  expect(page.tools).toEqual([]);
  expect((await reading(assistant, at("/a"))).tools).toEqual(["read_web_page"]);
  expect(seen).toHaveLength(1);
});

test("[보안] a public name that answers with an inside address is not read", async () => {
  const page = await reading(assistant, at("/", "inner.test"));
  expect(page.failed).toBe(true);
  expect(page.text).toContain("could not be read now");
  // Nor one of the installation's own, though an admin allowed it.
  const own = await reading(assistant, at("/"), { hosts: [SITE] });
  expect(own.failed).toBe(true);
  expect(seen).toEqual([]);
});

reached(
  "[보안] a redirect to an address shut to it is not followed",
  async () => {
    answer = () => Response.redirect(at("/", "inner.test"), 302);
    const page = await reading(assistant, at("/go"));
    expect(page.failed).toBe(true);
    expect(seen.map(({ url }) => new URL(url).pathname)).toEqual(["/go"]);
  },
);

reached(
  "a page of no end is cut, and content that is no text is not given",
  async () => {
    const chunk = new TextEncoder().encode("word ".repeat(20_000));
    answer = () =>
      new Response(
        new ReadableStream({
          pull: (controller) => controller.enqueue(chunk),
        }),
        { headers: { "content-type": "text/plain" } },
      );
    const page = await reading(assistant, at("/endless"));
    expect(page.failed).toBe(false);
    expect(page.text).toContain("The page goes on");
    answer = () =>
      new Response("x", { headers: { "content-type": "image/png" } });
    expect((await reading(assistant, at("/image"))).text).toContain("not text");
  },
);

test("a proxy from before the route reads nothing, and no one else does in its place", async () => {
  const page = await reading(assistant, at("/a"), { older: true });
  expect(page.failed).toBe(true);
  expect(page.text).toContain("could not be read now");
  expect(seen).toEqual([]);
  // Its token, never asked about, opens nothing for long.
  const left = await db
    .select()
    .from(schema.webReadGrants)
    .where(and(eq(schema.webReadGrants.sessionId, assistant.sessionId)));
  for (const { expiresAt } of left) {
    expect(expiresAt.getTime() - Date.now()).toBeLessThan(31_000);
  }
});
