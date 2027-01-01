import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  RECEIPT_OPERATION_VALUES,
  type ReceiptRead,
} from "../packages/contracts/src/index.ts";
import {
  RECEIPT_READERS,
  readsReceipt,
} from "../packages/platform/src/sessions/receipt-readers.ts";
import {
  callerOf,
  PEOPLE,
  WORKSPACE,
} from "../packages/platform/src/testing/decision-world.ts";
import { receiptReaderRows } from "../scripts/receipt-readers.ts";

const PAGE = readFileSync(
  join(import.meta.dir, "../docs/architecture/permissions.md"),
  "utf8",
);

/** The body of the one table in the section on reading a receipt. */
const written = (
  PAGE.split("\n## 기록 하나를 번호로 읽기\n")[1]?.split("\n## ")[0] ?? ""
)
  .split("\n")
  .filter((line) => line.startsWith("|"))
  .slice(2)
  .map((line) =>
    line
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim()),
  );

test("each kind of receipt is read by whom the document says, as the policy answers", async () => {
  expect(written).toEqual(await receiptReaderRows());
});

test("the document names every kind once", () => {
  const named = written.flatMap(([kinds]) =>
    [...(kinds ?? "").matchAll(/`([a-z_]+)`/g)].map(([, kind]) => kind),
  );
  expect(named.sort()).toEqual([...RECEIPT_OPERATION_VALUES].sort());
});

const onWorkspace = (over: Partial<ReceiptRead>): ReceiptRead => ({
  id: crypto.randomUUID(),
  operation: "set_web_search",
  target_ref: {
    resource: { kind: "workspace", id: WORKSPACE },
    workspace_id: WORKSPACE,
  },
  status: "succeeded",
  result: {},
  error: null,
  created_at: new Date(0).toISOString(),
  updated_at: new Date(0).toISOString(),
  ...over,
});
/** As the primary owner, where the policy lets everything. */
const read = (receipt: ReceiptRead) =>
  readsReceipt(receipt, callerOf("primary"), {
    did: false,
    routineAgent: null,
    allows: async () => true,
  });

test("a kind, a target or a shape nobody settled a reader for is read by nobody", async () => {
  expect(await read(onWorkspace({}))).toBe(true);
  const on = (kind: string) => ({
    resource: { kind, id: crypto.randomUUID() },
    workspace_id: WORKSPACE,
  });
  const unsettled = [
    onWorkspace({ operation: "a_kind_of_a_newer_server" }),
    onWorkspace({ operation: "toString" }),
    onWorkspace({ target_ref: on("agent") }),
    onWorkspace({ target_ref: on("constructor") }),
    // A routine that is gone is no agent's.
    onWorkspace({ operation: "pause_routine", target_ref: on("routine") }),
    onWorkspace({
      operation: "set_surface_binding",
      target_ref: on("surface_binding"),
    }),
    ...[
      null,
      "text",
      [],
      { agent_id: 1 },
      { subject: null },
      { subject: "team:1" },
      { subject: "user:" },
      { subject: { kind: "person" } },
    ].map((result) =>
      onWorkspace({ operation: "create_api_connection", result }),
    ),
  ];
  for (const receipt of unsettled) {
    expect([receipt, await read(receipt)]).toEqual([receipt, false]);
  }
});

test("an API connection's receipt of an earlier release says whose it is in its subject", async () => {
  const asked: unknown[] = [];
  for (const subject of [
    { kind: "workspace" },
    { kind: "agent", agent_id: "agent-1" },
  ]) {
    await readsReceipt(
      onWorkspace({ operation: "create_api_connection", result: { subject } }),
      callerOf("primary"),
      {
        did: false,
        routineAgent: null,
        allows: async (action, on) => asked.push([action, on.id]) > 0,
      },
    );
  }
  expect(asked).toEqual([
    ["api_connection.manage", WORKSPACE],
    ["agent.manage", "agent-1"],
  ]);
});

test("a call on GitHub is read by whom sees the session it went to, else the agent it called, else the workspace's owners", async () => {
  const id = crypto.randomUUID();
  const asked: unknown[] = [];
  for (const target of [
    { session_id: id, turn_id: null, request_id: null },
    { resource: { kind: "agent", id }, workspace_id: WORKSPACE },
    { resource: { kind: "workspace", id }, workspace_id: WORKSPACE },
    { resource: { kind: "team", id }, workspace_id: WORKSPACE },
  ]) {
    await readsReceipt(
      onWorkspace({ operation: "github_mention", target_ref: target }),
      callerOf("primary"),
      {
        // Having called is no reason to read it.
        did: true,
        routineAgent: null,
        allows: async (action) => asked.push(action) < 0,
      },
    );
  }
  expect(asked).toEqual([
    "session.read",
    "agent.settings_read",
    "workspace.manage",
  ]);
});

test("a person's own connection is theirs alone, in whatever case its id was kept", async () => {
  const connected = (id: string) =>
    onWorkspace({
      operation: "set_mcp_default_folder",
      result: { subject: `user:${id}` },
    });
  expect(await read(connected(PEOPLE.primary.toUpperCase()))).toBe(true);
  expect(await read(connected(PEOPLE.outside))).toBe(false);
});

test("the tools a person turned on in their own connection are theirs alone, and the workspace's tool rules its owners'", async () => {
  const readBy = async (who: "primary" | "outside", result: unknown) =>
    readsReceipt(
      onWorkspace({ operation: "set_workspace_mcp_tools", result }),
      callerOf(who),
      { did: false, routineAgent: null, allows: async () => who === "primary" },
    );
  const own = { subject: `user:${PEOPLE.outside}`, turned_on: 1 };
  const rules = { before: {}, after: {} };
  expect(await readBy("outside", own)).toBe(true);
  expect(await readBy("primary", own)).toBe(false);
  expect(await readBy("outside", rules)).toBe(false);
  expect(await readBy("primary", rules)).toBe(true);
  // One that does not say which of the two it is.
  for (const result of [
    null,
    {},
    { turned_on: 1 },
    { ...own, subject: null },
    { ...rules, subject: null },
    { ...rules, subject: "team:1" },
  ]) {
    for (const who of ["primary", "outside"] as const) {
      expect([who, result, await readBy(who, result)]).toEqual([
        who,
        result,
        false,
      ]);
    }
  }
});

test("how a token ended is read by whose connection it was, and by the owners for an agent's or the workspace's", async () => {
  const readers = async (result: unknown) => {
    const told: string[] = [];
    for (const who of ["primary", "outside"] as const) {
      const reads = await readsReceipt(
        onWorkspace({ operation: "revoke_mcp_token", result }),
        callerOf(who),
        {
          did: false,
          routineAgent: null,
          allows: async (action, on) =>
            who === "primary" &&
            action === "workspace.manage" &&
            on.id === WORKSPACE,
        },
      );
      if (reads) told.push(who);
    }
    return told;
  };
  const of = (subject?: unknown) => ({ server_id: "tracker", subject });
  expect(await readers(of(`user:${PEOPLE.outside}`))).toEqual(["outside"]);
  expect(await readers(of("workspace"))).toEqual(["primary"]);
  expect(await readers(of(`agent:${crypto.randomUUID()}`))).toEqual([
    "primary",
  ]);
  for (const unknown of [null, of(), of(null), of("team:1"), of("user:")]) {
    expect([unknown, await readers(unknown)]).toEqual([unknown, []]);
  }
});

test("a linked account is read by whose it is alone, whoever linked it, and by nobody when it does not say whose", async () => {
  const of = (target: unknown) =>
    (["link_account", "unlink_account"] as const).map((operation) =>
      onWorkspace({
        operation,
        target_ref: target as ReceiptRead["target_ref"],
      }),
    );
  const readBy = (
    who: "primary" | "outside",
    receipt: ReceiptRead,
    did: boolean,
  ) =>
    readsReceipt(receipt, callerOf(who), {
      did,
      routineAgent: null,
      allows: async () => true,
    });
  for (const receipt of of({
    user_id: PEOPLE.outside,
    workspace_id: WORKSPACE,
  })) {
    expect(await readBy("outside", receipt, false)).toBe(true);
    expect(await readBy("primary", receipt, true)).toBe(false);
  }
  for (const receipt of [
    ...of({ user_id: null, workspace_id: WORKSPACE }),
    ...of(onWorkspace({}).target_ref),
  ]) {
    expect(await readBy("outside", receipt, true)).toBe(false);
    expect(await readBy("primary", receipt, true)).toBe(false);
  }
});

test("doing it lets a key read only a start of its own that failed", async () => {
  const whole: string[] = [];
  for (const operation of RECEIPT_OPERATION_VALUES) {
    for (const kind of Object.keys(RECEIPT_READERS[operation])) {
      const receipt = onWorkspace({
        operation,
        target_ref: {
          resource: { kind, id: crypto.randomUUID() },
          workspace_id: WORKSPACE,
        },
      });
      const reads = await readsReceipt(receipt, callerOf("personal_key"), {
        did: true,
        routineAgent: null,
        allows: async () => false,
      });
      if (reads) whole.push(`${operation} on ${kind}`);
    }
  }
  expect(whole.sort()).toEqual([
    "append_message on agent",
    "append_message on workspace",
    "create_session on agent",
    "create_session on workspace",
  ]);
});
