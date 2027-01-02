import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/**
 * Every query over what a conversation turn left (its answer, why it decided
 * so, the tasks and routines it drafted, the note of the follow-up it set),
 * named with whom the words go to. A new one fails here until it is named: one
 * that hands them to another turn reads through input-texts.ts, and one that
 * starts work asks the turn's channel reads how they stand
 * (ChannelReadGate.standing).
 */

const ROOT = join(import.meta.dir, "..");
const SCANNED = ["packages", "apps", "scripts"];
const SKIPPED = new Set([
  "node_modules",
  "dist",
  "migrations",
  "testing",
  "test-support",
  "testkit",
]);

type GoesTo =
  /** Written, or compared, and read by nobody. */
  | "nobody"
  /** The turn's own place, by its post: judged again as it is sent. */
  | "its own post"
  /** The people who may view the conversation. */
  | "the console"
  /** Another turn: through input-texts.ts. */
  | "another turn"
  /** A session: after the turn's channel reads are asked how they stand. */
  | "work";

const READERS: Record<string, GoesTo> = {
  "packages/db/src/conversations/context-fragments.ts#read": "another turn",
  "packages/db/src/conversations/conversation-read-tools.ts#endedTurns":
    "another turn",
  "packages/db/src/conversations/conversation-read-tools.ts#recordDecision":
    "nobody",
  "packages/db/src/conversations/conversation-turn-list.ts#texts":
    "the console",
  "packages/db/src/conversations/conversation-turn-list.ts#turnRows":
    "the console",
  "packages/db/src/conversations/conversation-turns.ts#handSpawnTo": "nobody",
  "packages/db/src/conversations/direct-message-reads.ts#placedMessages":
    "the console",
  // With the posts it was made from, which the reading turn then holds too.
  "packages/db/src/conversations/find-work.ts#proposalsOf": "another turn",
  // Compared with one another, to see the same answer come three times.
  "packages/db/src/conversations/follow-up-chain.ts#followUpChain": "nobody",
  // The line in the follow-up's own thread that says it was not done.
  "packages/db/src/conversations/follow-up-missed.ts#followUpMissed":
    "its own post",
  // Whether the note is still there.
  "packages/db/src/conversations/follow-up-restart.ts#followUpBlock": "nobody",
  // The note moves to the follow-up set again in its place.
  "packages/db/src/conversations/follow-up-restart.ts#rearmFollowUp":
    "another turn",
  "packages/db/src/conversations/follow-up-wake.ts#due": "another turn",
  "packages/db/src/conversations/follow-up-wake.ts#forgetFollowUpNotes":
    "nobody",
  "packages/db/src/conversations/follow-up-wake.ts#forgetKeptNotes": "nobody",
  "packages/db/src/conversations/follow-up-wake.ts#wokenAtomic": "nobody",
  // The note of the follow-up a set replaces.
  "packages/db/src/conversations/follow-ups.ts#armAtomic": "another turn",
  "packages/db/src/conversations/follow-ups.ts#cancelOpen": "nobody",
  "packages/db/src/conversations/follow-ups.ts#listedRows": "the console",
  "packages/db/src/conversations/input-texts.ts#ANSWER_POSTED": "nobody",
  // Both halves: whole for the console, or as another turn may have it.
  "packages/db/src/conversations/input-texts.ts#answersWhere": "another turn",
  "packages/db/src/conversations/look-around-proposals.ts#lookAroundStartable":
    "work",
  "packages/db/src/conversations/look-around-proposals.ts#propose": "nobody",
  "packages/db/src/conversations/open-proposals-here.ts#itemProposedIn":
    "nobody",
  // Whether the note is still there.
  "packages/db/src/conversations/stopped-follow-ups.ts#endFollowUpsOfClosed":
    "nobody",
  // A turn of the thread's session, by the rule for a later turn of the thread.
  "packages/db/src/conversations/stopped-follow-ups.ts#followUpsToldWith":
    "another turn",
  "packages/db/src/conversations/talk-messages.ts#talkMessages": "another turn",
  "packages/db/src/conversations/task-proposals.ts#expireDue": "nobody",
  "packages/db/src/conversations/task-proposals.ts#openAtomic": "nobody",
  "packages/db/src/conversations/task-proposals.ts#openIntroductionProposals":
    "nobody",
  "packages/db/src/conversations/task-proposals.ts#openPage": "the console",
  "packages/db/src/conversations/task-proposals.ts#startAtomic": "work",
  "packages/db/src/conversations/task-proposals.ts#startable": "work",
  "packages/db/src/conversations/task-proposals.ts#withdrawOfSource": "nobody",
  "packages/db/src/conversations/topic-contents.ts#emptyTurns": "nobody",
  // Reads the follow-up's whole row for who asked for it, and not its note.
  "packages/db/src/conversations/turn-asker.ts#turnClosedToAsker": "nobody",
  "packages/db/src/conversations/turn-channel-reads.ts#withhold": "nobody",
  // What a task's own first message says, to those who may view its session,
  // and what its start may tell its thread.
  "packages/db/src/conversations/turn-words.ts#offeredByTurn": "work",
  "packages/db/src/conversations/turn-words.ts#startedProposals": "the console",
  // Whether a turn was emptied, and none of its words.
  "packages/db/src/handoffs/handoff-words.ts#emptyAsksLeft": "nobody",
  // Reads the turn's whole row for who asked it, and none of its words.
  "packages/db/src/memory/memory-store.ts#conversationFolders": "nobody",
  // A routine's card shows the whole draft it starts from.
  // Which places the card said it could not read, and none of its words.
  "packages/db/src/routines/look-around-reads.ts#toldOnCard": "nobody",
  "packages/db/src/routines/routine-proposal-starts.ts#openRoutineProposal":
    "nobody",
  "packages/db/src/routines/routine-proposal-starts.ts#start": "work",
  "packages/db/src/routines/routine-proposal-starts.ts#startable": "work",
  "packages/db/src/surface/channel-introduction-turns.ts#lockAsRead":
    "its own post",
  "packages/db/src/surface/channel-introduction-turns.ts#postAtomic":
    "its own post",
  "packages/db/src/surface/channel-introductions.ts#clearIntroductions":
    "nobody",
  "packages/db/src/surface/conversation-proposals.ts#propose": "its own post",
  "packages/db/src/surface/conversation-replies.ts#post": "its own post",
  "packages/db/src/surface/conversation-tasks.ts#pending": "work",
  "packages/db/src/surface/introduction-drafts.ts#recordIntroductionDrafts":
    "nobody",
  "packages/db/src/surface/look-around-posts.ts#createPostgresLookAroundPosts":
    "its own post",
  "packages/db/src/surface/routine-proposals.ts#propose": "its own post",
  // And the line in the thread where one is stopped, by the same rule.
  "packages/db/src/surface/scheduled-work.ts#lookBacks": "another turn",
  // How the routine drafted in a thread stands, without its words.
  "packages/db/src/surface/slack-emoji-asks.ts#routineAt": "another turn",
  "packages/db/src/surface/web-tasks.ts#pending": "work",
};

/** The columns a turn's words are in, by table; `*` reads them all. */
const TABLES: Record<string, readonly string[]> = {
  conversation_turns: [
    "answer_text",
    "decision_reason",
    "task_draft",
    "routine_draft",
  ],
  task_proposals: ["draft"],
  routine_proposals: ["draft"],
  channel_introductions: ["drafts"],
  conversation_follow_ups: ["note"],
};
const SCHEMA_NAMES: Record<string, string> = {
  conversationTurns: "conversation_turns",
  taskProposals: "task_proposals",
  routineProposals: "routine_proposals",
  channelIntroductions: "channel_introductions",
  conversationFollowUps: "conversation_follow_ups",
};
const FIELDS = new Set([
  "answerText",
  "decisionReason",
  "taskDraft",
  "routineDraft",
  "draft",
  "drafts",
  "note",
]);
// Reads answers for whoever calls it, so its callers are readers.
const WHOLE_READER = "turnAnswerTexts";

function sources(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIPPED.has(entry.name) || entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...sources(path));
    else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.(test|e2e|conformance|gen)\.tsx?$/.test(entry.name)
    ) {
      found.push(path);
    }
  }
  return found;
}

/** The nearest function with a name of its own, or the name it is bound to. */
function enclosingName(node: ts.Node): string {
  for (let at = node.parent; at !== undefined; at = at.parent) {
    const { name } = at as ts.Node & { name?: ts.Node };
    if (name === undefined || !ts.isIdentifier(name)) continue;
    if (
      ts.isFunctionDeclaration(at) ||
      ts.isMethodDeclaration(at) ||
      ((ts.isPropertyAssignment(at) || ts.isVariableDeclaration(at)) &&
        at.initializer !== undefined &&
        (ts.isArrowFunction(at.initializer) ||
          ts.isFunctionExpression(at.initializer))) ||
      (ts.isVariableDeclaration(at) && ts.isSourceFile(at.parent.parent.parent))
    ) {
      return name.text;
    }
  }
  return "(module)";
}

const isSql = (node: ts.Node): node is ts.TaggedTemplateExpression =>
  ts.isTaggedTemplateExpression(node) && node.tag.getText().startsWith("sql");

/** Whether SQL text reads or writes a turn's words. */
function touches(text: string): boolean {
  if (/\b(answer_text|decision_reason|task_draft|routine_draft)\b/.test(text)) {
    return true;
  }
  // A fragment may name the column under an alias, its table elsewhere.
  if (/\b\w+\.drafts?\b/.test(text)) return true;
  return Object.entries(TABLES).some(([table, columns]) => {
    const named = [
      ...text.matchAll(
        new RegExp(
          `\\b(?:FROM|JOIN|UPDATE|INTO)\\s+(?:ONLY\\s+)?"?${table}"?\\b(?:\\s+(?:AS\\s+)?(\\w+))?`,
          "gi",
        ),
      ),
    ];
    if (named.length === 0) return false;
    if (columns.some((column) => new RegExp(`\\b${column}\\b`).test(text))) {
      return true;
    }
    // A bare star is of what is written, or of the FROM it stands before.
    if (
      new RegExp(
        `\\bSELECT\\s+\\*(?:(?!\\bFROM\\b)[\\s\\S])*\\bFROM\\s+"?${table}\\b|\\b(?:UPDATE|INTO|DELETE\\s+FROM)\\s+"?${table}\\b[\\s\\S]*\\bRETURNING\\s+\\*`,
        "i",
      ).test(text)
    ) {
      return true;
    }
    return [table, ...named.flatMap(([, alias]) => alias ?? [])].some((alias) =>
      new RegExp(
        `\\b${alias}\\.\\*|\\b(?:row_to_json|to_jsonb?|jsonb?_agg)\\(\\s*${alias}\\s*\\)`,
        "i",
      ).test(text),
    );
  });
}

/** `<file>#<function>` of each query over a turn's words. */
function scan(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const tables = new Map(Object.entries(SCHEMA_NAMES));
  const tableOf = (node: ts.Node): string | undefined =>
    ts.isIdentifier(node)
      ? tables.get(node.text)
      : // A namespace import: schema.taskProposals.
        ts.isPropertyAccessExpression(node)
        ? SCHEMA_NAMES[node.name.text]
        : undefined;
  // The names the tables go by here: renamed as imported, or bound again.
  const names = (node: ts.Node) => {
    if (ts.isImportSpecifier(node) && node.propertyName !== undefined) {
      const table = SCHEMA_NAMES[node.propertyName.text];
      if (table !== undefined) tables.set(node.name.text, table);
    }
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      const { initializer } = node;
      const from =
        ts.isCallExpression(initializer) &&
        /^alias/.test(initializer.expression.getText()) &&
        initializer.arguments[0] !== undefined
          ? initializer.arguments[0]
          : initializer;
      const table = tableOf(from);
      if (table !== undefined) tables.set(node.name.text, table);
    }
    ts.forEachChild(node, names);
  };
  names(source);

  /** A template's SQL, with the templates and tables put into it. */
  const sqlOf = (node: ts.TaggedTemplateExpression): string => {
    const { template } = node;
    if (ts.isNoSubstitutionTemplateLiteral(template)) return template.text;
    const put = (expression: ts.Node): string => {
      if (isSql(expression)) return sqlOf(expression);
      const table = tableOf(expression);
      if (table !== undefined) return table;
      const inner: string[] = [];
      ts.forEachChild(expression, (child) => {
        inner.push(put(child));
      });
      return inner.join(" ");
    };
    return (
      template.head.text +
      template.templateSpans
        .map((span) => ` ${put(span.expression)} ${span.literal.text}`)
        .join("")
    );
  };

  const found = new Set<string>();
  const visit = (node: ts.Node, within: boolean) => {
    const at = () =>
      found.add(`${relative(ROOT, file)}#${enclosingName(node)}`);
    const query = isSql(node);
    if (query && !within && touches(sqlOf(node))) at();
    if (
      ts.isPropertyAccessExpression(node) &&
      FIELDS.has(node.name.text) &&
      tableOf(node.expression) !== undefined
    ) {
      at();
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && callee.text === WHOLE_READER) at();
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const [table] = node.arguments;
        // Every column: select().from(table), and any returning() of a write.
        if (
          method === "from" &&
          table !== undefined &&
          tableOf(table) !== undefined &&
          ts.isCallExpression(callee.expression) &&
          callee.expression.arguments.length === 0
        ) {
          at();
        }
        if (method === "returning" && node.arguments.length === 0) {
          const chain = callee.expression.getText();
          const written = /\.(?:insert|update|delete)\(\s*(?:\w+\.)?(\w+)\s*\)/;
          if (tables.has(written.exec(chain)?.[1] ?? "")) at();
        }
        // db.query.taskProposals.findFirst().
        if (/^find(First|Many)$/.test(method) && tableOf(callee.expression)) {
          at();
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, within || query));
  };
  visit(source, false);
  return [...found];
}

describe("the queries over what a conversation turn left", () => {
  // Reads every source file of the repository: slower on a CI runner.
  const found = SCANNED.flatMap((directory) =>
    sources(join(ROOT, directory)),
  ).flatMap((file) => scan(file, readFileSync(file, "utf8")));

  test("every one is named with whom the words go to", () => {
    expect([...new Set(found)].sort()).toEqual(Object.keys(READERS).sort());
  }, 60_000);
});

describe("the scan", () => {
  const readers = (text: string) =>
    scan(join(ROOT, "packages/db/src/sample.ts"), text)
      .map((site) => site.slice(site.indexOf("#") + 1))
      .sort();

  test("finds a column by its name, under an alias, and in every column of its table", () => {
    expect(
      readers(`
        const named = (tx) => tx.execute(sql\`SELECT decision_reason FROM conversation_turns\`);
        const fragment = sql\`p.draft ->> 'goal'\`;
        const all = (tx) => tx.execute(sql\`SELECT * FROM routine_proposals WHERE id = \${id}\`);
        const aliased = (tx) => tx.execute(sql\`SELECT x.* FROM agents a JOIN task_proposals AS x ON true\`);
        const json = (tx) => tx.execute(sql\`SELECT to_jsonb(x) FROM conversation_turns x\`);
        const returned = (tx) => tx.execute(sql\`UPDATE task_proposals SET state = 'open' RETURNING *\`);
        const nested = (tx) => tx.execute(sql\`SELECT \${on ? sql\`x.*\` : sql\`x.id\`} FROM task_proposals x\`);
        const drafts = (tx) => tx.execute(sql\`SELECT drafts FROM channel_introductions\`);
      `),
    ).toEqual([
      "aliased",
      "all",
      "drafts",
      "fragment",
      "json",
      "named",
      "nested",
      "returned",
    ]);
  });

  test("finds one made with the schema's tables, renamed or not, and a caller of the reader of whole answers", () => {
    expect(
      readers(`
        import { taskProposals as rows, conversationTurns } from "./schema.ts";
        import * as schema from "./schema.ts";
        const column = (tx) => tx.select({ why: conversationTurns.decisionReason }).from(conversationTurns);
        const bound = (tx) => { const t = conversationTurns; return tx.select({ said: t.answerText }).from(t); };
        const every = (tx) => tx.select().from(rows);
        const spaced = (tx) => tx.select().from(schema.routineProposals);
        const written = (tx) => tx.update(rows).set({ state }).where(mine).returning();
        const query = (db) => db.query.taskProposals.findFirst({ where });
        const raw = (tx) => tx.execute(sql\`SELECT * FROM \${conversationTurns}\`);
        const answers = (tx) => turnAnswerTexts(tx, ids);
      `),
    ).toEqual([
      "answers",
      "bound",
      "column",
      "every",
      "query",
      "raw",
      "spaced",
      "written",
    ]);
  });

  test("leaves a query over other columns, or a field of the same name, alone", () => {
    expect(
      readers(`
        import { conversationTurns, pushRequests } from "./schema.ts";
        const state = (tx) => tx.execute(sql\`SELECT ct.state FROM conversation_turns ct\`);
        const joined = (tx) => tx.execute(sql\`SELECT f.* FROM memos f JOIN conversation_turns ct ON ct.id = f.turn_id\`);
        const written = (tx) => tx.execute(sql\`INSERT INTO memos SELECT id FROM conversation_turns RETURNING *\`);
        const some = (tx) => tx.select({ id: conversationTurns.id }).from(conversationTurns);
        const push = (tx) => tx.select({ why: pushRequests.decisionReason }).from(pushRequests);
        const field = (row) => row.decisionReason ?? row.draft;
      `),
    ).toEqual([]);
  });
});
