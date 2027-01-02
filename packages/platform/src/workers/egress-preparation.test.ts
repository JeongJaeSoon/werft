import { expect, test } from "bun:test";
import { egressClientAddressOf } from "./egress-forward-service.ts";
import {
  createEgressPreparationAnswer,
  type WorkspaceAddress,
} from "./egress-preparation.ts";

const RUN = { id: crypto.randomUUID(), workspaceId: crypto.randomUUID() };
const LISTED = {
  found: { outcome: "listed", workspaceId: RUN.workspaceId, network: "public" },
  blocks: [],
} satisfies WorkspaceAddress;

async function answer(
  address: WorkspaceAddress,
  over: Partial<Parameters<typeof createEgressPreparationAnswer>[0]> = {},
  host = "files.example",
) {
  const client = egressClientAddressOf("10.0.3.2");
  if (client === null) throw new Error("no address");
  const outcome = await createEgressPreparationAnswer({
    asking: async () => RUN,
    find: async ({ workspaceId }) =>
      workspaceId === RUN.workspaceId
        ? address
        : { found: { outcome: "unlisted" }, blocks: [] },
    installationHosts: async () => ["db.internal"],
    credentialHosts: async () => ["llm.corp"],
    credentialRoute: async () => false,
    modelEndpoint: async () => false,
    ...over,
  })({ tokenHash: new Uint8Array(32), host, port: 443, client });
  return outcome?.kind === "answer" ? outcome.answer : outcome;
}

test("what the workspace allows its sessions is opened, and told as a preparation's", async () => {
  expect(await answer(LISTED)).toEqual({
    decision: "preparation",
    id: RUN.id,
    opened: true,
    network: "public",
    deny: ["db.internal"],
    credential_hosts: ["llm.corp"],
  });
});

test("any other is told apart all the same, with what the workspace blocks there", async () => {
  const blocks = [
    { kind: "block" as const, methods: null, pathPatterns: ["^/not"] },
  ];
  expect(
    await answer({ found: { outcome: "unlisted" }, blocks }),
  ).toMatchObject({
    opened: false,
    rules: [{ kind: "block", methods: null, path_patterns: ["^/not"] }],
  });
  const none = await answer(LISTED, {}, "not a host");
  expect(none).toMatchObject({ opened: false });
  expect(none).not.toHaveProperty("rules");
});

test("[보안] an address the installation puts a key on is not opened", async () => {
  expect(
    await answer(LISTED, { credentialRoute: async () => true }),
  ).toMatchObject({ opened: false });
});

test("the id of no preparation is none, and with the installation's hosts unknown nothing is said", async () => {
  expect(await answer(LISTED, { asking: async () => null })).toBeNull();
  expect(
    await answer(LISTED, { installationHosts: async () => null }),
  ).toMatchObject({ kind: "unavailable" });
});
