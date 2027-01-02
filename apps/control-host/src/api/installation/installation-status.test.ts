import { expect, test } from "bun:test";
import { type Principal, scopesForRole } from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
  type KeyServiceTrouble,
  SessionServiceError,
} from "@werft-ai/platform";
import {
  createInstallationStatusReader,
  noDiskQuotaFromEnv,
  noDiskQuotaWarning,
} from "./installation-status.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";

function person(role: "owner" | "member") {
  return callerFor(
    {
      kind: "user",
      id: `019a0000-0000-7000-8000-0000000000c${role.length}`,
      workspace_id: WORKSPACE,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
}

const apiKey = callerFor(
  {
    kind: "api_key",
    id: "key-1",
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("owner")],
  } as Principal,
  { kind: "api" },
  crypto.randomUUID(),
);

const reader = createInstallationStatusReader({
  authorization: createAuthorizationPolicy({
    agents: { agentOf: async () => null, relationTo: async () => null },
    decisions: { record: async () => {} },
  }),
  status: { profile: "test", no_disk_quota: true },
});

const outcome = (run: Promise<unknown>) =>
  run.then(
    () => "allowed",
    (error: unknown) =>
      error instanceof SessionServiceError ? error.code : String(error),
  );

test("owners read the status; a member and an API key do not", async () => {
  for (const role of ["owner"] as const)
    expect(await reader.read(person(role))).toEqual({
      profile: "test",
      no_disk_quota: true,
    });
  expect(await outcome(reader.read(person("member")))).toBe("FORBIDDEN");
  expect(await outcome(reader.read(apiKey))).toBe("FORBIDDEN");
});

test("the installation's own addresses are read afresh on every read, as the watch tells them now", async () => {
  let hosts: "known" | "pending" = "pending";
  const watching = createInstallationStatusReader({
    authorization: createAuthorizationPolicy({
      agents: { agentOf: async () => null, relationTo: async () => null },
      decisions: { record: async () => {} },
    }),
    status: { profile: "production", no_disk_quota: false },
    installationHosts: () =>
      hosts === "known"
        ? { state: "known" }
        : {
            state: "pending",
            reason_code: "installation_hosts_pending",
            cause: "egress_proxy_silent",
            since: "2026-11-30T00:00:00.000Z",
          },
  });
  expect((await watching.read(person("owner"))).installation_hosts).toEqual({
    state: "pending",
    reason_code: "installation_hosts_pending",
    cause: "egress_proxy_silent",
    since: "2026-11-30T00:00:00.000Z",
  });
  hosts = "known";
  expect((await watching.read(person("owner"))).installation_hosts).toEqual({
    state: "known",
  });
});

test("what keeps the key service from being used is told while it does, to an owner alone", async () => {
  let trouble: KeyServiceTrouble | null = {
    reason: "key_disabled",
    since: new Date("2026-12-27T00:00:00.000Z"),
  };
  let asked = 0;
  const watching = createInstallationStatusReader({
    authorization: createAuthorizationPolicy({
      agents: { agentOf: async () => null, relationTo: async () => null },
      decisions: { record: async () => {} },
    }),
    status: { profile: "production", no_disk_quota: false },
    keyServiceTrouble: async () => {
      asked += 1;
      return trouble;
    },
  });
  expect((await watching.read(person("owner"))).key_service_trouble).toEqual({
    reason: "key_disabled",
    since: "2026-12-27T00:00:00.000Z",
  });
  // Refused before the key service is asked, and the refusal tells nothing.
  const refused = await watching.read(person("member")).then(
    () => null,
    (error: unknown) => error,
  );
  if (!(refused instanceof SessionServiceError)) throw new Error("allowed");
  expect(refused.code).toBe("FORBIDDEN");
  expect(
    JSON.stringify([refused.message, refused.details]).includes("key_"),
  ).toBe(false);
  expect(asked).toBe(1);
  trouble = null;
  expect(await watching.read(person("owner"))).toEqual({
    profile: "production",
    no_disk_quota: false,
  });
  expect(asked).toBe(2);
});

test("the disk is measured for each owner's read, and for no one else's", async () => {
  let measured = 0;
  const watching = createInstallationStatusReader({
    authorization: createAuthorizationPolicy({
      agents: { agentOf: async () => null, relationTo: async () => null },
      decisions: { record: async () => {} },
    }),
    status: { profile: "production", no_disk_quota: false },
    workspaceDisk: async () => {
      measured += 1;
      return { state: "unmeasured", reason: "cluster" };
    },
  });
  for (const times of [1, 2]) {
    expect((await watching.read(person("owner"))).workspace_disk).toEqual({
      state: "unmeasured",
      reason: "cluster",
    });
    expect(measured).toBe(times);
  }
  expect(await outcome(watching.read(person("member")))).toBe("FORBIDDEN");
  expect(measured).toBe(2);
});

test("only the exact off the scheduler accepts means no disk quota", () => {
  expect(noDiskQuotaFromEnv({ EXECUTION_WORKSPACE_QUOTA: "off" })).toBe(true);
  for (const value of [undefined, "on", "", "OFF"])
    expect(noDiskQuotaFromEnv({ EXECUTION_WORKSPACE_QUOTA: value })).toBe(
      false,
    );
});

test("the start-time warning says not for production on a test installation", () => {
  expect(noDiskQuotaWarning("test")).toContain("not for production");
  expect(noDiskQuotaWarning("production")).toContain("Turn the XFS quota on");
});
