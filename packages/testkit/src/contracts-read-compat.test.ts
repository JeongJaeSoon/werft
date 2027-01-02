import { expect, test } from "bun:test";
import * as contracts from "@werft-ai/contracts";
import {
  API_ERROR_CODE_VALUES,
  agentGitHubInputSchema,
  agentGitHubSettingsInputSchema,
  agentSummarySchema,
  apiErrorResponseReadSchema,
  CONVERSATION_TURN_REQUESTER_KIND_VALUES,
  getReceiptResponseSchema,
  githubPolicyStartSchema,
  listAgentGitHubRepositoriesResponseSchema,
  listConversationTurnsResponseSchema,
  mcpStartSchema,
  policyPinsSchema,
  RECEIPT_OPERATION_VALUES,
  REQUESTER_KIND_VALUES,
  RUNTIME_KIND_VALUES,
  receiptListItemSchema,
  receiptSchema,
  repositoryRefOf,
  sessionEventPayloadSchema,
  sessionEventSchema,
  slackBlockActionsPayloadSchema,
  slackEphemeralBlockActionsPayloadSchema,
  slackEventCallbackSchema,
  slackEventEnvelopeSchema,
  slackHomeActionsPayloadSchema,
  slackInteractionPayloadSchema,
  slackMessageActionPayloadSchema,
  slackUrlVerificationSchema,
  slackViewSubmissionPayloadSchema,
  storedAgentGitHubSchema,
  storedAgentGitHubSettingsSchema,
  storedWorkspaceSettingsSchema,
  turnSummarySchema,
  workspaceMcpServerSchema,
  workspaceMcpStartSchema,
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
  end_reason: null,
  end_detail: null,
  requester,
  decision: "no_reply",
  models: [],
  input_tokens: 0,
  output_tokens: 0,
  cost_usd: "0",
  unpriced_calls: 0,
  slack_thread: null,
  thread_task_session_id: null,
  place: "channel",
  decision_reason: null,
  read_tools: null,
  withheld: false,
});

const READ_SCHEMAS: readonly ReadSchema[] = [
  {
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
    name: "agent GitHub settings row",
    read: storedAgentGitHubSettingsSchema,
    row: SETTINGS,
    extraAt: [{ path: ["features"], kept: false }],
    write: agentGitHubSettingsInputSchema,
  },
  {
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
    // The release id hashes the pin as stored.
    name: "release pin",
    read: policyPinsSchema,
    row: { github: PIN },
    extraAt: [
      { path: ["github", "features"], kept: true, value: fc.boolean() },
    ],
  },
  {
    // Every switch grants, so one this build does not know is left out.
    name: "pin as a policy reads it",
    read: storedAgentGitHubSchema,
    row: PIN,
    extraAt: [{ path: ["features"], kept: false, value: fc.boolean() }],
    write: agentGitHubInputSchema,
  },
  {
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
    name: "receipt in a list",
    read: receiptListItemSchema,
    row: {
      id: "019a0000-0000-7000-8000-000000000101",
      operation: "dispatch_workflow",
      target_ref: { session_id: SESSION, turn_id: "1", request_id: null },
      status: "failed",
      result: null,
      error: { code: "INTERNAL_ERROR", message: "It stopped" },
      created_at: AT,
      updated_at: AT,
    },
    openAt: [
      { path: ["error", "code"], known: API_ERROR_CODE_VALUES, empty: false },
    ],
    write: receiptSchema,
  },
  {
    name: "error answer a worker reads",
    read: apiErrorResponseReadSchema,
    row: {
      error: {
        code: "FORBIDDEN",
        message: "Not yours",
        retryable: false,
        request_id: "req-1",
        details: null,
      },
    },
    extraAt: [
      { path: [], kept: false },
      { path: ["error"], kept: false },
    ],
    openAt: [
      { path: ["error", "code"], known: API_ERROR_CODE_VALUES, empty: false },
    ],
  },
  {
    name: "workspace MCP server",
    read: workspaceMcpServerSchema,
    row: {
      id: "019a0000-0000-7000-8000-00000000c0a1",
      name: "tracker",
      url: "https://mcp.example.com/v1/mcp",
      auth_kind: "bearer",
      accepted_auth_kinds: ["bearer"],
      connection_layers: ["workspace"],
      redirect_uri: null,
      oauth: null,
      bearer: { last4: "abcd" },
      connection: {
        state: "active",
        reauth_reason: null,
        connected_by: { user_id: USER, display_name: "Owner" },
        connected_at: AT,
        granted_scope: null,
        access_expires_at: null,
      },
      tool_default: "read_only",
      tools: [
        {
          name: "search",
          description: null,
          read_only: true,
          choice: null,
          allowed: true,
        },
      ],
      tools_skipped: 0,
      tools_read_at: AT,
      default_install: true,
      created_by: null,
      created_at: AT,
    },
    openAt: [
      { path: ["auth_kind"], known: ["oauth", "bearer", "none"], empty: false },
    ],
  },
  {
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
      },
      connection_id: null,
      settings_label: null,
      settings_model: null,
      managers: ["Kim"],
      needs_input_count: 1,
      running_count: 2,
      parked_wait_count: 0,
      slack_action: "home_unset",
      pending_channel_count: 0,
      engine: "other_runtime",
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
    // An event's payload is open, and a reader keeps what it does not know.
    name: "session event",
    read: sessionEventSchema,
    row: { id: "41", event: "status", data: { phase: "running" } },
    extraAt: [{ path: ["data"], kept: true }],
  },
  {
    // What a later worker adds to it is dropped, and the event still read.
    name: "session event of an answer between turns",
    read: sessionEventSchema,
    row: {
      id: "42",
      event: "result",
      data: {
        type: "result",
        background: { running: true, failed: false, ended_meanwhile: false },
      },
    },
    extraAt: [
      { path: ["data"], kept: true },
      { path: ["data", "background"], kept: false },
    ],
  },
  {
    // A later release may store a requester kind or credential this one does
    // not know: a client takes it as unknown.
    name: "turn requester",
    read: turnSummarySchema,
    row: {
      turn_id: "1",
      session_id: SESSION,
      status: "completed",
      message: "Ship it",
      terminal_reason: null,
      checkpoint_revision: null,
      created_at: AT,
      started_at: AT,
      ended_at: AT,
      requester: {
        kind: "user",
        id: USER,
        auth_method: "web_session",
        carried: false,
      },
    },
    extraAt: [
      { path: [], kept: false },
      { path: ["requester"], kept: false },
    ],
    openAt: [
      {
        path: ["requester", "kind"],
        known: REQUESTER_KIND_VALUES,
        empty: false,
      },
      {
        path: ["requester", "auth_method"],
        // As the field's description lists them; no constant holds them.
        known: [
          "web_session",
          "personal_key",
          "agent_key",
          "service_key",
          "slack_link",
          "slack_bot",
          "unauthenticated",
          "push_decision",
        ],
        empty: false,
      },
    ],
  },
  {
    // sessions.mcp_start: a later field must not close an older image's MCP.
    name: "MCP start snapshot",
    read: mcpStartSchema,
    row: {
      server: "tracker",
      allowed_tools: ["search"],
      credential_refs: ["github"],
      revision: 1,
    },
    extraAt: [{ path: [], kept: false }],
  },
  {
    name: "workspace MCP start snapshot",
    read: workspaceMcpStartSchema,
    row: {
      servers: [
        {
          id: "019a0000-0000-7000-8000-00000000c0a1",
          name: "tracker",
          url: "https://mcp.example.com/v1/mcp",
          tools: ["mcp__tracker__search"],
        },
      ],
    },
    extraAt: [
      { path: [], kept: false },
      { path: ["servers", "*"], kept: false },
    ],
  },
  {
    name: "session system event",
    read: sessionEventSchema,
    row: { id: "42", event: "system", data: { type: "system" } },
    extraAt: [{ path: ["data"], kept: true }],
  },
  {
    name: "session result event",
    read: sessionEventSchema,
    row: { id: "43", event: "result", data: { type: "result" } },
    extraAt: [{ path: ["data"], kept: true }],
  },
  {
    name: "session error event",
    read: sessionEventSchema,
    row: { id: "44", event: "error", data: { message: "It stopped" } },
    extraAt: [{ path: ["data"], kept: true }],
  },
  {
    // What a worker of another release sends, before the control plane stores
    // it (workerEventSchema and the append request hold the same payloads).
    name: "worker system event",
    read: sessionEventPayloadSchema,
    row: { event: "system", data: { type: "system" } },
    extraAt: [{ path: ["data"], kept: true }],
  },
  {
    name: "worker result event",
    read: sessionEventPayloadSchema,
    row: { event: "result", data: { type: "result" } },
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

/** The parts of a zod schema's definition the walk below reads. */
type Zod = Schema & {
  _zod: {
    def: {
      type: string;
      catchall?: Zod;
      shape?: Record<string, Zod>;
      element?: Zod;
      innerType?: Zod;
      options?: Zod[];
      items?: Zod[];
      in?: Zod;
      getter?: () => Zod;
    };
  };
};

const isZod = (value: unknown): value is Zod =>
  typeof value === "object" && value !== null && "_zod" in value;

/** Every schema a schema is made of, itself included. */
function reachable(schema: Zod, seen = new Set<Zod>()): Set<Zod> {
  if (seen.has(schema)) return seen;
  seen.add(schema);
  const { def } = schema._zod;
  for (const part of [
    ...Object.values(def),
    ...Object.values(def.shape ?? {}),
    ...(def.options ?? []),
    ...(def.items ?? []),
    ...(def.type === "lazy" && def.getter ? [def.getter()] : []),
  ]) {
    if (isZod(part)) reachable(part, seen);
  }
  return seen;
}

/** The objects at a path of a row, as the schema reads that row. */
function objectsAt(schema: Zod, value: unknown, path: Path): Zod[] {
  const { def } = schema._zod;
  if (def.innerType !== undefined) return objectsAt(def.innerType, value, path);
  if (def.type === "pipe" && def.in !== undefined) {
    return objectsAt(def.in, value, path);
  }
  if (def.type === "union") {
    return (def.options ?? [])
      .filter((option) => option.safeParse(value).success)
      .flatMap((option) => objectsAt(option, value, path));
  }
  const [step, ...rest] = path;
  if (step === undefined) return def.type === "object" ? [schema] : [];
  if (def.type === "array" && def.element !== undefined && step === "*") {
    return (value as unknown[]).flatMap((item) =>
      objectsAt(def.element as Zod, item, rest),
    );
  }
  const field = def.type === "object" ? def.shape?.[step] : undefined;
  return field === undefined
    ? []
    : objectsAt(field, (value as Record<string, unknown>)[step], rest);
}

// Slack's own payloads: read as Slack sends them, written by no build of ours.
const SLACK_PAYLOADS: readonly unknown[] = [
  slackBlockActionsPayloadSchema,
  slackEphemeralBlockActionsPayloadSchema,
  slackHomeActionsPayloadSchema,
  slackViewSubmissionPayloadSchema,
  slackMessageActionPayloadSchema,
  slackInteractionPayloadSchema,
  slackUrlVerificationSchema,
  slackEventCallbackSchema,
  slackEventEnvelopeSchema,
];

// An object that keeps a key it does not name (loose, or with a catchall) is a
// read another build's write may reach. One that drops such a key looks like
// any other object, so those are named in the list by hand.
test("every object in the contracts that keeps a key it does not name is one the list above adds keys to", () => {
  const covered = new Set(
    READ_SCHEMAS.flatMap((entry) =>
      (entry.extraAt ?? [])
        .filter(({ kept }) => kept)
        .flatMap(({ path }) => objectsAt(entry.read as Zod, entry.row, path)),
    ),
  );
  const slack = new Set(
    SLACK_PAYLOADS.flatMap((payload) => [...reachable(payload as Zod)]),
  );
  const outside = Object.entries(contracts)
    .filter(([, value]) => isZod(value))
    .filter(([, value]) =>
      [...reachable(value as Zod)].some(
        (part) =>
          part._zod.def.type === "object" &&
          part._zod.def.catchall !== undefined &&
          part._zod.def.catchall._zod.def.type !== "never" &&
          !covered.has(part) &&
          !slack.has(part),
      ),
    )
    .map(([name]) => name);
  expect(outside).toEqual([]);
});
