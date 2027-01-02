import { afterEach, expect, test } from "bun:test";
import { createEgressForwardHandler } from "../apps/control-host/src/api/egress/egress-forward.ts";
import { routeEnvironmentWitnesses } from "../apps/control-host/src/api/egress/environment-witnesses.ts";
import {
  addressKeys,
  addressMemory,
  denyOf,
  installationHosts,
  installationRefusal,
  privateRefusal,
} from "../apps/egress-proxy/src/credential.ts";
import { createEnvironmentFiles } from "../apps/egress-proxy/src/environment-files.ts";
import { createRefusalJournal } from "../apps/egress-proxy/src/environment-witness.ts";
import { createForwardAllow } from "../apps/egress-proxy/src/forward-allow.ts";
import { startEgressProxy } from "../apps/egress-proxy/src/proxy.ts";
import { createLogger } from "../packages/observability/src/index.ts";
import type { EnvironmentFile } from "../packages/platform/src/index.ts";
import {
  createEgressPreparationAnswer,
  type WorkspaceAddress,
} from "../packages/platform/src/workers/egress-preparation.ts";
import { mint } from "../packages/system/src/wire-values.ts";
import { startFakeEgressAuthorizer } from "../packages/testkit/src/fakes/egress-authorizer.ts";

// The API's own answer to a preparation's request, read by the real proxy:
// each side's tests stand in for the other, and would agree with themselves.
const logger = createLogger({ sinks: [] });
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const stops: (() => unknown)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0).reverse()) stop();
});

const unlisted: WorkspaceAddress = {
  found: { outcome: "unlisted" },
  blocks: [],
};
const listed: WorkspaceAddress = {
  found: {
    outcome: "listed",
    workspaceId: crypto.randomUUID(),
    network: "public",
  },
  blocks: [],
};
const blocking: WorkspaceAddress = {
  ...unlisted,
  blocks: [{ kind: "block", methods: null, pathPatterns: ["^/tool"] }],
};

/** What a command is answered for `http://files.example/tool`, and what is then known of it. */
async function asked(address: WorkspaceAddress, hosts: string[] | null) {
  const unused = async () => {
    throw new Error("not asked here");
  };
  const id = crypto.randomUUID();
  const files: EnvironmentFile[] = [];
  const ofProxy = mint("egressTraceId");
  const answer = createEgressPreparationAnswer({
    asking: async () => ({ id, workspaceId: crypto.randomUUID() }),
    find: async () => address,
    installationHosts: async () => hosts,
    credentialHosts: async () => [],
    credentialRoute: async () => false,
    modelEndpoint: async () => false,
  });
  const forward = createEgressForwardHandler({
    service: {
      answer: async (question) => {
        const outcome = await answer(question);
        if (outcome === null) throw new Error("a preparation's own");
        return outcome;
      },
      start: unused,
      mark: unused,
      markAt: unused,
      who: unused,
    },
    logger,
    token: ofProxy,
  });
  const answers = routeEnvironmentWitnesses(
    {
      sawFiles: async (_, of, seen) => {
        files.push(...seen);
        return of === id;
      },
      witnessed: unused,
      comparison: unused,
      differs: unused,
      logger,
      token: ofProxy,
    },
    forward,
  );
  const api = startFakeEgressAuthorizer(({ path, headers, body }) =>
    answers(
      new Request(`http://api.invalid${path}`, {
        method: "POST",
        headers,
        body,
      }),
    ),
  );
  const resolve = async () => ["93.184.216.1"];
  const to = {
    authorizerUrl: api.url,
    token: ofProxy,
    logger: silent,
  };
  const forwardAllow = createForwardAllow({
    ...to,
    resolve,
    rules: {
      addressKeys,
      addressMemory,
      denyOf,
      installationHosts,
      installationRefusal,
      privateRefusal,
    },
  });
  const journal = createRefusalJournal();
  const began = performance.now();
  const environmentFiles = createEnvironmentFiles({
    ...to,
    journal,
    forwardAllow,
    fetchedFiles: () => null,
    sending: async () =>
      new Response("the tool", { headers: { "content-length": "8" } }),
  });
  const proxy = await startEgressProxy({
    logger: silent,
    policy: { allow: [], allowPrivate: [] },
    port: 0,
    resolve,
    undecidedHold: { ms: 0 },
    forwardAllow,
    environmentFiles,
    refusals: journal,
  });
  stops.push(
    () => api.stop(),
    () => environmentFiles.stop(),
    () => proxy.stop(),
  );
  const proxyUrl = new URL(`http://127.0.0.1:${proxy.port}`);
  proxyUrl.username = mint("egressTraceId");
  proxyUrl.password = "none";
  const response = await fetch("http://files.example/tool", {
    proxy: proxyUrl.href,
  });
  await response.body?.cancel();
  const told = await environmentFiles.tell({
    id,
    instance: crypto.randomUUID(),
    ranMs: 60_000,
    taken: true,
  });
  return {
    status: response.status,
    complete:
      told && journal.of("127.0.0.1", performance.now() - began, 0).complete,
    files: files.map(({ verdict, url }) => `${verdict} ${url}`),
  };
}

test.each([
  ["no rule of the workspace's is for", unlisted],
  ["the workspace blocks", blocking],
])("an address %s is refused, and named to the API", async (_, address) => {
  expect(await asked(address, ["db.internal"])).toEqual({
    status: 403,
    complete: true,
    files: ["unverified http://files.example/tool"],
  });
});

test("an address the workspace allows is read, and named to be compared", async () => {
  expect(await asked(listed, ["db.internal"])).toEqual({
    status: 200,
    complete: true,
    files: ["compared http://files.example/tool"],
  });
});

test("what the API cannot say yet is no refusal, and names nothing", async () => {
  expect(await asked(unlisted, null)).toEqual({
    status: 503,
    complete: false,
    files: [],
  });
});
