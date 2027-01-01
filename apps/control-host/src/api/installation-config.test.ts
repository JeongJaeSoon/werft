import { describe, expect, test } from "bun:test";
import {
  type InstallationConfigEntries,
  scopesForRole,
} from "@werft-ai/contracts";
import type { AuditExportProgress, Database } from "@werft-ai/db";
import { createPostgresInstallationConfigStore } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  addedRedirectHostOverlaps,
  callerFor,
  createAuthorizationPolicy,
  liveRuntimes,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { InstallationConfigSource } from "../wiring/installation-config.ts";
import type { CheckpointStorageConfig } from "./checkpoints.ts";
import {
  auditExportStatusOf,
  createInstallationConfigAdmin,
  sessionArchiveStatusOf,
} from "./installation-config.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const OWNER = "019a0000-0000-7000-8000-0000000000c1";

const storage = (protection: "locked" | "unversioned") =>
  ({ protection }) as CheckpointStorageConfig;

/** A view holding only what the answer reads, saved as given. */
const viewWith = (redirectHosts: string[], exporting = false) =>
  ({
    audit_export_enabled: { value: exporting },
    packages_redirect_hosts: {
      value: redirectHosts,
      default: [],
      saved: redirectHosts.length > 0,
      blocked: false,
    },
  }) as unknown as InstallationConfigEntries;

/** The export is off in these scenes, and then nothing is counted. */
const uncounted = async (): Promise<never> => {
  throw new Error("the waiting rows were counted while the export is off");
};

const authorization = () =>
  createAuthorizationPolicy({
    agents: { agentOf: async () => null, relationTo: async () => null },
    decisions: { record: async () => {} },
  });

const signInAdmin = () =>
  callerFor(
    {
      kind: "user",
      id: OWNER,
      workspace_id: WORKSPACE,
      role: "owner",
      scopes: [...scopesForRole("owner")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );

test("archiving is available only where the object store holds versions", () => {
  expect(sessionArchiveStatusOf("disabled")).toEqual({
    available: false,
    reason: "object_store_disabled",
  });
  expect(sessionArchiveStatusOf(storage("unversioned"))).toEqual({
    available: false,
    reason: "unversioned",
  });
  expect(sessionArchiveStatusOf(storage("locked"))).toEqual({
    available: true,
    reason: null,
  });
});

describe("how the audit export stands", () => {
  const now = Date.parse("2026-12-25T12:00:00.000Z");
  const ago = (minutes: number) => new Date(now - minutes * 60_000);
  const statusOf = (
    last: Partial<NonNullable<AuditExportProgress["last"]>> | null,
    available = true,
  ) =>
    auditExportStatusOf({
      available,
      now,
      progress: {
        last: last && {
          state: "running",
          stateSince: ago(60),
          locked: true,
          checkedAt: ago(0),
          uploadedAt: ago(2),
          ...last,
        },
        waitingRows: 12,
        oldestWaitingAt: ago(3),
        readingEarlierRows: true,
      },
    });

  test("off, and unavailable without an object store, with nothing counted", () => {
    const idle = {
      stopped_since: null,
      checked_at: null,
      waiting_rows: null,
      oldest_waiting_at: null,
      reading_earlier_rows: false,
      last_uploaded_at: null,
      object_lock: null,
    };
    expect(auditExportStatusOf({ available: true, progress: null })).toEqual({
      ...idle,
      state: "off",
      reason: null,
    });
    expect(auditExportStatusOf({ available: false, progress: null })).toEqual({
      ...idle,
      state: "unavailable",
      reason: "object_store_disabled",
    });
  });

  test("running, with what waits and the last upload", () => {
    expect(statusOf({})).toEqual({
      state: "running",
      reason: null,
      stopped_since: null,
      checked_at: "2026-12-25T12:00:00.000Z",
      waiting_rows: 12,
      oldest_waiting_at: "2026-12-25T11:57:00.000Z",
      reading_earlier_rows: true,
      last_uploaded_at: "2026-12-25T11:58:00.000Z",
      object_lock: true,
    });
  });

  test("waiting before the reconciler's first word and once it has said nothing for ten minutes", () => {
    expect(statusOf(null)).toMatchObject({ state: "waiting", reason: null });
    expect(statusOf({ checkedAt: ago(10) }).state).toBe("running");
    expect(
      statusOf({ checkedAt: ago(11), state: "object_store_failed" }),
    ).toMatchObject({ state: "waiting", reason: null });
  });

  test("stopped with its reason and since when; a key that changed under ten minutes ago is an upgrade under way", () => {
    expect(
      statusOf({ state: "object_store_failed", stateSince: ago(1) }),
    ).toMatchObject({
      state: "stopped",
      reason: "object_store_failed",
      stopped_since: "2026-12-25T11:59:00.000Z",
    });
    for (const state of ["key_missing", "key_differs"] as const) {
      expect(statusOf({ state, stateSince: ago(9) })).toMatchObject({
        state: "running",
        reason: null,
      });
      expect(statusOf({ state, stateSince: ago(10) })).toMatchObject({
        state: "stopped",
        reason: state,
      });
    }
  });
});

describe("turning the audit export on", () => {
  const adminWith = (reason: "object_store_disabled" | "unversioned") => {
    const saves: unknown[] = [];
    const admin = createInstallationConfigAdmin({
      authorization: authorization(),
      source: {
        view: async () => viewWith([], saves.length > 0),
      } as InstallationConfigSource,
      store: {
        setValues: async ({ values }) => {
          saves.push(values);
          return { changed: true };
        },
        allowedAddresses: async () => [],
        budgetTimeZoneChange: async () => null,
        savedAddressRefusals: async () => [],
        auditExportProgress: async () => ({
          last: null,
          waitingRows: 0,
          oldestWaitingAt: null,
          readingEarlierRows: false,
        }),
      },
      sessionArchive: { available: false, reason },
      liveRuntimes: noRuntime,
    });
    return { admin, saves };
  };

  test("is refused without an object store, saying why, and turning it off is not", async () => {
    const { admin, saves } = adminWith("object_store_disabled");
    expect((await admin.read(signInAdmin())).audit_export).toMatchObject({
      state: "unavailable",
      reason: "object_store_disabled",
    });
    expect(
      await refusalOf(
        admin.change(signInAdmin(), { audit_export_enabled: true }),
      ),
    ).toMatchObject({
      code: "BAD_REQUEST",
      details: {
        reason_code: "object_store_disabled",
        issues: [{ path: "audit_export_enabled" }],
      },
    });
    expect(saves).toEqual([]);
    await admin.change(signInAdmin(), { audit_export_enabled: false });
    expect(saves).toEqual([{ audit_export_enabled: false }]);
  });

  test("is saved over any bucket, one that keeps no versions too, and the answer says it waits for the reconciler", async () => {
    const { admin, saves } = adminWith("unversioned");
    const answer = await admin.change(signInAdmin(), {
      audit_export_enabled: true,
    });
    expect(saves).toEqual([{ audit_export_enabled: true }]);
    expect(answer.audit_export?.state).toBe("waiting");
  });
});

const noRuntime = async () => ({
  runtimes: 0,
  turnsAtOnce: null,
  reportedAt: null,
});

test("the read says the lowest isolation level the deployment set, and nothing where it was not given", async () => {
  const admin = (lowest?: "standard") =>
    createInstallationConfigAdmin({
      authorization: authorization(),
      source: { view: async () => viewWith([]) } as InstallationConfigSource,
      store: {
        setValues: async () => ({ changed: false }),
        allowedAddresses: async () => [],
        savedAddressRefusals: async () => [],
        budgetTimeZoneChange: async () => null,
        auditExportProgress: uncounted,
      },
      sessionArchive: { available: true, reason: null },
      liveRuntimes: noRuntime,
      ...(lowest === undefined
        ? {}
        : {
            isolation: () => ({ standard: true, highest: false, lowest }),
          }),
    });
  expect(
    (await admin("standard").read(signInAdmin())).lowest_isolation_level,
  ).toBe("standard");
  expect(await admin().read(signInAdmin())).not.toHaveProperty(
    "lowest_isolation_level",
  );
});

test("both the read and the save say whether this deployment can archive, and sums what every live runtime says it runs at once, and says how many there are", async () => {
  const status = { available: false, reason: "unversioned" } as const;
  const asked = new Date("2026-12-08T03:00:00.000Z");
  const runtime = {
    revokedAt: null,
    reportedAt: asked,
    turnsAtOnce: 8,
  };
  let rows = [
    { ...runtime, id: "a" },
    { ...runtime, id: "b" },
  ];
  const admin = createInstallationConfigAdmin({
    authorization: authorization(),
    source: {
      view: async () => viewWith([]),
    } as InstallationConfigSource,
    store: {
      setValues: async () => ({ changed: true }),
      allowedAddresses: async () => [],
      budgetTimeZoneChange: async () => null,
      savedAddressRefusals: async () => [
        { host: "github.com:443", reason: "packages_redirect_host" },
      ],
      auditExportProgress: uncounted,
    },
    sessionArchive: status,
    liveRuntimes: () =>
      liveRuntimes({
        rows: { list: async () => rows },
        queue: { heldByToken: async () => new Map() },
        now: asked,
      }),
  });
  const owner = signInAdmin();
  const read = await admin.read(owner);
  expect(read.allowed_address_refusals).toEqual([
    { host: "github.com:443", reason: "packages_redirect_host" },
  ]);
  expect(read.session_archive).toEqual(status);
  expect(read.conversation_runtimes).toBe(2);
  expect(read.conversation_turns_at_once).toBe(16);
  expect(read.conversation_turns_reported_at).toBe("2026-12-08T03:00:00.000Z");
  rows = [];
  const saved = await admin.change(owner, { checkpoint_gc_dry_run: false });
  expect(saved.session_archive).toEqual(status);
  expect(saved.conversation_runtimes).toBe(0);
  expect(saved.conversation_turns_at_once).toBeNull();
  expect(saved.conversation_turns_reported_at).toBeNull();
  expect(saved.receipt_id).toBeString();
});

test("the read and the save say when a saved budget time zone starts cutting months; one the database does not know is refused", async () => {
  const change = {
    previous: "UTC",
    applies_from: "2027-01-01T00:00:00.000Z",
  };
  const admin = createInstallationConfigAdmin({
    authorization: authorization(),
    source: {
      view: async () => viewWith([]),
    } as InstallationConfigSource,
    store: {
      setValues: async ({ values }) =>
        values.budget_time_zone === "Asia/Seoul"
          ? { changed: true }
          : { changed: false, unknownTimeZone: "America/Ciudad_Juarez" },
      allowedAddresses: async () => [],
      budgetTimeZoneChange: async () => change,
      savedAddressRefusals: async () => [],
      auditExportProgress: uncounted,
    },
    sessionArchive: { available: true, reason: null },
    liveRuntimes: noRuntime,
  });
  expect((await admin.read(signInAdmin())).budget_time_zone_change).toEqual(
    change,
  );
  expect(
    (await admin.change(signInAdmin(), { budget_time_zone: "Asia/Seoul" }))
      .budget_time_zone_change,
  ).toEqual(change);
  expect(
    await refusalOf(
      admin.change(signInAdmin(), {
        budget_time_zone: "America/Ciudad_Juarez",
      }),
    ),
  ).toEqual({
    code: "BAD_REQUEST",
    details: {
      reason_code: "unknown_time_zone",
      issues: [
        {
          path: "budget_time_zone",
          message:
            "The database does not know the time zone America/Ciudad_Juarez; choose another IANA time zone name",
        },
      ],
    },
  });
});

test("a member who saves installation settings is refused and nothing is stored or receipted", async () => {
  const saves: unknown[] = [];
  const admin = createInstallationConfigAdmin({
    authorization: authorization(),
    source: {
      view: async () => viewWith([]),
    } as InstallationConfigSource,
    store: {
      setValues: async (input) => {
        saves.push(input);
        return { changed: true };
      },
      allowedAddresses: async () => [],
      budgetTimeZoneChange: async () => null,
      savedAddressRefusals: async () => [],
      auditExportProgress: uncounted,
    },
    sessionArchive: { available: true, reason: null },
    liveRuntimes: noRuntime,
  });
  const member = callerFor(
    {
      kind: "user",
      id: crypto.randomUUID(),
      workspace_id: WORKSPACE,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );
  for (const values of [
    { session_cleanup_after_days: 30 },
    { audit_export_enabled: true },
  ]) {
    await expect(admin.change(member, values)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  }
  expect(saves).toEqual([]);
});

test("a change made from a value that is no longer the saved one is refused, and the saved one stays", async () => {
  const client = await migratedPGlite();
  try {
    const db = drizzle(client, { schema }) as unknown as Database;
    const owner = signInAdmin();
    await db
      .insert(schema.workspaces)
      .values({ id: WORKSPACE, name: "W", slug: "w-1" });
    await db.insert(schema.users).values({
      id: OWNER,
      email: "owner@example.invalid",
      displayName: "Owner",
    });
    await db
      .insert(schema.memberships)
      .values({ workspaceId: WORKSPACE, userId: OWNER, role: "owner" });
    const store = createPostgresInstallationConfigStore(db);
    const saved = { mode: "count", after_days: 90 } as const;
    await store.importValue("session_archiving", saved);
    const admin = createInstallationConfigAdmin({
      authorization: authorization(),
      source: { view: async () => viewWith([]) } as InstallationConfigSource,
      store: {
        ...store,
        savedAddressRefusals: async () => [],
        auditExportProgress: uncounted,
      },
      sessionArchive: { available: true, reason: null },
      liveRuntimes: noRuntime,
    });
    const change = { mode: "move", after_days: 365 } as const;
    expect(
      await refusalOf(
        admin.change(owner, {
          session_archiving: change,
          expected_session_archiving: { mode: "move", after_days: 90 },
        }),
      ),
    ).toMatchObject({ details: { reason_code: "settings_changed" } });
    expect((await store.readAll()).session_archiving).toEqual(saved);

    await admin.change(owner, {
      session_archiving: change,
      expected_session_archiving: saved,
    });
    expect((await store.readAll()).session_archiving).toEqual(change);
  } finally {
    await client.close();
  }
}, 60_000);

/**
 * An owner over a saved redirect list and every workspace's allowed
 * addresses, whose store refuses as the Postgres one does under its lock.
 */
function overlapAdmin(saved: string[]) {
  const saves: unknown[] = [];
  const allowed = [
    { host: "cdn.example.test", port: 443 },
    { host: "fd00::15", port: 8443 },
    { host: "10.0.3.15", port: 443 },
  ];
  const admin = createInstallationConfigAdmin({
    authorization: authorization(),
    source: {
      view: async () => viewWith(saved),
    } as InstallationConfigSource,
    store: {
      setValues: async (input) => {
        const after = input.values.packages_redirect_hosts;
        const redirectOverlaps = Array.isArray(after)
          ? addedRedirectHostOverlaps(saved, after, allowed)
          : [];
        if (redirectOverlaps.length > 0) {
          return { changed: false, redirectOverlaps };
        }
        saves.push(input.values);
        return { changed: true };
      },
      allowedAddresses: async () => allowed,
      budgetTimeZoneChange: async () => null,
      savedAddressRefusals: async () => [],
      auditExportProgress: uncounted,
    },
    sessionArchive: { available: true, reason: null },
    liveRuntimes: noRuntime,
  });
  return { admin, saves };
}

async function refusalOf(run: Promise<unknown>) {
  try {
    await run;
  } catch (error) {
    if (!(error instanceof SessionServiceError)) throw error;
    return { code: error.code, details: error.details };
  }
  throw new Error("not refused");
}

test("[보안] package download hosts a workspace also allows directly are refused, each named, and nothing is stored", async () => {
  const { admin, saves } = overlapAdmin([]);
  expect(
    await refusalOf(
      admin.change(signInAdmin(), {
        packages_redirect_hosts: [
          "CDN.example.test:443",
          "free.example.test:443",
          "[FD00::15]:8443",
        ],
        checkpoint_gc_dry_run: false,
      }),
    ),
  ).toEqual({
    code: "BAD_REQUEST",
    details: {
      reason_code: "allowed_address_overlap",
      issues: [
        {
          path: "packages_redirect_hosts",
          message:
            "Package download hosts that a workspace also allows its agents to reach directly: CDN.example.test:443, [FD00::15]:8443. Remove them there, or leave them off this list",
        },
      ],
      hosts: ["CDN.example.test:443", "[FD00::15]:8443"],
    },
  });
  expect(saves).toEqual([]);
});

test("the same hosts at another port, or names beside them, are saved", async () => {
  const { admin, saves } = overlapAdmin([]);
  const hosts = [
    "cdn.example.test:444",
    "a.cdn.example.test:443",
    "example.test:443",
    "[fd00::15]:443",
  ];
  const answer = await admin.change(signInAdmin(), {
    packages_redirect_hosts: hosts,
  });
  expect(saves).toEqual([{ packages_redirect_hosts: hosts }]);
  expect(answer.packages_redirect_overlaps).toEqual([]);
});

test("a list saved before the overlap was refused stays: other settings still save, and the read and the save name what overlaps", async () => {
  const { admin, saves } = overlapAdmin([
    "cdn.example.test:443",
    "free.example.test:443",
  ]);
  expect((await admin.read(signInAdmin())).packages_redirect_overlaps).toEqual([
    "cdn.example.test:443",
  ]);
  const answer = await admin.change(signInAdmin(), {
    checkpoint_gc_dry_run: false,
  });
  expect(saves).toEqual([{ checkpoint_gc_dry_run: false }]);
  expect(answer.packages_redirect_overlaps).toEqual(["cdn.example.test:443"]);
});

describe("a list that already overlaps (PM 12-15: only a save adding an overlap is refused)", () => {
  const saved = [
    "cdn.example.test:443",
    "[fd00::15]:8443",
    "free.example.test:443",
  ];

  test("taking one overlapping entry off while another stays is saved", async () => {
    const { admin, saves } = overlapAdmin(saved);
    const answer = await admin.change(signInAdmin(), {
      packages_redirect_hosts: ["[fd00::15]:8443", "free.example.test:443"],
    });
    expect(saves).toEqual([
      { packages_redirect_hosts: ["[fd00::15]:8443", "free.example.test:443"] },
    ]);
    expect(answer.receipt_id).toBeString();
  });

  test("adding an entry that overlaps nothing is saved", async () => {
    const { admin, saves } = overlapAdmin(saved);
    const answer = await admin.change(signInAdmin(), {
      packages_redirect_hosts: [...saved, "mirror.example.test:443"],
    });
    expect(saves).toEqual([
      { packages_redirect_hosts: [...saved, "mirror.example.test:443"] },
    ]);
    expect(answer.receipt_id).toBeString();
  });

  test("[보안] adding an entry that newly overlaps is refused, naming only it, and nothing is stored", async () => {
    const { admin, saves } = overlapAdmin(saved);
    const refusal = await refusalOf(
      admin.change(signInAdmin(), {
        packages_redirect_hosts: [...saved, "10.0.3.15:443"],
      }),
    );
    expect(refusal).toMatchObject({
      code: "BAD_REQUEST",
      details: {
        reason_code: "allowed_address_overlap",
        hosts: ["10.0.3.15:443"],
      },
    });
    expect(saves).toEqual([]);
  });
});
