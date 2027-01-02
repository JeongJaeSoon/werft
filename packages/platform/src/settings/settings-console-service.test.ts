import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import {
  listSettingsConnectionsResponseSchema,
  type Principal,
  scopesForRole,
} from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { SessionServiceError } from "../access-control/index.ts";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import type { CatalogConnection } from "../catalog/catalog.ts";
import {
  type OutboundHttp,
  OutboundRefusedError,
  type OutboundRequest,
} from "../extensions/ports/workspace-mcp-store.ts";
import type {
  SettingsConsoleResult,
  SettingsDocumentStore,
  SettingsRow,
} from "./ports/settings-document-store.ts";
import {
  createSettingsConsoleService,
  type EndpointNetwork,
} from "./settings-console-service.ts";
import type { SettingsKind } from "./settings-document.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000a1";
const USERS = {
  owner: "019a0000-0000-7000-8000-0000000000c2",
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
    scopes: [...scopesForRole("owner")],
  } as Principal,
  { kind: "api" },
  crypto.randomUUID(),
);

const AT = new Date("2026-11-04T03:00:00.000Z");
const connectionRow = (
  id: string,
  over: Partial<SettingsRow> = {},
): SettingsRow => ({
  id,
  entry: {
    kind: "anthropic",
    endpoint: "https://api.anthropic.invalid",
    auth: { kind: "api_key", stored: `connection:${id}` },
  },
  origin: "console",
  last4: "wxyz",
  createdAt: AT,
  disabledAt: null,
  ...over,
});

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SessionServiceError) {
      return {
        code: error.code,
        details: error.details,
        message: error.message,
        ...(error.retry === undefined ? {} : { retry: error.retry }),
      };
    }
    throw error;
  }
  throw new Error("expected a refusal");
}

function service(
  options: {
    rows?: Partial<Record<SettingsKind, SettingsRow[]>>;
    result?: SettingsConsoleResult;
    secretStoreOn?: boolean;
    leftOut?: string[];
    use?: { agents: number; sessions: number; judgeNamed: boolean };
    /** Resolved connections, by id; a function sees how many rereads ran. */
    resolved?:
      | Record<string, CatalogConnection>
      | ((rereads: number) => Record<string, CatalogConnection>);
    urlProblem?: string | null;
    http?: OutboundHttp;
    caughtUp?: () => Promise<void>;
    endpointNetwork?: (endpoint: string) => Promise<EndpointNetwork>;
    privateHttp?: OutboundHttp;
    publicHttp?: OutboundHttp;
  } = {},
) {
  const writes: unknown[][] = [];
  /** What each create kept the row as, when the service said. */
  const registered: unknown[] = [];
  const uses: unknown[] = [];
  const logged: Record<string, unknown>[] = [];
  const sent: OutboundRequest[] = [];
  /** The outcomes the audit log keeps, one for each row. */
  const decided: string[] = [];
  let rereads = 0;
  const result = options.result ?? { outcome: "done", receiptId: RECEIPT };
  const record =
    (name: string) =>
    async (...args: unknown[]) => {
      writes.push([name, ...args.slice(0, -1)]);
      return result;
    };
  const store: SettingsDocumentStore = {
    importEntries: async () => {
      throw new Error("not used");
    },
    decideSeed: async () => {
      throw new Error("not used");
    },
    seedEntries: async () => {
      throw new Error("not used");
    },
    carryOperatorPrivate: async () => {
      throw new Error("not used");
    },
    connectionUse: async (input) => {
      uses.push(input);
      return options.use ?? { agents: 0, sessions: 0, judgeNamed: false };
    },
    listRows: async (kind) => options.rows?.[kind] ?? [],
    create: (add, value, actor, as) => {
      if (as !== undefined) registered.push(as);
      return record("create")(add, value, actor);
    },
    setValue: record("setValue"),
    setConnectionModels: record("setConnectionModels"),
    setConnectionModelBilling: record("setConnectionModelBilling"),
    disable: record("disable"),
    enableConnection: record("enableConnection"),
    retryConnection: record("retryConnection"),
  };
  const settings = createSettingsConsoleService({
    authorization: createAuthorizationPolicy({
      agents: { agentOf: async () => null, relationTo: async () => null },
      decisions: {
        record: async ({ decision }) => void decided.push(decision.outcome),
      },
    }),
    store,
    leftOut: () => (options.leftOut ?? []).map((entry) => ({ entry })),
    secretStoreOn: options.secretStoreOn ?? true,
    reread: async () => {
      rereads += 1;
    },
    ...(options.endpointNetwork === undefined
      ? {}
      : { endpointNetwork: options.endpointNetwork }),
    discovery: {
      ...(options.privateHttp === undefined
        ? {}
        : { privateHttp: options.privateHttp }),
      ...(options.publicHttp === undefined
        ? {}
        : { publicHttp: options.publicHttp }),
      connection: (id) => {
        const resolved =
          typeof options.resolved === "function"
            ? options.resolved(rereads)
            : options.resolved;
        return resolved?.[id];
      },
      ...(options.caughtUp === undefined ? {} : { caughtUp: options.caughtUp }),
      urlProblem: () => options.urlProblem ?? null,
      http: async (request) => {
        sent.push(request);
        if (options.http === undefined) throw new Error("not used");
        return options.http(request);
      },
      log: (fields) => logged.push(fields),
    },
  });
  return {
    settings,
    writes,
    registered,
    uses,
    rereads: () => rereads,
    logged,
    sent,
    decided,
  };
}

const NEW_CONNECTION = {
  id: "console",
  kind: "anthropic" as const,
  endpoint: "https://api.anthropic.invalid",
  auth_kind: "api_key" as const,
  value: "example-key-1234",
};

describe("settings console service", () => {
  test("connections are a signed-in owner's", async () => {
    const { settings, writes } = service();
    for (const who of [caller("member"), apiKey]) {
      expect((await refusal(settings.listConnections(who))).code).toBe(
        "FORBIDDEN",
      );
      expect(
        (await refusal(settings.createConnection(who, NEW_CONNECTION))).code,
      ).toBe("FORBIDDEN");
      expect(
        (await refusal(settings.disable(who, "connection", "c"))).code,
      ).toBe("FORBIDDEN");
      expect(
        (await refusal(settings.setCredential(who, "connection", "c", "v")))
          .code,
      ).toBe("FORBIDDEN");
    }
    expect(writes).toEqual([]);
  });

  test("a connection is made stored under its own id, with the typed value, then the settings are read again", async () => {
    const { settings, writes, rereads } = service();
    const made = await settings.createConnection(caller("owner"), {
      ...NEW_CONNECTION,
      billing: "none",
    });
    expect(made).toEqual({ id: "console", receipt_id: RECEIPT });
    expect(writes).toEqual([
      [
        "create",
        {
          kind: "connection",
          id: "console",
          entry: {
            kind: "anthropic",
            endpoint: "https://api.anthropic.invalid",
            billing: "none",
            auth: { kind: "api_key", stored: "connection:console" },
          },
        },
        "example-key-1234",
      ],
    ]);
    expect(rereads()).toBe(1);
  });

  test("an empty endpoint is stored as the kind's default; a kind with none, or billing none on it, is refused", async () => {
    for (const endpoint of [undefined, "", "  "]) {
      const { settings, writes } = service();
      const { endpoint: _named, ...open } = NEW_CONNECTION;
      await settings.createConnection(caller("owner"), {
        ...open,
        ...(endpoint === undefined ? {} : { endpoint }),
      });
      expect(writes[0]?.[1]).toMatchObject({
        entry: { kind: "anthropic", endpoint: "https://api.anthropic.com" },
      });
    }
    const { settings, writes } = service();
    const { endpoint: _named, ...open } = NEW_CONNECTION;
    for (const endpoint of [undefined, "", "  "]) {
      const litellm = await refusal(
        settings.createConnection(caller("owner"), {
          ...open,
          ...(endpoint === undefined ? {} : { endpoint }),
          kind: "litellm",
        }),
      );
      expect(litellm.code).toBe("BAD_REQUEST");
      expect(litellm.details).toMatchObject({ reason_code: "invalid_entry" });
      expect(litellm.message).toContain("connections.console.endpoint");
      expect(litellm.message).toContain("litellm connection needs an endpoint");
      expect(litellm.message).not.toContain("Invalid input");
    }
    const paid = await refusal(
      settings.createConnection(caller("owner"), {
        ...open,
        billing: "none",
      }),
    );
    expect(paid.details).toMatchObject({ reason_code: "invalid_entry" });
    expect(writes).toEqual([]);
  });

  test("the list names each kind's default endpoint", async () => {
    const { settings } = service();
    expect(
      (await settings.listConnections(caller("owner"))).endpoint_defaults,
    ).toEqual({
      anthropic: "https://api.anthropic.com",
      openai_decisions: "https://api.openai.com",
    });
  });

  test("an openai_decisions connection takes OpenAI's address and an API key, and is always priced", async () => {
    const { settings, writes } = service();
    const { endpoint: _named, ...open } = NEW_CONNECTION;
    await settings.createConnection(caller("owner"), {
      ...open,
      kind: "openai_decisions",
      billing: "per_token",
    });
    expect(writes[0]?.[1]).toMatchObject({
      entry: {
        kind: "openai_decisions",
        endpoint: "https://api.openai.com",
        auth: { kind: "api_key", stored: "connection:console" },
      },
    });
    for (const refused of [
      { billing: "none" as const, endpoint: "http://luna.internal:8080" },
      { auth_kind: "bearer" as const },
    ]) {
      const { settings: again, writes: none } = service();
      const answer = await refusal(
        again.createConnection(caller("owner"), {
          ...open,
          kind: "openai_decisions",
          ...refused,
        }),
      );
      expect(answer.details, JSON.stringify(refused)).toMatchObject({
        reason_code: "invalid_entry",
      });
      expect(none).toEqual([]);
    }
  });

  test("an entry the catalog refuses and a closed secret store are refused before the store", async () => {
    const { settings, writes } = service();
    const bad = await refusal(
      settings.createConnection(caller("owner"), {
        ...NEW_CONNECTION,
        endpoint: "ftp://models.invalid",
      }),
    );
    expect(bad.code).toBe("BAD_REQUEST");
    expect(bad.details).toMatchObject({ reason_code: "invalid_entry" });
    // Anthropic takes only an api_key.
    expect(
      (
        await refusal(
          settings.createConnection(caller("owner"), {
            ...NEW_CONNECTION,
            auth_kind: "bearer",
          }),
        )
      ).code,
    ).toBe("BAD_REQUEST");
    expect(writes).toEqual([]);

    const closed = service({ secretStoreOn: false });
    expect(
      (
        await refusal(
          closed.settings.createConnection(caller("owner"), NEW_CONNECTION),
        )
      ).code,
    ).toBe("BACKEND_UNAVAILABLE");
    expect(
      (
        await refusal(
          closed.settings.setCredential(
            caller("owner"),
            "connection",
            "main",
            "v",
          ),
        )
      ).code,
    ).toBe("BACKEND_UNAVAILABLE");
    expect(closed.writes).toEqual([]);
  });

  test("a typed value shorter than 8 characters, or one a header cannot carry, is refused before the store", async () => {
    const { settings, writes, rereads } = service();
    const short = "1234567";
    for (const [refused, path] of [
      [
        settings.createConnection(caller("owner"), {
          ...NEW_CONNECTION,
          value: short,
        }),
        "connections.console.auth",
      ],
      [
        settings.setCredential(caller("owner"), "connection", "main", short),
        "connections.main.auth",
      ],
      [
        settings.setCredential(
          caller("owner"),
          "connection",
          "main",
          "example-key-1234\n",
        ),
        "connections.main.auth",
      ],
    ] as const) {
      const answer = await refusal(refused);
      expect(answer.code).toBe("BAD_REQUEST");
      expect(answer.details).toEqual({ reason_code: "invalid_entry" });
      expect(answer.message.startsWith(path)).toBe(true);
      expect(answer.message).not.toContain(short);
    }
    // Eight multi-byte characters are long enough in bytes, not in characters.
    expect(
      (
        await refusal(
          settings.setCredential(
            caller("owner"),
            "connection",
            "main",
            "ééééééé",
          ),
        )
      ).details,
    ).toEqual({ reason_code: "invalid_entry" });
    expect(writes).toEqual([]);
    expect(rereads()).toBe(0);
    await settings.setCredential(
      caller("owner"),
      "connection",
      "main",
      "12345678",
    );
    expect(writes).toEqual([
      ["setValue", { kind: "connection", id: "main" }, "12345678"],
    ]);
  });

  test("a stored connection of a kind this build no longer runs is left out of the list", async () => {
    const stored = (id: string, kind: string, endpoint: string) => ({
      id,
      entry: {
        kind,
        endpoint,
        billing: "per_token",
        auth: { kind: "api_key", stored: true },
      },
      origin: "console" as const,
      last4: "abcd",
      createdAt: new Date("2026-10-01T00:00:00.000Z"),
      disabledAt: null,
    });
    const { settings } = service({
      rows: {
        connection: [
          stored("a", "anthropic", "https://api.anthropic.com"),
          stored("legacy", "openai_responses", "https://api.openai.com/v1"),
        ],
      },
    });
    const listed = await settings.listConnections(caller("owner"));
    expect(listed.items.map((item) => item.id)).toEqual(["a"]);
    expect(
      listSettingsConnectionsResponseSchema.safeParse(listed).success,
    ).toBe(true);
  });

  test("a listed connection carries no auto mode judgement", async () => {
    const { settings } = service({
      rows: {
        connection: [
          {
            id: "a",
            entry: {
              kind: "anthropic",
              endpoint: "https://api.anthropic.com",
              billing: "per_token",
              auth: { kind: "api_key", stored: true },
            },
            origin: "console" as const,
            last4: "abcd",
            createdAt: new Date("2026-10-01T00:00:00.000Z"),
            disabledAt: null,
          },
        ],
      },
    });
    const listed = await settings.listConnections(caller("owner"));
    expect(listed.items.map((item) => item.id)).toEqual(["a"]);
    expect("auto_mode" in (listed.items[0] ?? {})).toBe(false);
    expect("setConnectionAutoMode" in settings).toBe(false);
  });

  test("the store's refusals map to their codes and reason", async () => {
    for (const [result, code, reason] of [
      [{ outcome: "actor_inactive" }, "FORBIDDEN", "role"],
      [{ outcome: "not_found" }, "NOT_FOUND", undefined],
      [
        { outcome: "conflict", reason: "already_exists" },
        "REVISION_CONFLICT",
        "already_exists",
      ],
      [
        { outcome: "conflict", reason: "not_stored" },
        "REVISION_CONFLICT",
        "not_stored",
      ],
      [
        { outcome: "conflict", reason: "disabled" },
        "REVISION_CONFLICT",
        "disabled",
      ],
    ] as const) {
      const { settings, rereads } = service({ result });
      const refused = await refusal(
        settings.disable(caller("owner"), "connection", "console"),
      );
      expect(refused.code).toBe(code);
      if (reason !== undefined) {
        expect(refused.details).toMatchObject({ reason_code: reason });
      }
      expect(rereads()).toBe(0);
    }
  });

  test.each(["enableConnection", "retryConnection"] as const)(
    "%s is a signed-in owner's, writes through the store and rereads",
    async (act) => {
      const { settings, writes, rereads } = service();
      for (const who of [caller("member"), apiKey]) {
        expect((await refusal(settings[act](who, "console"))).code).toBe(
          "FORBIDDEN",
        );
      }
      expect(writes).toEqual([]);
      expect(rereads()).toBe(0);
      expect(await settings[act](caller("owner"), "console")).toEqual({
        id: "console",
        receipt_id: RECEIPT,
      });
      expect(writes).toEqual([[act, "console"]]);
      expect(rereads()).toBe(1);
    },
  );

  test("an enable the store refuses says why, and the settings are not read again", async () => {
    for (const [result, code, reason, message] of [
      [{ outcome: "actor_inactive" }, "FORBIDDEN", "role", undefined],
      [{ outcome: "not_found" }, "NOT_FOUND", undefined, undefined],
      [
        { outcome: "conflict", reason: "not_disabled" },
        "REVISION_CONFLICT",
        "not_disabled",
        "is not disabled",
      ],
      [
        { outcome: "conflict", reason: "definition_active" },
        "REVISION_CONFLICT",
        "definition_active",
        "another connection in use",
      ],
      [
        { outcome: "conflict", reason: "needs_value" },
        "REVISION_CONFLICT",
        "needs_value",
        "stored value is gone",
      ],
    ] as const) {
      const { settings, rereads } = service({ result });
      const refused = await refusal(
        settings.enableConnection(caller("owner"), "console"),
      );
      expect(refused.code).toBe(code);
      if (reason !== undefined) {
        expect(refused.details).toMatchObject({ reason_code: reason });
      }
      if (message !== undefined) expect(refused.message).toContain(message);
      expect(rereads()).toBe(0);
    }
  });

  test("a stored connection of a removed kind the store refuses takes no key, models or enabling", async () => {
    const owner = caller("owner");
    for (const write of [
      (settings: ReturnType<typeof service>["settings"]) =>
        settings.setCredential(
          owner,
          "connection",
          "codex",
          "example-key-5678",
        ),
      (settings: ReturnType<typeof service>["settings"]) =>
        settings.setConnectionModels(owner, "codex", { models: ["gpt-5"] }),
      (settings: ReturnType<typeof service>["settings"]) =>
        settings.enableConnection(owner, "codex"),
    ]) {
      const { settings, rereads } = service({
        result: { outcome: "conflict", reason: "kind_unsupported" },
      });
      expect(await refusal(write(settings))).toEqual({
        code: "REVISION_CONFLICT",
        details: { reason_code: "kind_unsupported" },
        message:
          "codex: a connection of this kind is no longer accepted; it may only be disabled",
      });
      expect(rereads()).toBe(0);
    }
  });

  test("the list tells each row's state; never a value", async () => {
    const { settings } = service({
      rows: {
        connection: [
          connectionRow("console"),
          connectionRow("empty", { last4: null }),
          connectionRow("off", { disabledAt: AT }),
          connectionRow("fake", { origin: "import" }),
          connectionRow("broken"),
        ],
      },
      leftOut: ["connection:broken"],
    });
    const listed = await settings.listConnections(caller("owner"));
    // No operator's list opens a connection: the field stays, always null.
    expect(listed.credential_hosts).toBeNull();
    expect(
      listed.items.map((item) => [item.id, item.origin, item.state]),
    ).toEqual([
      ["broken", "console", "unresolved"],
      ["console", "console", "active"],
      ["empty", "console", "needs_value"],
      ["fake", "import", "active"],
      ["off", "console", "disabled"],
    ]);
    expect(listed.items.find((item) => item.id === "console")).toMatchObject({
      credential: { source: "stored", last4: "wxyz" },
      created_at: AT.toISOString(),
    });
    expect(JSON.stringify(listed)).not.toContain("connection:console");
  });
});

describe("the connection kinds", () => {
  const { endpoint: _named, ...open } = NEW_CONNECTION;

  test("anthropic, litellm and openai_decisions connections are made", async () => {
    const { settings, writes } = service();
    await settings.createConnection(caller("owner"), { ...open, id: "a" });
    await settings.createConnection(caller("owner"), {
      ...open,
      id: "l",
      kind: "litellm",
      endpoint: "https://litellm.example.invalid",
      auth_kind: "bearer",
    });
    await settings.createConnection(caller("owner"), {
      ...open,
      id: "d",
      kind: "openai_decisions",
    });
    expect(
      writes.map(
        (write) => (write[1] as { entry: { kind: string } }).entry.kind,
      ),
    ).toEqual(["anthropic", "litellm", "openai_decisions"]);
  });
});

describe("what disabling a connection would leave without a model", () => {
  const rows = { connection: [connectionRow("console")] };

  test("only a signed-in owner asks, and a refusal reads nothing", async () => {
    const { settings, uses } = service({ rows });
    for (const who of [caller("member"), apiKey]) {
      expect(
        (await refusal(settings.connectionImpact(who, "console"))).code,
      ).toBe("FORBIDDEN");
    }
    expect(uses).toEqual([]);
  });

  test("an id the console does not hold is not found, and nothing is counted", async () => {
    const { settings, uses } = service({ rows });
    expect(
      (await refusal(settings.connectionImpact(caller("owner"), "other"))).code,
    ).toBe("NOT_FOUND");
    expect(uses).toEqual([]);
  });

  test("what runs on the connection comes back as counts only", async () => {
    const { settings, uses } = service({
      rows,
      use: { agents: 3, sessions: 2, judgeNamed: true },
    });
    const impact = await settings.connectionImpact(caller("owner"), "console");
    expect(impact).toEqual({
      id: "console",
      agent_count: 3,
      session_count: 2,
      judge_used: true,
    });
    expect(uses).toEqual([{ connectionId: "console" }]);
  });
});

describe("a connection's models", () => {
  test("only a signed-in owner sets them", async () => {
    const { settings, writes } = service({
      rows: { connection: [connectionRow("console")] },
    });
    for (const who of [caller("member"), apiKey]) {
      expect(
        (
          await refusal(
            settings.setConnectionModels(who, "console", {
              add_models: ["m"],
            }),
          )
        ).code,
      ).toBe("FORBIDDEN");
    }
    expect(writes).toEqual([]);
  });

  test("are written as what changed of the list, and a repeat is refused", async () => {
    const { settings, writes } = service({
      rows: { connection: [connectionRow("console")] },
    });
    expect(
      (
        await refusal(
          settings.setConnectionModels(caller("owner"), "console", {
            add_models: ["a", "a"],
          }),
        )
      ).code,
    ).toBe("BAD_REQUEST");
    expect(writes).toEqual([]);
    await settings.setConnectionModels(caller("owner"), "console", {
      add_models: ["a", "b"],
      remove_models: ["c"],
    });
    await settings.setConnectionModels(caller("owner"), "console", {
      models: ["a", "b"],
    });
    expect(writes).toEqual([
      ["setConnectionModels", "console", { add: ["a", "b"], remove: ["c"] }],
      ["setConnectionModels", "console", { whole: ["a", "b"] }],
    ]);
  });

  test("a whole list that is not the stored one is refused as changed", async () => {
    const { settings } = service({
      rows: { connection: [connectionRow("console")] },
      result: { outcome: "conflict", reason: "list_changed" },
    });
    expect(
      await refusal(
        settings.setConnectionModels(caller("owner"), "console", {
          models: ["a"],
        }),
      ),
    ).toMatchObject({
      code: "REVISION_CONFLICT",
      details: { reason_code: "list_changed" },
    });
  });

  test("are listed with the connection", async () => {
    const { settings } = service({
      rows: {
        connection: [
          connectionRow("console", { models: ["claude-sonnet-5"] }),
          connectionRow("bare"),
        ],
      },
    });
    const listed = await settings.listConnections(caller("owner"));
    expect(listed.items.map((item) => [item.id, item.models])).toEqual([
      ["bare", []],
      ["console", ["claude-sonnet-5"]],
    ]);
  });
});

describe("reading a connection's models from its provider", () => {
  const KEY = "example-model-key";
  const resolved = (
    endpoint = "https://api.anthropic.invalid",
  ): CatalogConnection => ({
    provider: {
      kind: "anthropic",
      endpoint,
      auth: {
        kind: "api_key",
        value: KEY,
        ref: { stored: "connection:console" },
      },
    },
    models: [],
  });
  const listing = async () => ({
    status: 200,
    headers: new Headers(),
    text: JSON.stringify({
      data: [
        { id: "claude-sonnet-5", display_name: "Claude Sonnet 5" },
        { id: "claude-haiku-5", display_name: "Claude Haiku 5" },
      ],
      has_more: false,
    }),
  });

  test("only a signed-in owner asks, and nothing is sent for anyone else", async () => {
    const { settings, sent } = service({
      rows: { connection: [connectionRow("console")] },
      resolved: { console: resolved() },
      http: listing,
    });
    for (const who of [caller("member"), apiKey]) {
      expect(
        (await refusal(settings.discoverConnectionModels(who, "console"))).code,
      ).toBe("FORBIDDEN");
    }
    expect(sent).toEqual([]);
  });

  test("marks the saved models, lists the ones the provider dropped, writes nothing and logs counts only", async () => {
    const { settings, writes, sent, logged } = service({
      rows: {
        connection: [
          connectionRow("console", {
            models: ["claude-retired-4", "claude-haiku-5"],
          }),
        ],
      },
      resolved: { console: resolved("https://api.anthropic.invalid/") },
      http: listing,
    });
    const answered = await settings.discoverConnectionModels(
      caller("owner"),
      "console",
    );
    expect(answered).toEqual({
      models: [
        {
          id: "claude-sonnet-5",
          display_name: "Claude Sonnet 5",
          selected: false,
        },
        {
          id: "claude-haiku-5",
          display_name: "Claude Haiku 5",
          selected: true,
        },
      ],
      missing: ["claude-retired-4"],
      skipped: 0,
      truncated: false,
    });
    expect(sent.map((request) => request.url)).toEqual([
      "https://api.anthropic.invalid/v1/models?limit=1000",
    ]);
    expect(writes).toEqual([]);
    expect(logged).toEqual([
      {
        connection_id: "console",
        outcome: "listed",
        models: 2,
        skipped: 0,
        missing: 1,
        truncated: false,
      },
    ]);
    expect(JSON.stringify(logged)).not.toContain(KEY);
  });

  test("asks with the key as stored now, one another replica just changed included; a failed read sends nothing", async () => {
    let current = false;
    let down: Error | null = null;
    const rotated = resolved();
    if (rotated.provider.auth.kind === "api_key") {
      rotated.provider.auth = {
        ...rotated.provider.auth,
        value: "rotated-model-key",
      };
    }
    const { settings, sent } = service({
      rows: { connection: [connectionRow("console")] },
      resolved: () => ({ console: current ? rotated : resolved() }),
      caughtUp: async () => {
        if (down !== null) throw down;
        current = true;
      },
      http: listing,
    });
    await settings.discoverConnectionModels(caller("owner"), "console");
    expect(sent.map((request) => request.headers)).toEqual([
      expect.objectContaining({ "x-api-key": "rotated-model-key" }),
    ]);
    down = new Error("settings unreadable");
    current = false;
    expect(
      await refusal(
        settings.discoverConnectionModels(caller("owner"), "console"),
      ).catch((error: unknown) => error),
    ).toBe(down);
    expect(sent).toHaveLength(1);
  });

  test("each state refuses before anything is sent", async () => {
    const cases: Array<{
      rows: SettingsRow[];
      leftOut?: string[];
      resolved?: Record<string, CatalogConnection>;
      code: string;
      reason?: string;
    }> = [
      { rows: [], code: "NOT_FOUND" },
      {
        rows: [
          connectionRow("console", {
            entry: {
              kind: "openai_decisions",
              endpoint: "https://api.openai.invalid",
              auth: { kind: "api_key", stored: "connection:console" },
            },
          }),
        ],
        code: "REVISION_CONFLICT",
        reason: "kind_unsupported",
      },
      // An older replica's Codex connection, though this server resolves a
      // connection under its id.
      {
        rows: [
          connectionRow("console", {
            entry: {
              kind: "openai_responses",
              endpoint: "https://api.openai.invalid/v1",
              auth: { kind: "api_key", stored: "connection:console" },
            },
          }),
        ],
        resolved: { console: resolved() },
        code: "REVISION_CONFLICT",
        reason: "kind_unsupported",
      },
      {
        rows: [connectionRow("console", { disabledAt: AT })],
        code: "REVISION_CONFLICT",
        reason: "disabled",
      },
      {
        rows: [connectionRow("console", { last4: null })],
        code: "REVISION_CONFLICT",
        reason: "needs_value",
      },
      {
        rows: [connectionRow("console")],
        leftOut: ["connection:console"],
        code: "BACKEND_UNAVAILABLE",
        reason: "credential_unresolved",
      },
    ];
    for (const item of cases) {
      const { settings, sent } = service({
        rows: { connection: item.rows },
        ...(item.leftOut === undefined ? {} : { leftOut: item.leftOut }),
        resolved: item.resolved ?? {},
        http: listing,
      });
      const refused = await refusal(
        settings.discoverConnectionModels(caller("owner"), "console"),
      );
      expect([
        refused.code,
        (refused.details as { reason_code?: string } | undefined)?.reason_code,
        // Only the credential a replica has not read yet comes right by waiting.
        refused.retry !== undefined,
      ]).toEqual([
        item.code,
        item.reason,
        item.reason === "credential_unresolved",
      ]);
      expect(sent).toEqual([]);
    }
  });

  test("a connection this replica has not read yet is read again once", async () => {
    const { settings, rereads } = service({
      rows: { connection: [connectionRow("console")] },
      resolved: (count) => (count === 0 ? {} : { console: resolved() }),
      http: listing,
    });
    const answered = await settings.discoverConnectionModels(
      caller("owner"),
      "console",
    );
    expect(answered.models).toHaveLength(2);
    expect(rereads()).toBe(1);
  });

  test("an endpoint the API may not send its key to is refused closed", async () => {
    for (const problem of ["url_insecure"]) {
      const { settings, sent } = service({
        rows: { connection: [connectionRow("console")] },
        resolved: { console: resolved() },
        urlProblem: problem,
        http: listing,
      });
      const refused = await refusal(
        settings.discoverConnectionModels(caller("owner"), "console"),
      );
      expect(refused.code).toBe("BAD_REQUEST");
      expect(refused.details).toEqual({ reason_code: problem });
      expect(sent).toEqual([]);
    }
  });

  test("the provider's refusals map to a code and reason, never carrying the key or body", async () => {
    const cases: Array<[OutboundHttp, string, string, number | undefined]> = [
      [
        async () => ({ status: 401, headers: new Headers(), text: KEY }),
        "BAD_REQUEST",
        "provider_unauthorized",
        401,
      ],
      [
        async () => ({ status: 307, headers: new Headers(), text: "" }),
        "BAD_REQUEST",
        "provider_answered",
        307,
      ],
      [
        async () => {
          throw new OutboundRefusedError("unreachable", "refused");
        },
        "BACKEND_UNAVAILABLE",
        "provider_unreachable",
        undefined,
      ],
      [
        async () => {
          throw new OutboundRefusedError("address_not_allowed", "private");
        },
        "BAD_REQUEST",
        "address_not_allowed",
        undefined,
      ],
      [
        async () => ({ status: 200, headers: new Headers(), text: "not json" }),
        "BACKEND_UNAVAILABLE",
        "provider_failed",
        undefined,
      ],
      [
        async () => ({
          status: 200,
          headers: new Headers(),
          text: JSON.stringify({ data: [{ id: KEY }] }),
        }),
        "BAD_REQUEST",
        "credential_reflected",
        undefined,
      ],
    ];
    for (const [http, code, reason, status] of cases) {
      const { settings, logged } = service({
        rows: { connection: [connectionRow("console")] },
        resolved: { console: resolved() },
        http,
      });
      const refused = await refusal(
        settings.discoverConnectionModels(caller("owner"), "console"),
      );
      expect<string>(refused.code).toBe(code);
      expect(refused.details).toEqual({
        reason_code: reason,
        ...(status === undefined ? {} : { provider_status: status }),
      });
      expect(refused.message).not.toContain(KEY);
      expect(JSON.stringify(logged)).not.toContain(KEY);
      expect(logged).toEqual([
        {
          connection_id: "console",
          outcome: reason,
          provider_status: status ?? null,
        },
      ]);
    }
  });
});

describe("a repository's own GitHub App key", () => {
  const pem = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
  const repositoryRow = (id: string, auth: unknown): SettingsRow => ({
    id,
    entry: { url: "https://github.example/acme/app", branch: "main", auth },
    origin: "import",
    last4: "----",
    createdAt: AT,
    disabledAt: null,
  });
  const rows = {
    repository: [
      repositoryRow("platform-app", {
        kind: "github_app",
        app_id: 7,
        installation_id: 8,
        api_base: "https://github.example/api/v3",
        stored: "repository:platform-app",
      }),
      repositoryRow("console-app", { kind: "github_app" }),
      repositoryRow("url-repo", {
        kind: "bearer",
        stored: "repository:url-repo",
      }),
    ],
  };

  test("an owner sees those in use with the key's last four, and no one else does", async () => {
    const [own, ...others] = rows.repository;
    if (own === undefined) throw new Error("no row");
    const { settings } = service({
      rows: {
        repository: [
          { ...own, id: "unset", last4: null },
          own,
          { ...own, id: "gone", disabledAt: AT },
          ...others,
        ],
      },
    });
    const app = {
      url: "https://github.example/acme/app",
      app_id: 7,
      installation_id: 8,
      created_at: AT.toISOString(),
    };
    expect(await settings.listRepositories(caller("owner"))).toEqual({
      items: [
        {
          ...app,
          id: "platform-app",
          state: "active",
          credential: { source: "stored", last4: "----" },
        },
        {
          ...app,
          id: "unset",
          state: "needs_value",
          credential: { source: "stored", last4: null },
        },
      ],
    });
    for (const who of [caller("member"), apiKey]) {
      expect((await refusal(settings.listRepositories(who))).code).toBe(
        "FORBIDDEN",
      );
    }
  });

  test("an owner replaces it with an RSA private key, which reaches the store and not the answer", async () => {
    const { settings, writes } = service({ rows });
    const changed = await settings.setCredential(
      caller("owner"),
      "repository",
      "platform-app",
      pem.replace(/\n/g, "\r\n"),
    );
    expect(changed).toEqual({ id: "platform-app", receipt_id: RECEIPT });
    expect(writes).toEqual([
      ["setValue", { kind: "repository", id: "platform-app" }, pem.trim()],
    ]);
  });

  test("a member or an API key is refused and nothing is written", async () => {
    const { settings, writes } = service({ rows });
    for (const who of [caller("member"), apiKey]) {
      expect(
        (
          await refusal(
            settings.setCredential(who, "repository", "platform-app", pem),
          )
        ).code,
      ).toBe("FORBIDDEN");
    }
    expect(writes).toEqual([]);
  });

  test("anything but an RSA private key is 400 invalid_private_key, never echoed", async () => {
    const { settings, writes } = service({ rows });
    const value = "example-not-a-key-1234";
    const refused = await refusal(
      settings.setCredential(
        caller("owner"),
        "repository",
        "platform-app",
        value,
      ),
    );
    expect(refused.code).toBe("BAD_REQUEST");
    expect(refused.details).toEqual({ reason_code: "invalid_private_key" });
    expect(JSON.stringify(refused)).not.toContain(value);
    expect(writes).toEqual([]);
  });

  test("a URL repository, one on the console's App or an unknown id is 404", async () => {
    const { settings, writes } = service({ rows });
    for (const id of ["url-repo", "console-app", "missing"]) {
      expect(
        (
          await refusal(
            settings.setCredential(caller("owner"), "repository", id, pem),
          )
        ).code,
      ).toBe("NOT_FOUND");
    }
    expect(writes).toEqual([]);
  });
});

describe("a new connection's network", () => {
  const INSIDE = {
    ...NEW_CONNECTION,
    kind: "litellm" as const,
    endpoint: "http://llm.corp:4000",
  };
  const judging = (answer: EndpointNetwork, asked: string[] = []) => ({
    endpointNetwork: async (endpoint: string) => {
      asked.push(endpoint);
      return answer;
    },
  });

  test("nothing is resolved for a caller who may not write, or for an entry that is refused", async () => {
    const asked: string[] = [];
    const { settings, writes } = service(
      judging({ network: "private" }, asked),
    );
    for (const who of [caller("member"), apiKey]) {
      expect(
        (
          await refusal(
            settings.createConnection(who, {
              ...INSIDE,
              acknowledge_private: true,
            }),
          )
        ).code,
      ).toBe("FORBIDDEN");
    }
    expect(
      (
        await refusal(
          settings.createConnection(caller("owner"), {
            ...INSIDE,
            endpoint: "ftp://llm.corp",
            acknowledge_private: true,
          }),
        )
      ).details,
    ).toMatchObject({ reason_code: "invalid_entry" });
    expect(asked).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("an endpoint on the internal network is refused until an owner acknowledges it", async () => {
    const { settings, writes, registered, decided } = service(
      judging({ network: "private" }),
    );
    for (const acknowledge_private of [undefined, false]) {
      const unacknowledged = await refusal(
        settings.createConnection(caller("owner"), {
          ...INSIDE,
          ...(acknowledge_private === undefined ? {} : { acknowledge_private }),
        }),
      );
      expect(unacknowledged.code).toBe("BAD_REQUEST");
      expect(unacknowledged.details).toEqual({
        reason_code: "private_address_unacknowledged",
      });
      // The warning the owner acknowledges: what is sent to this server.
      expect(unacknowledged.message).toContain("whole conversation");
      expect(unacknowledged.message).toContain("acknowledge_private");
    }
    expect(writes).toEqual([]);
    // Only asked: the audit log has no allow to read as a change.
    expect(decided).toEqual([]);
    const made = await settings.createConnection(caller("owner"), {
      ...INSIDE,
      billing: "none",
      acknowledge_private: true,
    });
    expect(made).toEqual({ id: "console", receipt_id: RECEIPT });
    expect(writes).toHaveLength(1);
    expect(decided).toEqual(["allow"]);
    // Plain http and billing none are a private row's alone.
    expect(writes[0]?.[1]).toMatchObject({
      entry: { endpoint: "http://llm.corp:4000", billing: "none" },
    });
    expect(registered).toEqual([
      { network: "private", acknowledgedPrivate: true },
    ]);
  });

  test("an acknowledgement opens nothing that is never reached", async () => {
    const { settings, writes } = service(
      judging({ problem: "address_not_allowed" }),
    );
    const never = await refusal(
      settings.createConnection(caller("owner"), {
        ...INSIDE,
        acknowledge_private: true,
      }),
    );
    expect(never.code).toBe("BAD_REQUEST");
    expect(never.details).toEqual({ reason_code: "address_not_allowed" });
    expect(writes).toEqual([]);
  });

  test("a public endpoint is kept as public: https only, and never unbilled", async () => {
    const { settings, writes, registered } = service(
      judging({ network: "public" }),
    );
    // An acknowledgement nobody needed is not recorded as one.
    await settings.createConnection(caller("owner"), {
      ...NEW_CONNECTION,
      acknowledge_private: true,
    });
    expect(registered).toEqual([
      { network: "public", acknowledgedPrivate: false },
    ]);
    const plain = await refusal(
      settings.createConnection(caller("owner"), {
        ...INSIDE,
        id: "plain",
        acknowledge_private: true,
      }),
    );
    expect(plain.details).toEqual({ reason_code: "url_insecure" });
    const unbilled = await refusal(
      settings.createConnection(caller("owner"), {
        ...NEW_CONNECTION,
        id: "unbilled",
        billing: "none",
      }),
    );
    expect(unbilled.details).toEqual({ reason_code: "invalid_entry" });
    expect(unbilled.message).toContain("connections.unbilled.billing");
    expect(writes).toHaveLength(1);
  });

  test("a name that does not resolve, or hosts that cannot be told, save nothing and may be tried again", async () => {
    for (const [problem, reason] of [
      ["unreachable", "endpoint_unreachable"],
      ["installation_hosts_unavailable", "installation_hosts_unavailable"],
      ["installation_hosts_pending", "installation_hosts_pending"],
    ] as const) {
      const { settings, writes } = service(judging({ problem }));
      const failed = await refusal(
        settings.createConnection(caller("owner"), {
          ...INSIDE,
          acknowledge_private: true,
        }),
      );
      expect(failed.code).toBe("BACKEND_UNAVAILABLE");
      expect(failed.details).toEqual({ reason_code: reason });
      expect(writes).toEqual([]);
    }
  });

  test("hosts that cannot be told say why, where the database is what could not tell them; the reason code is the same, and only one with no such cause is to be tried again", async () => {
    for (const [cause, said] of [
      [undefined, "could not be told just now; nothing"],
      [
        "database_function_refused",
        "cannot be told: the database function that reads the database server's addresses was refused, as its owner may not read server files or this role may not run it; nothing",
      ],
      [
        "database_addresses_unreadable",
        "cannot be told: the database server's addresses could not be read; nothing",
      ],
    ] as const) {
      const { settings, writes } = service(
        judging({
          problem: "installation_hosts_unavailable",
          ...(cause === undefined ? {} : { cause }),
        }),
      );
      const thrown = await settings
        .createConnection(caller("owner"), {
          ...INSIDE,
          acknowledge_private: true,
        })
        .catch((error: unknown) => error);
      expect(thrown).toBeInstanceOf(SessionServiceError);
      const failed = thrown as SessionServiceError;
      expect(failed.code).toBe("BACKEND_UNAVAILABLE");
      expect(failed.details).toEqual({
        reason_code: "installation_hosts_unavailable",
      });
      // To be tried again, in a second, only where nothing names a cause.
      expect(
        failed.message.endsWith(
          `.endpoint: this installation's own addresses ${said} was saved${cause === undefined ? ", try again" : ""}`,
        ),
      ).toBe(true);
      expect(failed.retry).toEqual(
        cause === undefined ? { afterSeconds: 1 } : undefined,
      );
      expect(writes).toEqual([]);
    }
  });

  test("a private connection's model list is asked under the private rules, not the operator's list", async () => {
    const key = "sk-ant-example-0001";
    const resolved = (network?: "public" | "private") => ({
      console: {
        provider: {
          kind: "litellm" as const,
          endpoint: "http://llm.corp:4000",
          auth: {
            kind: "bearer" as const,
            value: key,
            ref: { stored: "connection:console" },
          },
        },
        models: [],
        ...(network === undefined ? {} : { network }),
      },
    });
    const row = connectionRow("console", {
      entry: {
        kind: "litellm",
        endpoint: "http://llm.corp:4000",
        auth: { kind: "bearer", stored: "connection:console" },
      },
    });
    const viaPrivate: OutboundRequest[] = [];
    const answer = async (request: OutboundRequest) => {
      viaPrivate.push(request);
      return {
        status: 200,
        headers: new Headers(),
        text: JSON.stringify({ data: [{ id: "model-a" }] }),
      };
    };
    const inside = service({
      rows: { connection: [row] },
      resolved: resolved("private"),
      // Plain http off the operator's list: not asked for a private row.
      urlProblem: "url_insecure",
      privateHttp: answer,
    });
    const listed = await inside.settings.discoverConnectionModels(
      caller("owner"),
      "console",
    );
    expect(listed.models.map((model) => model.id)).toEqual(["model-a"]);
    expect(viaPrivate).toHaveLength(1);
    expect(inside.sent).toEqual([]);
    // A row with no network keeps to the operator's list, as before.
    const before = service({
      rows: { connection: [row] },
      resolved: resolved(),
      urlProblem: "url_insecure",
      privateHttp: answer,
    });
    expect(
      (
        await refusal(
          before.settings.discoverConnectionModels(caller("owner"), "console"),
        )
      ).details,
    ).toEqual({ reason_code: "url_insecure" });
    expect(viaPrivate).toHaveLength(1);
  });

  test("a public connection's model list is asked under the judgment at use: refused for an address of the installation's own, held while those cannot be told", async () => {
    const row = connectionRow("console", {
      entry: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.com",
        auth: { kind: "api_key", stored: "connection:console" },
      },
    });
    const resolved = (network?: "public") => ({
      console: {
        provider: {
          kind: "anthropic" as const,
          endpoint: "https://api.anthropic.com",
          auth: {
            kind: "api_key" as const,
            value: "sk-ant-example-0002",
            ref: { stored: "connection:console" },
          },
        },
        models: [],
        ...(network === undefined ? {} : { network }),
      },
    });
    const refusedFor =
      (reason: "address_not_allowed" | "installation_hosts_pending") =>
      async (): Promise<never> => {
        throw new OutboundRefusedError(reason, "refused before sending");
      };
    for (const [reason, status] of [
      ["address_not_allowed", "BAD_REQUEST"],
      ["installation_hosts_pending", "BACKEND_UNAVAILABLE"],
    ] as const) {
      const { settings, sent } = service({
        rows: { connection: [row] },
        resolved: resolved("public"),
        publicHttp: refusedFor(reason),
      });
      const refused = await refusal(
        settings.discoverConnectionModels(caller("owner"), "console"),
      );
      expect([refused.code, refused.details]).toEqual([
        status,
        { reason_code: reason },
      ]);
      // Not the operator-list client either.
      expect(sent).toEqual([]);
    }
    // A row with no network goes through the operator-list client, which
    // holds a host off the private list to the same judgment itself.
    const before = service({
      rows: { connection: [row] },
      resolved: resolved(),
      publicHttp: refusedFor("address_not_allowed"),
      http: async () => ({
        status: 200,
        headers: new Headers(),
        text: JSON.stringify({ data: [{ id: "model-a" }] }),
      }),
    });
    await before.settings.discoverConnectionModels(caller("owner"), "console");
    expect(before.sent).toHaveLength(1);
  });
});
