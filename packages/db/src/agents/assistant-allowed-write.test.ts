import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  GOOGLE_DRIVE_MCP,
  type McpConfirmRequest,
  WORKSPACE_FILE,
} from "@werft-ai/contracts";
import type { WorkerGateway } from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { REDACTED } from "@werft-ai/system";
import { mcpCallSha256, sha256Hex } from "@werft-ai/system/mcp-confirm";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { pendingRequests } from "../schema.ts";
import { surfacePromptOf } from "../surface/surface-prompt.ts";
import { answerAs } from "../testing/asking-session.ts";
import {
  callGateway,
  callsOut,
  callTool,
  type NotesWorker,
  workingOnNotes,
} from "../testing/assistant-calls.ts";

// What the assistant writes with a connected tool goes out on its person's
// allow for that very call, and on nothing else.

const KEEP = "mcp__notes__keep";
const REFUSED = "write_not_allowed";

let client: PGlite;
let db: Database;
let gateway: WorkerGateway;
let assistant: NotesWorker;
let agent: NotesWorker;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  gateway = callGateway(db);
  assistant = await workingOnNotes(db, gateway, "assistant");
  agent = await workingOnNotes(db, gateway, "agent");
}, 60_000);
afterAll(() => client.close());

const hashOf = (input: unknown) => approvalInputHash(KEEP, input);

/** The proxy's question about a call that puts `input` into `keep`. */
const write = (
  input: unknown,
  over: Parameters<typeof callTool>[2] = {},
  from = assistant,
) =>
  callTool(gateway, from, {
    tool: "keep",
    inputHash: hashOf(input),
    exchangeId: randomUUID(),
    ...over,
  });

/** The worker asks about a call of `keep`, its card showing `shown`. */
async function asked(
  input: Record<string, unknown>,
  shown: Record<string, unknown> = input,
  from = assistant,
) {
  const requestId = `req_${randomUUID()}`;
  await gateway.registerPending(from.worker.principal, {
    ...from.worker.scope,
    turn_id: from.turnId,
    request_id: requestId,
    input_hash: hashOf(input),
    request: {
      kind: "permission",
      tool: KEEP,
      input: shown,
      remember_offer: [{ tool_name: KEEP }],
    },
    announce: { tool_use_id: `toolu_${randomUUID()}`, tool: KEEP },
  });
  return requestId;
}

const answer = (
  requestId: string,
  decision: "allow" | "deny" = "allow",
  remember?: "session",
) =>
  answerAs(db, assistant.caller, assistant.sessionId, {
    request_id: requestId,
    kind: "permission",
    decision,
    ...(remember === undefined ? {} : { remember }),
  });

async function allowed(
  input: Record<string, unknown>,
  shown?: Record<string, unknown>,
) {
  const requestId = await asked(input, shown);
  expect(await answer(requestId)).toBe("ok");
  return requestId;
}

test("[보안] the claim names the tools the assistant's person is asked about", () => {
  const asks = (from: NotesWorker) =>
    from.servers.find(({ name }) => name === "notes")?.asks;
  expect(asks(assistant)).toEqual([KEEP]);
  expect(asks(agent)).toBeUndefined();
});

test("[보안] a write nobody allowed does not go out, whatever the tool that reads may", async () => {
  const before = await callsOut(db, assistant);
  expect(await write({ text: "one" })).toBe(REFUSED);
  expect(await write({ text: "one" }, { inputHash: undefined })).toBe(REFUSED);
  expect(await callsOut(db, assistant)).toBe(before);
  expect(await write({ text: "one" }, { tool: "look" })).toStartWith("granted");
  expect(await write({ text: "one" }, {}, agent)).toBe("granted");
});

test("[보안] nor by a proxy that says nothing of what goes into the tool", async () => {
  await allowed({ text: "old" });
  const silent = { toolInput: false, inputHash: undefined };
  for (const tool of ["keep", "look"]) {
    expect(await write({ text: "old" }, { tool, ...silent })).toContain(
      "upgrade the proxy",
    );
  }
  expect(await write({ text: "old" })).toStartWith("granted");
});

test("the addresses in a connected server's answer are told of, and in Werft's own not", async () => {
  expect(await callTool(gateway, assistant)).toBe("granted, noted");
  expect(
    await callTool(gateway, assistant, { server: "werft", tool: "get_status" }),
  ).toBe("granted");
});

test("[보안] the card shows all of it and offers no allow for longer", async () => {
  const requestId = await asked({ text: "one" });
  const [row] = await db
    .select()
    .from(pendingRequests)
    .where(eq(pendingRequests.requestId, requestId));
  if (row === undefined) throw new Error("no request");
  const card = await surfacePromptOf(db, row);
  expect(card).toMatchObject({ readWhole: true, input: { text: "one" } });
  expect(card).not.toHaveProperty("rememberOffer");
  expect(await answer(requestId, "allow", "session")).not.toBe("ok");
  expect(await write({ text: "one" })).toBe(REFUSED);

  const other = await asked({ text: "one" }, undefined, agent);
  const [plain] = await db
    .select()
    .from(pendingRequests)
    .where(eq(pendingRequests.requestId, other));
  expect(plain?.payload).toHaveProperty("remember_offer");
  expect(plain?.payload).not.toHaveProperty("read_whole");
});

test("[보안] an allow lets out the call it was for, once", async () => {
  await allowed({ text: "two", to: "team" });
  expect(await write({ text: "twO", to: "team" })).toBe(REFUSED);
  expect(await write({ text: "two" })).toBe(REFUSED);
  // The same input, its keys in another order.
  expect(await write({ to: "team", text: "two" })).toStartWith("granted");
  expect(await write({ text: "two", to: "team" })).toBe(REFUSED);
});

test("[보안] an exchange that asks again is still that one call", async () => {
  await allowed({ text: "three" });
  const exchangeId = randomUUID();
  expect(await write({ text: "three" }, { exchangeId })).toStartWith("granted");
  expect(await write({ text: "three" }, { exchangeId })).toStartWith("granted");
  expect(await write({ text: "threE" }, { exchangeId })).toBe(REFUSED);
  expect(await write({ text: "three" })).toBe(REFUSED);
});

test("[보안] a card that hid some of it allows nothing", async () => {
  await allowed({ text: "five" }, { text: REDACTED });
  expect(await write({ text: "five" })).toBe(REFUSED);
});

test("[보안] nor does another person's, or one kept for the session", async () => {
  const requestId = await allowed({ text: "six" });
  const given = await db
    .select({ subject: pendingRequests.allowSubject })
    .from(pendingRequests)
    .where(eq(pendingRequests.requestId, requestId));
  const own = JSON.stringify(given[0]?.subject);
  const by = (subject: string) =>
    db
      .update(pendingRequests)
      .set({ allowSubject: sql`${subject}::jsonb` })
      .where(eq(pendingRequests.requestId, requestId));
  const userId = assistant.caller.actor?.userId;
  expect(own).toContain(String(userId));
  await by(own.replaceAll(String(userId), randomUUID()));
  expect(await write({ text: "six" })).toBe(REFUSED);

  await db
    .update(pendingRequests)
    .set({
      sessionAllowSubject: sql`${own}::jsonb`,
      answer: sql`'{"kind":"permission","decision":"allow","remember":"session"}'::jsonb`,
      payload: sql`${pendingRequests.payload} || ${JSON.stringify({
        remember_offer: [{ tool_name: KEEP }],
      })}::jsonb`,
    })
    .where(eq(pendingRequests.requestId, requestId));
  expect(await write({ text: "seven" })).toBe(REFUSED);
});

describe("[보안] a write its server asks a person about", () => {
  const CONFIRM: McpConfirmRequest = {
    server: "notes",
    message: "Keep this note?",
    options: [
      { value: "ALLOW_ONCE", label: "Allow once" },
      { value: "DENY_ONCE", label: "Deny" },
    ],
    key: "confirm",
    field: "approval_choice",
    state_sha256: null,
    contents: [],
  };
  let google: NotesWorker;
  beforeAll(async () => {
    google = await workingOnNotes(
      db,
      gateway,
      "assistant",
      GOOGLE_DRIVE_MCP.url,
    );
  }, 60_000);

  const serverAsks = async (
    input: Record<string, unknown>,
    over: Partial<McpConfirmRequest> = {},
  ) => {
    const requestId = `req_${randomUUID()}`;
    await gateway.registerPending(google.worker.principal, {
      ...google.worker.scope,
      turn_id: google.turnId,
      request_id: requestId,
      input_hash: hashOf(input),
      request: {
        kind: "permission",
        tool: KEEP,
        input,
        confirm: { ...CONFIRM, ...over },
      },
    });
    return requestId;
  };
  /** The call again, with what the person chose. */
  const answered = (input: Record<string, unknown>) =>
    write(
      input,
      {
        confirm: {
          key: CONFIRM.key,
          field: CONFIRM.field,
          choice: "ALLOW_ONCE",
          state_sha256: null,
          call_sha256: mcpCallSha256("keep", input),
        },
      },
      google,
    );

  test("goes out on their answer to it, once, and as they read it", async () => {
    const input = { text: "one" };
    expect(await answered(input)).toBe("mcp_answer_not_given");
    const requestId = await serverAsks(input);
    const [row] = await db
      .select()
      .from(pendingRequests)
      .where(eq(pendingRequests.requestId, requestId));
    expect(row?.payload).toMatchObject({ read_whole: true, input });
    expect(
      await answerAs(db, google.caller, google.sessionId, {
        request_id: requestId,
        kind: "permission",
        decision: "allow",
        choice: "ALLOW_ONCE",
      }),
    ).toBe("ok");
    expect(await answered({ text: "two" })).toBe("mcp_answer_not_given");
    expect(await answered(input)).toStartWith("granted");
    expect(await answered(input)).toBe("mcp_answer_not_given");
    expect(await write(input, {}, google)).toBe(REFUSED);
  });

  test("is not asked about while a file in it is only named", async () => {
    const content = { at: "/file", sha256: sha256Hex("one") };
    const asking = serverAsks(
      { file: `${WORKSPACE_FILE}notes.txt` },
      { contents: [content] },
    );
    await expect(asking).rejects.toMatchObject({ code: "NO_APPROVER" });
  });
});

// The last of the file: a denial stops the turn the others work in.
test("[보안] a denial allows nothing, and stops the turn", async () => {
  const before = await callsOut(db, assistant);
  expect(await answer(await asked({ text: "four" }), "deny")).toBe("ok");
  expect(await write({ text: "four" })).toBe("turn_stopped");
  expect(await callsOut(db, assistant)).toBe(before);
});
