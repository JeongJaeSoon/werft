import { describe, expect, test } from "bun:test";
import { type Principal, scopesForRole } from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import { refusal } from "../testing/refusal.ts";
import type {
  SettingsDocumentStore,
  SettingsImportResult,
} from "./ports/settings-document-store.ts";
import type { SettingsEntries } from "./settings-document.ts";
import { createSettingsDocumentService } from "./settings-document-service.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const USERS = {
  admin: "019a0000-0000-7000-8000-0000000000c2",
  member: "019a0000-0000-7000-8000-0000000000c3",
} as const;
const RECEIPT = "019a0000-0000-7000-8000-0000000000e1";

function caller(who: keyof typeof USERS): Caller {
  return callerFor(
    userPrincipal(USERS[who], WORKSPACE, who),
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
    scopes: [...scopesForRole("admin")],
  } as Principal,
  { kind: "api" },
  crypto.randomUUID(),
);

const ENTRIES: SettingsEntries = {
  connections: {
    console: {
      kind: "anthropic",
      endpoint: "https://api.anthropic.invalid",
      auth: { kind: "api_key", stored: "connection:console" },
    },
  },
  connection_models: {},
  repositories: {},
};

const PLAN = {
  add: [],
  unchanged: [],
  inactive: [],
  needs_value: [],
  conflicts: [],
};

function service(result: SettingsImportResult) {
  const asked: Array<Parameters<SettingsDocumentStore["importEntries"]>> = [];
  let reread = 0;
  const store: Pick<SettingsDocumentStore, "exportEntries" | "importEntries"> =
    {
      exportEntries: async () => ({
        entries: ENTRIES,
        last4: new Map([["connection:console", "wxyz"]]),
      }),
      importEntries: async (...args) => {
        asked.push(args);
        return result;
      },
    };
  const settings = createSettingsDocumentService({
    authorization: createAuthorizationPolicy({
      agents: { agentOf: async () => null, isAdmin: async () => false },
      decisions: { record: async () => {} },
    }),
    store,
    reread: async () => {
      reread += 1;
    },
  });
  return { settings, asked, rereads: () => reread };
}

const DOCUMENT = {
  version: 1,
  connections: {
    console: {
      kind: "anthropic",
      endpoint: "https://api.anthropic.invalid",
      auth: { kind: "api_key", stored: true },
    },
  },
  repositories: {},
};

describe("settings document service", () => {
  test("only a signed-in admin exports or imports: a member and an API key are refused", async () => {
    const { settings, asked } = service({
      ...PLAN,
      outcome: "dry_run",
      receipt_ids: [],
    });
    for (const who of [caller("member"), apiKey]) {
      expect((await refusal(settings.export(who))).code).toBe("FORBIDDEN");
      expect(
        (await refusal(settings.import(who, DOCUMENT, { dryRun: true }))).code,
      ).toBe("FORBIDDEN");
    }
    expect(asked).toEqual([]);
    const exported = await settings.export(caller("admin"));
    expect(exported.document.connections.console).toEqual({
      kind: "anthropic",
      endpoint: "https://api.anthropic.invalid",
      auth: { kind: "api_key", stored: true, last4: "wxyz" },
    });
    expect(exported.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(JSON.stringify(exported)).not.toContain("connection:console");
  });

  test("an admin's import names its actor", async () => {
    const { settings, asked, rereads } = service({
      ...PLAN,
      add: [
        {
          kind: "connection",
          id: "console",
          entry: ENTRIES.connections.console as never,
        },
      ],
      needs_value: ["connection:console"],
      outcome: "applied",
      receipt_ids: [RECEIPT],
    });
    const answered = await settings.import(caller("admin"), DOCUMENT, {
      dryRun: false,
    });
    expect(answered).toEqual({
      outcome: "applied",
      added: ["connection:console"],
      unchanged: [],
      inactive: [],
      needs_value: ["connection:console"],
      receipt_ids: [RECEIPT],
    });
    const [entries, options] = asked[0] ?? [];
    expect(entries).toEqual(ENTRIES);
    expect(options?.dryRun).toBe(false);
    expect(options?.actor?.userId).toBe(USERS.admin);
    expect(rereads()).toBe(1);
  });

  test("a refused plan maps to 409 for a conflict; a bad entry or an env reference is 400", async () => {
    const conflict = service({
      ...PLAN,
      conflicts: ["connection:console"],
      outcome: "refused",
      receipt_ids: [],
    });
    expect(
      await refusal(
        conflict.settings.import(caller("admin"), DOCUMENT, { dryRun: false }),
      ),
    ).toEqual({
      code: "REVISION_CONFLICT",
      details: {
        reason_code: "settings_conflict",
        entries: ["connection:console"],
      },
    });
    expect(conflict.rereads()).toBe(0);
    for (const auth of [
      { kind: "api_key", stored: "connection:other" },
      { kind: "api_key", value_env: "ANTHROPIC_API_KEY" },
    ]) {
      const bad = await refusal(
        conflict.settings.import(
          caller("admin"),
          {
            ...DOCUMENT,
            connections: {
              console: { ...DOCUMENT.connections.console, auth },
            },
          },
          { dryRun: false },
        ),
      );
      expect(bad).toEqual({
        code: "BAD_REQUEST",
        details: { reason_code: "invalid_document" },
      });
    }
    expect(conflict.asked).toHaveLength(1);
  });

  test("an import naming an openai_responses connection is 400, dry run too, and reaches no store", async () => {
    const { settings, asked, rereads } = service({
      ...PLAN,
      outcome: "applied",
      receipt_ids: [],
    });
    const document = {
      ...DOCUMENT,
      connections: {
        ...DOCUMENT.connections,
        codex: {
          kind: "openai_responses",
          auth: { kind: "api_key", stored: true },
        },
      },
    };
    for (const dryRun of [true, false]) {
      expect(
        await refusal(settings.import(caller("admin"), document, { dryRun })),
      ).toEqual({
        code: "BAD_REQUEST",
        details: { reason_code: "invalid_document" },
      });
    }
    expect(asked).toEqual([]);
    expect(rereads()).toBe(0);
  });

  test("an admin demoted before the write commits is refused", async () => {
    const { settings } = service({ outcome: "actor_inactive" });
    expect(
      (
        await refusal(
          settings.import(caller("admin"), DOCUMENT, { dryRun: false }),
        )
      ).code,
    ).toBe("FORBIDDEN");
  });
});

describe("an added repository's network", () => {
  const GHE = {
    url: "https://ghe.corp/org/app.git",
    branch: "main",
    auth: {
      kind: "github_app" as const,
      app_id: 7,
      installation_id: 9,
      stored: true,
      api_base: "https://ghe.corp/api/v3",
    },
  };
  const REPOSITORIES = {
    ...DOCUMENT,
    connections: {},
    repositories: {
      ghe: GHE,
      held: {
        url: "https://github.com/org/held.git",
        branch: "main",
        auth: { kind: "github_app" },
      },
    },
  };

  function judged(answer: Record<string, unknown>) {
    const looked: string[] = [];
    const asked: Array<Parameters<SettingsDocumentStore["importEntries"]>[1]> =
      [];
    const settings = createSettingsDocumentService({
      authorization: createAuthorizationPolicy({
        agents: { agentOf: async () => null, isAdmin: async () => false },
        decisions: { record: async () => {} },
      }),
      store: {
        exportEntries: async () => ({ entries: ENTRIES, last4: new Map() }),
        importEntries: async (_entries, options) => {
          asked.push(options);
          return {
            ...PLAN,
            // `held` is a row the installation has already.
            add: [{ kind: "repository", id: "ghe", entry: GHE as never }],
            unchanged: ["repository:held"],
            outcome: options.dryRun ? "dry_run" : "applied",
            receipt_ids: [],
          };
        },
      },
      reread: async () => {},
      repositoryNetwork: async (url) => {
        looked.push(url);
        return answer as never;
      },
    });
    return { settings, looked, asked };
  }

  test("only what the import adds is judged, before it writes, and written with its network", async () => {
    const { settings, looked, asked } = judged({ network: "private" });
    await settings.import(caller("admin"), REPOSITORIES, { dryRun: false });
    expect(looked).toEqual(["https://ghe.corp/org/app.git"]);
    expect(asked.map((options) => options.dryRun)).toEqual([true, false]);
    expect(asked[1]?.repositoryNetworks).toEqual(new Map([["ghe", "private"]]));
  });

  test("a git host that may not be registered refuses the import as a connection's endpoint would, and nothing is written", async () => {
    for (const [answer, code, details] of [
      [
        { problem: "address_not_allowed" },
        "BAD_REQUEST",
        { reason_code: "address_not_allowed" },
      ],
      [
        { problem: "unreachable" },
        "BACKEND_UNAVAILABLE",
        { reason_code: "endpoint_unreachable" },
      ],
      [
        { problem: "installation_hosts_unavailable" },
        "BACKEND_UNAVAILABLE",
        { reason_code: "installation_hosts_unavailable" },
      ],
      [
        { problem: "installation_hosts_pending" },
        "BACKEND_UNAVAILABLE",
        { reason_code: "installation_hosts_pending" },
      ],
    ] as const) {
      const { settings, asked } = judged(answer);
      expect(
        await refusal(
          settings.import(caller("admin"), REPOSITORIES, { dryRun: false }),
        ),
      ).toEqual({ code, details });
      expect(asked.map((options) => options.dryRun)).toEqual([true]);
    }
  });
});
