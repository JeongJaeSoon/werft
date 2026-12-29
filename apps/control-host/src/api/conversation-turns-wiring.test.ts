import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  type ConversationRuntimeTurn,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import { testBox } from "@werft-ai/db/testing/web-address-key";
import { StructuredLogger } from "@werft-ai/observability";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import ts from "typescript";
import { turnHandOut, workerStores } from "./gateway-wiring.ts";

const path = new URL("./server.ts", import.meta.url);
const source = ts.createSourceFile(
  "server.ts",
  readFileSync(path, "utf8"),
  ts.ScriptTarget.Latest,
  true,
);

/** What server.ts gives as `option` at each call of `callee`; null for none. */
function given(callee: string, option: string): Array<string | null> {
  const found: Array<string | null> = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === callee
    ) {
      const [options] = node.arguments;
      const property =
        options !== undefined && ts.isObjectLiteralExpression(options)
          ? options.properties.find(
              (property): property is ts.PropertyAssignment =>
                ts.isPropertyAssignment(property) &&
                ts.isIdentifier(property.name) &&
                property.name.text === option,
            )
          : undefined;
      found.push(property?.initializer.getText(source) ?? null);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** What server.ts spreads into the options at the calls of `callee`. */
function spreadInto(callee: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === callee
    ) {
      const [options] = node.arguments;
      if (options !== undefined && ts.isObjectLiteralExpression(options)) {
        for (const property of options.properties) {
          if (ts.isSpreadAssignment(property)) {
            found.push(property.expression.getText(source));
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** What each variable of the name in server.ts is made of. */
function madeOf(name: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer !== undefined
    ) {
      found.push(node.initializer.getText(source));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// The other half of the Slack role's, in ../slack/main.test.ts.
test("every Slack read of the api goes through what hears a private channel", () => {
  const heard =
    "hearingPrivateChannels({ ...outbound.slack, db, secretKey, logger })";
  expect(madeOf("slackReads")).toEqual([
    expect.stringContaining(`...${heard},`),
  ]);
  // The other one calls with a config token, which reads no channel.
  expect(spreadInto("wireSlackConfig")).toEqual(["outbound.slack"]);
  expect(source.text.match(/\boutbound\.slack\b/g)).toHaveLength(2);
  expect(source.text).not.toMatch(/slackApiUrlFrom|\.\.\.outbound\b(?!\.)/);
});

// createConversationRuntimeTurns treats earlierReads as optional, so a
// server.ts without it still starts: a re-run turn then never hears which read
// tools an earlier attempt already used.
test("the conversation turns are given the read-tool store's earlier reads", () => {
  expect(given("createConversationRuntimeTurns", "earlierReads")).toEqual([
    "conversationReadToolStore.earlierReads",
  ]);
  expect(madeOf("conversationReadToolStore")).toEqual([
    "createPostgresConversationReadToolStore(\n  db,\n  secretKey,\n)",
  ]);
});

// Optional in both: without it the engine's words on hiding are in English.
test("a turn and a session are given how their person asks for a hide", async () => {
  expect(spreadInto("createConversationRuntimeTurns")).toContain(
    "turnHandOut(db, conversationCallStore, foldTalk)",
  );
  expect(spreadInto("createWorkerGateway")).toContain(
    "workerStores(db, logger, tools, secretKey)",
  );

  const hide = { locale: "ja", page: true, mention: true } as const;
  const read: string[] = [];
  const db = {
    execute: async (query: SQL) => {
      read.push(new PgDialect().sqlToQuery(query).sql);
      return [hide];
    },
  } as unknown as Database;
  const turn = turnHandOut(
    db,
    { boundTurnPermitAtomic: async () => {} },
    () => {},
  );
  const worker = workerStores(
    db,
    new StructuredLogger({ sinks: [] }),
    () => {
      throw new Error("a claim asks nothing of connected tools");
    },
    testBox,
  );
  const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
  expect(await turn.hideAsk?.(turnId)).toEqual(hide);
  expect(await worker.hideAsk?.(crypto.randomUUID())).toEqual(hide);
  expect(read).toEqual([
    expect.stringContaining("FROM conversation_turns t"),
    expect.stringContaining("FROM session_links l"),
  ]);
});

test("a turn's calls are bound to end when its lease does, and its talk is summed up", async () => {
  const bound: unknown[] = [];
  const folded: string[] = [];
  const { leased } = turnHandOut(
    {} as Database,
    {
      boundTurnPermitAtomic: async (input) => {
        bound.push(input);
      },
    },
    (topicId) => folded.push(topicId),
  );
  const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
  const topicId = crypto.randomUUID();
  await leased?.({
    turn_id: turnId,
    scope: { topic_id: topicId },
    lease_expires_at: "2026-09-22T00:00:30.000Z",
  } as unknown as ConversationRuntimeTurn);
  expect(bound).toEqual([
    { turnId, until: new Date("2026-09-22T00:00:30.000Z") },
  ]);
  expect(folded).toEqual([topicId]);
});
