import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { PreviewMaskingRuleRequest } from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  createMaskingRulePreview,
  type MaskingRuleFinder,
  type MaskingRuleReader,
  rulesInFile,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { idOf, newWorkspaceAdmin, person } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { createPostgresMaskingPreviewTexts } from "./masking-preview.ts";

const DAY = 86_400_000;

let client: PGlite;
let db: Database;
let admin: Caller;
let mate: Caller;
let agentId: string;
let releaseId: string;

const authorization = {
  authorize: async () => ({
    outcome: "allow",
    reason_code: "role",
    effective_scopes: [],
  }),
} as unknown as AuthorizationPolicy;

const reader: MaskingRuleReader & MaskingRuleFinder = {
  read: async (file) =>
    file.includes("BAD")
      ? { kind: "invalid", issues: [{ line: 4, message: "does not parse" }] }
      : { kind: "rules", rules: [] },
  find: async (file, texts) => {
    const regex = new RegExp(rulesInFile(file)[0]?.regex ?? "", "g");
    return texts.map((text) =>
      [...text.matchAll(regex)].map((match) => ({
        start: match.index,
        end: match.index + match[0].length,
      })),
    );
  },
};

const previewWith = (
  over: Partial<Parameters<typeof createMaskingRulePreview>[0]> = {},
) =>
  createMaskingRulePreview({
    authorization,
    reader,
    texts: createPostgresMaskingPreviewTexts(db),
    viewerOf: async (caller) => ({
      userId: idOf(caller),
      apiKeyId: null,
      agentIds: [agentId],
      privateChannels: [],
    }),
    ...over,
  });

const ask = (
  rule: Partial<PreviewMaskingRuleRequest>,
  over: Parameters<typeof previewWith>[0] = {},
) =>
  previewWith(over)(admin, {
    regex: "HB-[0-9]{6}",
    blocks_push: false,
    ...rule,
  });

async function session(
  by: Caller,
  scope: "workspace" | "private" = "workspace",
) {
  const id = randomUUID();
  await db.insert(schema.sessions).values({
    id,
    ownerId: by.ownerId,
    workspaceId: by.ownerId,
    repoUrl: "https://example.invalid/repo.git",
    branch: "main",
    createdByUserId: idOf(by),
    agentReleaseId: releaseId,
    status: "stopped",
  });
  if (scope === "private") {
    await db.insert(schema.sessionShares).values({
      sessionId: id,
      ownerId: by.ownerId,
      workspaceId: by.ownerId,
      scope,
      revision: 1,
    });
  }
  return id;
}

const say = (
  sessionId: string,
  text: string,
  over: Partial<typeof schema.events.$inferInsert> = {},
) =>
  db.insert(schema.events).values({
    sessionId,
    type: "assistant",
    payload: { type: "assistant" },
    neutral: { text },
    ...over,
  });

/** Every page a rule that matches everything reads, as its hits show it. */
const everyText = async (pageEvents?: number) => {
  const pages: string[][] = [];
  for await (const page of createPostgresMaskingPreviewTexts(
    db,
    pageEvents,
  ).pages({
    workspaceId: admin.ownerId,
    viewer: {
      userId: idOf(admin),
      apiKeyId: null,
      agentIds: [agentId],
      privateChannels: [],
    },
    since: new Date(Date.now() - 7 * DAY),
  })) {
    pages.push(page.texts);
  }
  return pages;
};

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  admin = await newWorkspaceAdmin(db);
  mate = await person(db, admin.ownerId, "member");
  const [release] = await db
    .select({
      id: schema.agentReleases.id,
      agentId: schema.agentReleases.agentId,
    })
    .from(schema.agentReleases)
    .innerJoin(
      schema.agents,
      eq(schema.agents.id, schema.agentReleases.agentId),
    )
    .where(eq(schema.agents.workspaceId, admin.ownerId));
  if (release === undefined) throw new Error("no release");
  releaseId = release.id;
  agentId = release.agentId;

  const mine = await session(admin);
  await say(mine, "older HB-000001", {
    createdAt: new Date(Date.now() - 8 * DAY),
  });
  await say(mine, "refunded HB-111111 and HB-222222 today");
  await say(mine, "a subagent on HB-000002", {
    payload: { type: "assistant", parent_tool_use_id: "call" },
  });
  await say(mine, "a tool on HB-000003", { type: "user" });
  await say(mine, "nothing here");
  const open = await session(mate);
  await say(open, "a colleague on HB-333333");
  await db.insert(schema.sessionProgressNotes).values({
    sessionId: open,
    turnSequence: 1,
    now: "looking at HB-444444",
  });
  const closed = await session(mate, "private");
  await say(closed, "in private HB-000004");
  await db.insert(schema.sessionProgressNotes).values({
    sessionId: closed,
    turnSequence: 1,
    now: "in private HB-000005",
  });
  const hidden = await session(admin);
  await say(hidden, "hidden HB-000006");
  await seedSessionCleanup(db, {
    sessionId: hidden,
    workspaceId: admin.ownerId,
    state: "deleted",
  });
  // The caller's own, so nothing but the workspace keeps it out.
  const { ownerId } = await newWorkspaceAdmin(db);
  const elsewhere = await session({ ...admin, ownerId }, "private");
  await say(elsewhere, "in another workspace HB-000007");
}, 60_000);

afterAll(() => client.close());

describe("[보안] what a rule would mask", () => {
  test("counts the last week of the sessions the caller may see, and shows where", async () => {
    const found = await ask({});
    expect(found).toMatchObject({
      covers_example: null,
      texts: 4,
      matched: 3,
      complete: true,
    });
    expect(found.hits).toEqual([
      {
        parts: [
          { text: "looking at ", masked: false },
          { text: "HB-444444", masked: true },
        ],
      },
      {
        parts: [
          { text: "a colleague on ", masked: false },
          { text: "HB-333333", masked: true },
        ],
      },
      {
        parts: [
          { text: "refunded ", masked: false },
          { text: "HB-111111", masked: true },
          { text: " and ", masked: false },
          { text: "HB-222222", masked: true },
          { text: " today", masked: false },
        ],
      },
    ]);
    expect(Date.now() - Date.parse(found.since)).toBeGreaterThanOrEqual(
      7 * DAY,
    );
  });

  test("reads the same texts, newest first, however many pages they take", async () => {
    const whole = (await everyText()).flat();
    expect(whole).toHaveLength(4);
    const cut = await everyText(2);
    expect(cut.length).toBeGreaterThan(2);
    expect(cut.flat()).toEqual(whole);
  });

  test("of a rule that blocks a push, shows only how each value begins", async () => {
    const found = await ask({ blocks_push: true });
    expect(found.matched).toBe(3);
    const shown = JSON.stringify(found);
    expect(shown).toContain("HB-•••");
    for (const value of ["111111", "222222", "333333", "444444"]) {
      expect(shown).not.toContain(value);
    }
  });

  test.each([
    ["HB-123456", true],
    ["HB-1234567", false],
    ["no value", false],
  ])("tells whether it masks the whole of %p", async (example, covered) => {
    expect((await ask({ example })).covers_example).toBe(covered);
  });

  test("calls a rule wide once it matches more than a tenth and one", async () => {
    const texts = (matching: number) => ({
      texts: {
        async *pages({ since }: { since: Date }) {
          yield {
            texts: Array.from({ length: 100 }, (_, index) =>
              index < matching ? "HB-123456" : "none",
            ),
            from: since,
          };
        },
      },
    });
    expect((await ask({}, texts(11))).too_wide).toBe(false);
    expect((await ask({}, texts(12))).too_wide).toBe(true);
  });

  test("says how far it came when there was no time for the rest", async () => {
    const from = new Date(Date.now() - DAY);
    let clock = Date.now();
    const found = await ask(
      {},
      {
        now: () => clock,
        texts: {
          async *pages() {
            clock += 60_000;
            yield { texts: ["HB-123456"], from };
            throw new Error("read on");
          },
        },
      },
    );
    expect(found).toMatchObject({
      texts: 1,
      complete: false,
      since: from.toISOString(),
    });
  });

  test("a long text is cut around the first place that matches", async () => {
    const found = await ask(
      {},
      {
        texts: {
          async *pages({ since }) {
            yield {
              texts: [`${"가".repeat(5_000)}HB-123456${"나".repeat(5_000)}`],
              from: since,
            };
          },
        },
      },
    );
    const [hit] = found.hits;
    expect(hit?.parts.map(({ masked }) => masked)).toEqual([
      false,
      true,
      false,
    ]);
    expect(hit?.parts.map(({ text }) => text).join("").length).toBeLessThan(
      400,
    );
  });

  test("a rule that cannot be used is refused with why, and one not tried is not called clean", async () => {
    const refusal = await ask({ regex: "BAD" }).catch((error) => error);
    expect(refusal).toBeInstanceOf(SessionServiceError);
    expect(refusal.details).toEqual({
      reason_code: "regex_invalid",
      issues: ["does not parse"],
    });
    const failing = {
      reader: {
        ...reader,
        find: () => Promise.reject(new Error("could not tell")),
      },
    };
    expect(ask({}, failing)).rejects.toThrow("could not tell");
  });

  test("tells a person who may not change the rules nothing", async () => {
    const denied = {
      authorize: async () => ({
        outcome: "deny",
        reason_code: "role",
        effective_scopes: [],
      }),
    } as unknown as AuthorizationPolicy;
    const refusal = await ask(
      {},
      {
        authorization: denied,
        texts: {
          pages: () => {
            throw new Error("read the texts");
          },
        },
      },
    ).catch((error) => error);
    expect(refusal).toBeInstanceOf(SessionServiceError);
    expect(["FORBIDDEN", "NOT_FOUND"]).toContain(refusal.code);
  });
});
