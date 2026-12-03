import { expect, test } from "bun:test";
import {
  API_ERROR_CODE_VALUES,
  agentGitHubInputSchema,
  agentGitHubSettingsInputSchema,
  agentSummarySchema,
  CONVERSATION_TURN_REQUESTER_KIND_VALUES,
  getReceiptResponseSchema,
  githubPolicyStartSchema,
  listAgentGitHubRepositoriesResponseSchema,
  listConversationTurnsResponseSchema,
  policyPinsSchema,
  RECEIPT_OPERATION_VALUES,
  RUNTIME_KIND_VALUES,
  receiptSchema,
  repositoryRefOf,
  sessionEventSchema,
  storedAgentGitHubSchema,
  storedAgentGitHubSettingsSchema,
  storedWorkspaceSettingsSchema,
  workspaceMcpServerSchema,
  workspaceSettingsSchema,
} from "@werft-ai/contracts";

import { assertProperty, fc } from "./property.ts";

type Path = readonly string[];

/** The part of a zod schema this test uses; testkit does not depend on zod. */
type Schema = {
  parse(value: unknown): unknown;
  safeParse(
    value: unknown,
  ):
    | { success: true; data: unknown }
    | { success: false; error: { issues: unknown[] } };
};

/**
 * One place a build reads what another build wrote: a stored row, a snapshot,
 * a release pin or a response a newer or older server sent.
 */
type ReadSchema = {
  name: string;
  read: Schema;
  /** A value this build writes; every array on a path holds at least one item. */
  row: unknown;
  /**
   * Objects that take a key this build does not know: `dropped` reads
   * without it, `kept` as stored. "*" is every item of an array.
   */
  extraAt?: readonly {
    path: Path;
    kept: boolean;
    value?: fc.Arbitrary<unknown>;
  }[];
  /**
   * Strings that read a value this build does not know as stored. Where
   * `empty` is false the empty string is still refused.
   */
  openAt?: readonly {
    path: Path;
    known: readonly string[];
    empty: boolean;
  }[];
  /** The write side, which refuses what the read takes. */
  write?: Schema;
};

const AT = "2026-09-22T01:00:00.000Z";
const USER = "019a0000-0000-7000-8000-0000000000a1";
const SESSION = "019a0000-0000-7000-8000-000000000102";

const FEATURES = {
  workflows: false,
  actions: true,
  checks: false,
  issues: false,
  review: true,
};
const SETTINGS = {
  repositories: ["infra"],
  features: { ...FEATURES, merge: false },
  actions_allow: [{ workflow: "ci.yml" }],
};
const PIN = { repositories: ["app"], features: FEATURES, actions_allow: [] };

const turn = (requester: object) => ({
  id: "019a0000-0000-7000-8000-0000000000c1",
  started_at: AT,
  ended_at: null,
  state: "decided",
  limit: null,
  refusal: null,
  requester,
  decision: "no_reply",
  models: [],
  input_tokens: 0,
  output_tokens: 0,
  cost_usd: "0",
  unpriced_calls: 0,
  slack_thread: null,
  thread_task_session_id: null,
});

const READ_SCHEMAS: readonly ReadSchema[] = [
  {
    // #2368
    name: "workspace settings",
    read: storedWorkspaceSettingsSchema,
    row: workspaceSettingsSchema.parse({}),
    extraAt: [
      { path: [], kept: false },
      { path: ["achievement_judge"], kept: false },
    ],
    write: workspaceSettingsSchema,
  },
  {
    // #2373
    name: "agent GitHub settings row",
    read: storedAgentGitHubSettingsSchema,
    row: SETTINGS,
    extraAt: [{ path: ["features"], kept: false }],
    write: agentGitHubSettingsInputSchema,
  },
  {
    // #2373
    name: "session GitHub start snapshot",
    read: githubPolicyStartSchema,
    row: {
      enabled: true,
      revision: 4,
      settings: SETTINGS,
      push_attached: "allow",
    },
    extraAt: [
      { path: [], kept: false },
      { path: ["settings", "features"], kept: false },
    ],
  },
  {
    // #2373: the release id hashes the pin as stored.
    name: "release pin",
    read: policyPinsSchema,
    row: { github: PIN },
    extraAt: [
      { path: ["github", "features"], kept: true, value: fc.boolean() },
    ],
  },
  {
    // #2373: every switch grants, so one this build does not know is left out.
    name: "pin as a policy reads it",
    read: storedAgentGitHubSchema,
    row: PIN,
    extraAt: [{ path: ["features"], kept: false, value: fc.boolean() }],
    write: agentGitHubInputSchema,
  },
  {
    // #2385
    name: "receipt read",
    read: getReceiptResponseSchema,
    row: {
      id: "019a0000-0000-7000-8000-000000000101",
      operation: "append_message",
      target_ref: { session_id: SESSION, turn_id: "1", request_id: null },
      status: "failed",
      result: null,
      error: { code: "INTERNAL_ERROR", message: "It stopped" },
      created_at: AT,
      updated_at: AT,
    },
    openAt: [
      { path: ["operation"], known: RECEIPT_OPERATION_VALUES, empty: false },
      { path: ["error", "code"], known: API_ERROR_CODE_VALUES, empty: false },
    ],
    write: receiptSchema,
  },
  {
    // #2401
    name: "workspace MCP server",
    read: workspaceMcpServerSchema,
    row: {
      id: "019a0000-0000-7000-8000-00000000c0a1",
      name: "tracker",
      url: "https://mcp.example.com/v1/mcp",
      auth_kind: "bearer",
      redirect_uri: null,
      oauth: null,
      bearer: { last4: "abcd" },
      connection: {
        state: "active",
        reauth_reason: null,
        connected_by: { user_id: USER, display_name: "Admin" },
        connected_at: AT,
        granted_scope: null,
        access_expires_at: null,
      },
      tools: [{ name: "search", description: null }],
      tools_skipped: 0,
      tools_read_at: AT,
      created_by: null,
      created_at: AT,
    },
    openAt: [
      { path: ["auth_kind"], known: ["oauth", "bearer", "none"], empty: false },
    ],
  },
  {
    // #2432, #2455
    name: "conversation turn page",
    read: listConversationTurnsResponseSchema,
    row: {
      // An unknown kind never carries an id, so both rows start without one.
      items: [turn({ kind: "slack_user" }), turn({ kind: "operator" })],
      next_cursor: null,
    },
    openAt: [
      {
        path: ["items", "*", "requester", "kind"],
        known: CONVERSATION_TURN_REQUESTER_KIND_VALUES,
        empty: true,
      },
    ],
  },
  {
    name: "agent list summary",
    read: agentSummarySchema,
    row: {
      version: {
        version_no: 1,
        role: "재무 분석가",
        instructions: "분기 보고서를 읽고 이상치를 요약한다.",
        mcp_servers: [],
        credential_refs: ["github"],
      },
      connection_id: null,
      release_label: null,
      release_model: null,
      bound_credential_refs: [],
      admins: ["Kim"],
      needs_input_count: 1,
      running_count: 2,
      parked_wait_count: 0,
      slack_action: "home_unset",
      pending_channel_count: 0,
      engine: "pi_coding_agent",
      channels: ["slack", "github"],
    },
    openAt: [
      {
        path: ["engine"],
        known: RUNTIME_KIND_VALUES,
        empty: false,
      },
    ],
  },
  {
    // #123: an event's payload is open, and a reader keeps what it does not know.
    name: "session event",
    read: sessionEventSchema,
    row: { id: "41", event: "status", data: { phase: "running" } },
    extraAt: [{ path: ["data"], kept: true }],
  },
  {
    name: "agent GitHub repository page",
    read: listAgentGitHubRepositoriesResponseSchema,
    row: {
      installations: [],
      installation_id: null,
      page: 1,
      per_page: 30,
      total_count: 1,
      repositories: [
        {
          github_repository_id: 5,
          full_name: "acme/widget",
          default_branch: "main",
          private: false,
          catalog_id: "widget",
          repository: "acme/widget",
          ref: repositoryRefOf("widget"),
        },
      ],
      all_repositories: [
        {
          github_repository_id: 5,
          repository: "acme/widget",
          full_name: "acme/widget",
          private: false,
          ref: repositoryRefOf("widget"),
        },
      ],
      unavailable: null,
    },
    extraAt: [
      { path: [], kept: false },
      { path: ["repositories", "*"], kept: false },
      { path: ["all_repositories", "*"], kept: false },
    ],
  },
];

/** The keys a schema knows for the objects at `path`, through every wrapper. */
function keysAt(schema: Schema, path: Path): Set<string> {
  const keys = new Set<string>();
  const visit = (node: Schema, rest: Path): void => {
    const def = (node as unknown as { _zod: { def: Record<string, unknown> } })
      ._zod.def;
    const inner = (...nodes: unknown[]) => {
      for (const next of nodes) visit(next as Schema, rest);
    };
    // A wrapper's own schema sits at the same path.
    const wrapped: Record<string, () => void> = {
      optional: () => inner(def.innerType),
      nullable: () => inner(def.innerType),
      default: () => inner(def.innerType),
      prefault: () => inner(def.innerType),
      readonly: () => inner(def.innerType),
      nonoptional: () => inner(def.innerType),
      catch: () => inner(def.innerType),
      pipe: () => inner(def.in, def.out),
      union: () => inner(...(def.options as unknown[])),
      intersection: () => inner(def.left, def.right),
      lazy: () => inner((def.getter as () => unknown)()),
    };
    wrapped[def.type as string]?.();
    switch (def.type) {
      case "object": {
        const shape = def.shape as Record<string, Schema>;
        const [head, ...tail] = rest;
        if (head === undefined)
          for (const key of Object.keys(shape)) keys.add(key);
        else if (head !== "*" && shape[head] !== undefined)
          visit(shape[head], tail);
        return;
      }
      case "array":
        if (rest[0] === "*") visit(def.element as Schema, rest.slice(1));
        return;
    }
  };
  visit(schema, path);
  if (keys.size === 0) throw new Error(`no object at ${path.join(".")}`);
  return keys;
}

function update(
  value: unknown,
  path: Path,
  change: (at: unknown) => unknown,
): unknown {
  const [head, ...rest] = path;
  if (head === undefined) return change(value);
  if (head === "*") {
    return (value as unknown[]).map((item) => update(item, rest, change));
  }
  const object = value as Record<string, unknown>;
  return { ...object, [head]: update(object[head], rest, change) };
}

const withKeys =
  (pairs: readonly (readonly [string, unknown])[]) => (at: unknown) => {
    const next = { ...(at as Record<string, unknown>) };
    for (const [key, value] of pairs) {
      Object.defineProperty(next, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return next;
  };

type Change = {
  schema: string;
  extras: (readonly (readonly [string, unknown])[])[];
  opens: (string | null)[];
};

const json = fc.jsonValue({ maxDepth: 3 });

function changeOf(entry: ReadSchema): fc.Arbitrary<Change> {
  const extras = (entry.extraAt ?? []).map(({ path, value }) => {
    const known = keysAt(entry.read, path);
    const key = fc
      .oneof(
        fc.stringMatching(/^[a-z][a-z0-9_]{0,23}$/),
        fc.string({ unit: "grapheme", minLength: 1, maxLength: 8 }),
      )
      .filter((name) => !known.has(name));
    return fc.uniqueArray(fc.tuple(key, value ?? json), {
      maxLength: 3,
      selector: ([name]) => name,
    });
  });
  const opens = (entry.openAt ?? []).map(({ known, empty }) =>
    fc.option(
      fc
        .oneof(
          fc.constant(""),
          fc.stringMatching(/^[a-z][a-z0-9_]{0,31}$/),
          fc.string({ unit: "grapheme", maxLength: 12 }),
        )
        .filter((value) => (value !== "" || empty) && !known.includes(value)),
      { nil: null },
    ),
  );
  return fc
    .record({ extras: fc.tuple(...extras), opens: fc.tuple(...opens) })
    .filter(
      ({ extras: e, opens: o }) =>
        e.some((pairs) => pairs.length > 0) || o.some((v) => v !== null),
    )
    .map(({ extras: e, opens: o }) => ({
      schema: entry.name,
      extras: e,
      opens: o,
    }));
}

const entryOf = (name: string) => {
  const entry = READ_SCHEMAS.find((candidate) => candidate.name === name);
  if (entry === undefined) throw new Error(name);
  return entry;
};

test("every read schema takes a key, a value or an empty string this build does not know, and reads what it knows the same", () => {
  for (const entry of READ_SCHEMAS) {
    expect({ [entry.name]: entry.read.safeParse(entry.row).success }).toEqual({
      [entry.name]: true,
    });
    if (entry.write !== undefined)
      expect(entry.write.safeParse(entry.row).success).toBe(true);
  }
  assertProperty(
    fc.property(
      fc.oneof(...READ_SCHEMAS.map(changeOf)),
      ({ schema, extras, opens }) => {
        const entry = entryOf(schema);
        let stored = entry.row;
        let expected = entry.read.parse(entry.row);
        for (const [index, { path }] of (entry.openAt ?? []).entries()) {
          const value = opens[index];
          if (value === null) continue;
          stored = update(stored, path, () => value);
          expected = update(expected, path, () => value);
        }
        for (const [index, { path, kept }] of (entry.extraAt ?? []).entries()) {
          const pairs = extras[index] ?? [];
          stored = update(stored, path, withKeys(pairs));
          if (kept) expected = update(expected, path, withKeys(pairs));
        }
        const read = entry.read.safeParse(stored);
        expect(read.success ? read.data : read.error.issues).toEqual(expected);
        for (const { path, empty } of entry.openAt ?? []) {
          if (!empty)
            expect(
              entry.read.safeParse(update(stored, path, () => "")).success,
            ).toBe(false);
        }
        if (entry.write !== undefined)
          expect(entry.write.safeParse(stored).success).toBe(false);
      },
    ),
    {
      examples: [
        [
          {
            schema: "workspace settings",
            extras: [[["future_key", { on: true }]], [["future_nested", 1]]],
            opens: [],
          },
        ],
        [
          {
            schema: "session GitHub start snapshot",
            extras: [[["a_later_field", "allow"]], [["later_switch", true]]],
            opens: [],
          },
        ],
        [
          {
            schema: "agent GitHub settings row",
            extras: [[["later_switch", true]]],
            opens: [],
          },
        ],
        [
          {
            schema: "release pin",
            extras: [[["later_switch", true]]],
            opens: [],
          },
        ],
        [
          {
            schema: "pin as a policy reads it",
            extras: [[["merge", true]]],
            opens: [],
          },
        ],
        [
          {
            schema: "receipt read",
            extras: [],
            opens: [
              "operation_from_a_newer_replica",
              "CODEX_SANDBOX_NOT_INSTALLED",
            ],
          },
        ],
        [{ schema: "workspace MCP server", extras: [], opens: ["mtls"] }],
        [{ schema: "conversation turn page", extras: [], opens: ["robot"] }],
        [{ schema: "conversation turn page", extras: [], opens: [""] }],
        [
          {
            schema: "agent list summary",
            extras: [],
            opens: ["codex_app_server"],
          },
        ],
        [
          {
            schema: "session event",
            extras: [[["later_phase_detail", { at: 1 }]]],
            opens: [],
          },
        ],
        [
          {
            schema: "agent GitHub repository page",
            extras: [
              [["from_the_future", 1]],
              [["later", true]],
              [["later", true]],
            ],
            opens: [],
          },
        ],
      ],
    },
  );
});
