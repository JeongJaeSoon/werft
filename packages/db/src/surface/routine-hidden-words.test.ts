import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomInt } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  AuthorizationDecision,
  EditRoutineRequest,
  Routine,
  RoutineLocalTime,
  RoutineTimeZone,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  callerFor,
  createRoutineCards,
  createRoutineService,
  type RoutineRecord,
  type RoutineRequest,
  type SurfaceRoutineCard,
} from "@werft-ai/platform";
import { type CheckedForWorkspace, checkedWith } from "@werft-ai/system";
import { testCaller, userPrincipal } from "@werft-ai/testkit/callers";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentBudgetStore } from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/index.ts";
import { routineNameShownTo } from "../routines/shown-names.ts";
import * as schema from "../schema.ts";
import { type RoutineWorld, routineWorld } from "../testing/routines.ts";
import {
  createPostgresRoutineCardStore,
  routineCardDedupeKey,
} from "./routine-cards.ts";

// A routine's instructions are kept, and asked of its runs, as they were
// written. Only whoever wrote them last reads them so, and its name alike.

const customer = () => `C-${randomInt(100_000, 1_000_000)}`;
const MARK = "[가린 값: 고객 번호]";
const COMPANY = companyRules(
  { name: "고객 번호", regex: /C-\d+/g },
  { name: "내선", regex: /(?<=내선 )\d+/g },
);
const TIMES = {
  schedule: { kind: "daily", time: "09:00" as RoutineLocalTime },
  time_zone: "Asia/Seoul" as RoutineTimeZone,
} as const;
const PEOPLE = ["writer", "editor", "owner", "reader"] as const;
type Who = (typeof PEOPLE)[number];

let client: PGlite;
let db: Database;
let world: RoutineWorld;
let rules: typeof COMPANY;
let failing: boolean;
const people = {} as Record<Who, string>;
const binding = crypto.randomUUID();

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  world = await routineWorld(db);
  for (const who of PEOPLE) {
    const id = crypto.randomUUID();
    people[who] = id;
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)",
      [id, `${who}@example.com`, who],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)",
      [world.workspaceId, id, who === "owner" ? "owner" : "member"],
    );
    if (who === "owner") continue;
    await client.query(
      `INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role)
       SELECT gen_random_uuid(), $1, managing_team_id, $2, 'manager' FROM agents WHERE id = $3`,
      [world.workspaceId, id, world.agentId],
    );
  }
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  rules = COMPANY;
  failing = false;
  await client.exec("DELETE FROM slack_outbox; DELETE FROM routine_cards;");
});

const checked: CheckedForWorkspace = (owner, run) => {
  expect(owner).toEqual({ workspaceId: world.workspaceId });
  const find = () => Promise.reject(new Error("not read"));
  return checkedWith({ rules: failing ? { ...rules, find } : rules }, run);
};

const authorization: AuthorizationPolicy = {
  authorize: async () =>
    ({
      outcome: "allow",
      reason_code: "ok",
      effective_scopes: [],
    }) as unknown as AuthorizationDecision,
  conversationViewerOf: async (subject, _ownerScope, agentIds) => ({
    userId: subject.principal?.id ?? null,
    agentIds: [...agentIds],
    presentIn: [],
  }),
};

const members = {
  answerMembership: async () => "member",
  cachedMembership: async () => "member",
};
const store = () => createPostgresRoutineStore(db);
const serviceOver = (over = store()) => {
  const live = async () => ({
    id: binding,
    agentId: world.agentId,
    installationId: world.installationId,
    channelId: "C1",
    channelKind: "public_channel",
    revokedAt: null,
  });
  const bindings = { findBinding: live, findLiveSlackChannel: live };
  return createRoutineService({
    authorization,
    store: over,
    checked,
    bindings: { ...bindings, forOneRead: () => bindings },
    budgets: createPostgresAgentBudgetStore(db),
    members: { ...members, forOneRead: () => members },
    channelNames: async () => new Set<string>(),
    threads: { find: async () => "found" },
    sharingOf: async () => null,
    guestsIn: async () => "absent",
    watchChannel: async () => null,
    runs: {
      placeOf: async () => ({ block: null }),
      watched: async () => ({ unreadable: [] }),
      packageUpdates: async () => ({ block: "unchanged" }),
    },
  } as unknown as Parameters<typeof createRoutineService>[0]);
};
const cards = () =>
  createRoutineCards({
    cards: createPostgresRoutineCardStore(db),
    routines: store(),
    consoleOver: serviceOver,
    console: serviceOver(),
    checked,
  });

const as = (who: Who): Caller =>
  callerFor(
    userPrincipal(
      people[who],
      world.workspaceId,
      who === "owner" ? "owner" : "member",
    ),
    { kind: "web" },
    crypto.randomUUID(),
  );

const made = async (
  instructions: string,
  who: Who = "writer",
  name = "daily",
) => {
  const { response } = await serviceOver().create(as(who), world.agentId, {
    idempotencyKey: crypto.randomUUID(),
    body: {
      ...TIMES,
      name,
      instructions,
      binding_id: binding,
      thread_ts: null,
      run_token_max: null,
      kind: "task",
      sources: null,
    },
  });
  return response.routine;
};
const kept = async (id: string): Promise<RoutineRecord> => {
  const found = await store().find(world.workspaceId, id);
  if (found === null) throw new Error("no routine");
  return found;
};
const read = async (caller: Caller, id: string): Promise<Routine> =>
  (await serviceOver().get(caller, id, { limit: 1 })).routine;
/** A save made from what the person reads now. */
const edit = async (
  who: Who,
  id: string,
  change: (shown: string) => string,
  over: Partial<EditRoutineRequest> = {},
) => {
  const now = await read(as(who), id);
  const { routine } = await serviceOver().edit(as(who), id, {
    ...TIMES,
    name: now.name,
    instructions: change(now.instructions ?? ""),
    revision: now.revision ?? 0,
    ...(now.hidden_digest !== undefined && {
      hidden_digest: now.hidden_digest,
    }),
    ...over,
  });
  return routine;
};
/** What the record says of the saves of a routine that were refused. */
const refusalsOf = async (id: string) =>
  (
    await client.query<{
      operation: string;
      who: string;
      result: unknown;
      error: { code: string };
    }>(
      `SELECT operation, actor->>'actor_user_id' AS who, result, error FROM receipts
       WHERE status = 'failed' AND target_ref->'resource'->>'id' = $1
       ORDER BY created_at, id`,
      [id],
    )
  ).rows;
const receiptsOf = async (id: string) =>
  JSON.stringify(
    (
      await client.query(
        "SELECT * FROM receipts WHERE target_ref->'resource'->>'id' = $1",
        [id],
      )
    ).rows,
  );
const refusal = (error: unknown) =>
  JSON.stringify([
    (error as Error).message,
    (error as { details?: unknown }).details,
  ]);
const refused = (saving: Promise<unknown>) =>
  saving.then(
    () => {
      throw new Error("was saved");
    },
    (error: unknown) => error as { code: string; details: object },
  );

describe("[보안] a routine's instructions", () => {
  test("are read as they were written by whoever wrote them, and with what a rule finds hidden by anybody else, the workspace's owner and a key too", async () => {
    const value = customer();
    const key = fakeSecret("github-pat");
    const text = `고객 ${value} 현황을 ${key} 로 정리`;
    const hidden = `고객 ${MARK} 현황을 [가린 키: GitHub] 로 정리`;
    const { id, instructions } = await made(text);
    expect(instructions).toBe(text);
    expect((await kept(id)).instructions).toBe(text);

    const service = serviceOver();
    expect((await read(as("writer"), id)).instructions).toBe(text);
    const others: Caller[] = [
      as("owner"),
      as("editor"),
      as("reader"),
      testCaller(world.workspaceId) as Caller,
    ];
    for (const caller of others) {
      const answer = await service.get(caller, id, { limit: 1 });
      expect(answer.routine).toMatchObject({
        instructions: hidden,
        hidden_digest: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      const list = await service.list(caller, world.agentId);
      expect(list.items.find((item) => item.id === id)?.instructions).toBe(
        hidden,
      );
      expect(JSON.stringify([answer, list])).not.toContain(value);
    }
    // What pausing and turning on answer is read by the one who did it.
    for (const move of ["pause", "resume"] as const) {
      const { routine } = await service[move](as("owner"), id);
      expect(routine.instructions).toBe(hidden);
      expect(await receiptsOf(id)).not.toContain(value);
    }
  });

  test("say nothing of being hidden where nothing is", async () => {
    const { id } = await made("어제 실패한 배포를 정리");
    const seen = await read(as("owner"), id);
    expect(seen.instructions).toBe("어제 실패한 배포를 정리");
    expect(seen).not.toHaveProperty("hidden_digest");
  });

  test("are withheld from another while they cannot be checked, and saved by nobody but their writer", async () => {
    const value = customer();
    const { id } = await made(`고객 ${value} 현황`);
    const { hidden_digest } = await read(as("editor"), id);
    failing = true;
    expect((await read(as("editor"), id)).instructions).toBe(
      "[비밀 값이 있는지 확인하지 못해 보여 주지 않는 글입니다]",
    );
    const saving = edit("editor", id, () => `고객 ${MARK} 현황`, {
      ...(hidden_digest !== undefined && { hidden_digest }),
    });
    expect(await refused(saving)).toMatchObject({
      code: "BACKEND_UNAVAILABLE",
    });
    await edit("writer", id, (text) => `${text} 정리`);
    expect((await kept(id)).instructions).toBe(`고객 ${value} 현황 정리`);
    // What stood for them meanwhile is not saved in their place.
    failing = true;
    const { instructions } = await read(as("editor"), id);
    failing = false;
    const later = edit("editor", id, () => instructions ?? "");
    expect(await refused(later)).toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("[보안] instructions another person edits", () => {
  test("keep each hidden part where its mark is left", async () => {
    const [one, two] = [customer(), customer()];
    const { id } = await made(`고객 ${one} 과 ${two} 현황`);
    const routine = await edit("editor", id, (shown) => {
      expect(shown).toBe(
        "고객 [가린 값: 고객 번호 1] 과 [가린 값: 고객 번호 2] 현황",
      );
      return "먼저 [가린 값: 고객 번호 2], 다음 [가린 값: 고객 번호 1] 요약";
    });
    expect((await kept(id)).instructions).toBe(`먼저 ${two}, 다음 ${one} 요약`);
    expect(routine.instructions).toBe(
      "먼저 [가린 값: 고객 번호 1], 다음 [가린 값: 고객 번호 2] 요약",
    );
    expect(await receiptsOf(id)).not.toContain(one);
  });

  test("show their new writer none of what was hidden from them, then or later, nor the first writer once they are another's", async () => {
    const value = customer();
    const { id } = await made(`고객 ${value} 현황`);
    const saved = await edit("editor", id, (shown) => `${shown} 요약`);
    expect((await kept(id)).writtenByUserId).toBe(people.editor);
    const hidden = `고객 ${MARK} 현황 요약`;
    expect(saved.instructions).toBe(hidden);
    for (const who of PEOPLE) {
      expect((await read(as(who), id)).instructions).toBe(hidden);
    }
    // Their second save is made from the same marks.
    await edit("editor", id, (shown) => `${shown}, 매일`);
    expect((await read(as("editor"), id)).instructions).toBe(`${hidden}, 매일`);
    expect((await kept(id)).instructions).toBe(`고객 ${value} 현황 요약, 매일`);
    // Words with none of the hidden parts are all their own.
    const own = customer();
    await edit("editor", id, () => `고객 ${own}`, { drop_hidden: true });
    expect((await read(as("editor"), id)).instructions).toBe(`고객 ${own}`);
    expect((await read(as("writer"), id)).instructions).toBe(`고객 ${MARK}`);
  });

  test("saved again as they are for a held routine stay whose they were", async () => {
    const value = customer();
    const { id } = await made(`고객 ${value} 현황`);
    const { instructions, hidden_digest } = await read(as("owner"), id);
    const { routine } = await serviceOver().saveInstructions(as("owner"), id, {
      instructions: instructions ?? "",
      ...(hidden_digest !== undefined && { hidden_digest }),
    });
    expect(routine.instructions).toBe(`고객 ${MARK} 현황`);
    expect(await kept(id)).toMatchObject({
      instructions: `고객 ${value} 현황`,
      writtenByUserId: people.writer,
      hiddenFromWriter: false,
    });
    expect((await read(as("writer"), id)).instructions).toBe(
      `고객 ${value} 현황`,
    );
    const { rows } = await client.query(
      "SELECT instructions_by_user_id AS by FROM routines WHERE id = $1",
      [id],
    );
    expect(rows).toEqual([{ by: people.owner }]);
  });

  test("are not saved without a hidden part before the person says so", async () => {
    const value = customer();
    const { id } = await made(`고객 ${value} 현황`);
    const gone = await refused(edit("editor", id, () => "고객 현황"));
    expect(gone).toMatchObject({
      code: "BAD_REQUEST",
      details: { reason_code: "hidden_part_missing", missing: [MARK] },
    });
    // A mark that was changed is one the person does not have any more.
    const changed = await refused(
      edit("editor", id, () => "고객 [가린 값: 손님 번호] 현황"),
    );
    expect(changed.details).toMatchObject({
      reason_code: "hidden_part_unknown",
    });
    expect(refusal(gone) + refusal(changed)).not.toContain(value);
    expect((await kept(id)).instructions).toBe(`고객 ${value} 현황`);
    await edit("editor", id, () => "고객 현황", { drop_hidden: true });
    expect((await kept(id)).instructions).toBe("고객 현황");
  });

  test("are not saved where the words around a hidden part would no longer hide it", async () => {
    const value = `${randomInt(100_000, 1_000_000)}`;
    const { id } = await made(`내선 ${value} 로 알림`);
    const bare = await refused(
      edit("editor", id, (shown) => shown.replace("내선", "번호")),
    );
    expect(bare.details).toEqual({
      reason_code: "hidden_part_uncovered",
      uncovered: ["[가린 값: 내선]"],
    });
    expect(refusal(bare)).not.toContain(value);
    expect((await kept(id)).instructions).toBe(`내선 ${value} 로 알림`);
    // Their writer may write them as they like.
    await edit("writer", id, () => `번호 ${value} 로 알림`);
    expect((await kept(id)).instructions).toBe(`번호 ${value} 로 알림`);
  });

  test("are not saved from a reading with other parts hidden than now, or that does not say which", async () => {
    const { id } = await made(`고객 ${customer()} 내선 1234`);
    const { hidden_digest, instructions } = await read(as("editor"), id);
    const stale = { reason_code: "routine_changed" };
    rules = companyRules({ name: "고객 번호", regex: /C-\d+/g });
    const other = edit("editor", id, () => instructions ?? "", {
      ...(hidden_digest !== undefined && { hidden_digest }),
    });
    expect((await refused(other)).details).toEqual(stale);
    const silent = serviceOver().edit(as("editor"), id, {
      ...TIMES,
      name: "daily",
      instructions: instructions ?? "",
      revision: 0,
    });
    expect((await refused(silent)).details).toEqual(stale);
  });

  test("tell nobody whether what they wrote is what was hidden", async () => {
    const value = customer();
    const answers = [];
    for (const guess of [value, customer()]) {
      const { id } = await made(`고객 ${value} 현황`);
      await edit("editor", id, () => `고객 ${guess} 현황`, {
        drop_hidden: true,
      });
      const { rows } = await client.query<{ result: object }>(
        "SELECT result FROM receipts WHERE operation = 'edit_routine' AND target_ref->'resource'->>'id' = $1",
        [id],
      );
      answers.push(JSON.stringify(rows).replaceAll(id, "id"));
    }
    expect(answers[0]).toContain("instructions");
    expect(answers[0]).toBe(answers[1] ?? "");
  });
});

describe("[보안] a routine's name", () => {
  const named = (name: string, who?: Who) => made("현황 정리", who, name);

  test("is read as it was written by whoever wrote it, and with what a rule finds hidden by anybody else", async () => {
    const value = customer();
    const { id, name } = await named(`${value} 현황`);
    expect(name).toBe(`${value} 현황`);
    expect(await read(as("writer"), id)).not.toHaveProperty("hidden_digest");
    for (const caller of [
      as("owner"),
      as("editor"),
      as("reader"),
      testCaller(world.workspaceId) as Caller,
    ]) {
      const answer = await serviceOver().get(caller, id, { limit: 1 });
      expect(answer.routine).toMatchObject({
        name: `${MARK} 현황`,
        instructions: "현황 정리",
        hidden_digest: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      const list = await serviceOver().list(caller, world.agentId);
      expect(list.items.find((item) => item.id === id)?.name).toBe(
        `${MARK} 현황`,
      );
      expect(JSON.stringify([answer, list])).not.toContain(value);
    }
    failing = true;
    expect((await read(as("editor"), id)).name).toBe(
      "[비밀 값이 있는지 확인하지 못해 보여 주지 않는 글입니다]",
    );
  });

  test("stays its writer's where another person saves the instructions alone, and the instructions theirs where the name alone is", async () => {
    const [inName, inWords] = [customer(), customer()];
    const name = `${inName} 현황`;
    const words = `고객 ${inWords} 정리`;
    const one = await made(words, "writer", name);
    const saved = await edit("editor", one.id, (shown) => `${shown}, 매일`);
    expect(saved.name).toBe(`${MARK} 현황`);
    expect(await read(as("writer"), one.id)).toMatchObject({
      name,
      instructions: `고객 ${MARK} 정리, 매일`,
    });
    expect(await kept(one.id)).toMatchObject({
      name,
      namedByUserId: people.writer,
      writtenByUserId: people.editor,
    });

    const two = await made(words, "writer", name);
    await edit("editor", two.id, (shown) => shown, { name: `${MARK} 요약` });
    expect(await read(as("writer"), two.id)).toMatchObject({
      name: `${MARK} 요약`,
      instructions: words,
    });
    expect(await read(as("editor"), two.id)).toMatchObject({
      name: `${MARK} 요약`,
      instructions: `고객 ${MARK} 정리`,
    });
    expect((await kept(two.id)).name).toBe(`${inName} 요약`);
  });

  test("with a part hidden from whoever wrote it last stays so to them when another saves the instructions, and theirs alike", async () => {
    const { id } = await made(
      `고객 ${customer()} 현황`,
      "writer",
      `${customer()} 현황`,
    );
    await edit("editor", id, (shown) => `${shown} 정리`, {
      name: `${MARK} 모음`,
    });
    await edit("owner", id, () => "다시", { drop_hidden: true });
    expect((await read(as("editor"), id)).name).toBe(`${MARK} 모음`);

    const other = await made(`고객 ${customer()} 현황`);
    await edit("editor", other.id, (shown) => `${shown} 정리`);
    await edit("owner", other.id, (shown) => shown, { name: "새 이름" });
    expect((await read(as("editor"), other.id)).instructions).toBe(
      `고객 ${MARK} 현황 정리`,
    );
  });

  test("saved with the instructions alone is neither read nor lost", async () => {
    const { id } = await named(`${customer()} 현황`);
    const before = (await kept(id)).name;
    // Of what was read, only what is saved must be told.
    for (const told of [false, true]) {
      const { hidden_digest } = await read(as("editor"), id);
      const { routine } = await serviceOver().saveInstructions(
        as("editor"),
        id,
        {
          instructions: "다시 정리",
          ...(told && hidden_digest !== undefined && { hidden_digest }),
        },
      );
      expect(routine.name).toBe(`${MARK} 현황`);
    }
    expect((await kept(id)).name).toBe(before);
    const stale = serviceOver().saveInstructions(as("editor"), id, {
      instructions: "다시 정리",
      hidden_digest: "0".repeat(64),
    });
    expect((await refused(stale)).details).toEqual({
      reason_code: "routine_changed",
    });
  });

  test("is not saved without its hidden part, or with a mark of none, before the person says so", async () => {
    const value = customer();
    const { id } = await named(`${value} 현황`);
    const same = (text: string) => text;
    expect(
      (await refused(edit("editor", id, same, { name: "현황" }))).details,
    ).toEqual({ reason_code: "hidden_part_missing", missing: [MARK] });
    expect(
      (
        await refused(
          edit("editor", id, same, { name: `${MARK} [가린 값: 손님]` }),
        )
      ).details,
    ).toEqual({ reason_code: "hidden_part_unknown" });
    const silent = serviceOver().edit(as("editor"), id, {
      ...TIMES,
      name: `${MARK} 현황`,
      instructions: "현황 정리",
      revision: 0,
    });
    expect((await refused(silent)).details).toEqual({
      reason_code: "routine_changed",
    });
    expect((await kept(id)).name).toBe(`${value} 현황`);
    await edit("editor", id, same, { name: "현황", drop_hidden: true });
    expect(await read(as("editor"), id)).toMatchObject({ name: "현황" });
  });

  test("tells nobody whether what they wrote is what was hidden", async () => {
    const value = customer();
    const answers = [];
    for (const guess of [value, customer()]) {
      const { id } = await named(`${value} 현황`);
      await edit("editor", id, (text) => text, {
        name: `${guess} 현황`,
        drop_hidden: true,
      });
      const { rows } = await client.query<{ result: object }>(
        "SELECT result FROM receipts WHERE operation = 'edit_routine' AND target_ref->'resource'->>'id' = $1",
        [id],
      );
      answers.push(JSON.stringify(rows));
    }
    expect(answers).toEqual([
      '[{"result":{"changed":["name"]}}]',
      '[{"result":{"changed":["name"]}}]',
    ]);
  });

  test("is measured without its marks, and the refusal of a long one says nothing of a hidden part", async () => {
    // As long as a name may be; its mark is longer than the value.
    const value = customer();
    const rest = "가".repeat(80 - value.length - 1);
    const { id } = await named(`${value} ${rest}`);
    await edit("editor", id, () => "다시 정리");
    expect((await kept(id)).name).toBe(`${value} ${rest}`);
    const longest = "나".repeat(79);
    await edit("editor", id, (text) => text, { name: `${MARK} ${longest}` });
    expect((await kept(id)).name).toBe(`${value} ${longest}`);
    for (const over of [
      { name: `${MARK} ${longest}나나` },
      { name: `${longest}나나`, drop_hidden: true },
    ]) {
      expect(
        (await refused(edit("editor", id, (text) => text, over))).details,
      ).toEqual({ reason_code: "name_too_long" });
    }
    await edit("editor", id, (text) => text, { name: MARK });
    expect((await kept(id)).name).toBe(value);
  });

  test("is told hidden or not as it will stand, on one line", async () => {
    rules = companyRules({ name: "내선", regex: /(?<=내선\s\s?)\d{4}/g });
    const { id } = await named("내선 1234 알림");
    await edit("editor", id, (text) => text, {
      name: "  내선  [가린 값: 내선]\n알림  ",
    });
    expect((await kept(id)).name).toBe("내선 1234 알림");
    rules = companyRules({
      name: "내선",
      regex: /(?<=내선(\s\s)?\s?)\d{4}|(?<=번호\s\s)\d{4}/g,
    });
    const wide = await refused(
      edit("editor", id, (text) => text, {
        name: "번호  [가린 값: 내선] 알림",
      }),
    );
    expect(wide.details).toMatchObject({
      reason_code: "hidden_part_uncovered",
    });
  });

  test("is told in every other read to be the same person's", async () => {
    const { id } = await named(`${customer()} 현황`);
    const agrees = async (expected: string | null) => {
      const { namedByUserId, nameHiddenFromWriter } = await kept(id);
      expect(nameHiddenFromWriter ? null : namedByUserId).toBe(expected);
      const { rows } = await client.query<{ shown_to: string | null }>(
        new PgDialect().sqlToQuery(
          sql`SELECT ${routineNameShownTo("r")} AS shown_to FROM routines r WHERE r.id = ${sql.raw(`'${id}'`)}`,
        ).sql,
      );
      expect(rows[0]?.shown_to ?? null).toBe(expected);
    };
    await agrees(people.writer);
    await client.query(
      "UPDATE routines SET name_by_user_id = NULL WHERE id = $1",
      [id],
    );
    await agrees(people.writer);
    await client.query("UPDATE routines SET revision = 1 WHERE id = $1", [id]);
    await agrees(null);
    await edit("editor", id, (text) => text, {
      name: `${MARK} 새 이름`,
    });
    // Theirs, and with a part they never read.
    expect((await kept(id)).namedByUserId).toBe(people.editor);
    await agrees(null);
    await edit("editor", id, (text) => text, {
      name: "새 이름",
      drop_hidden: true,
    });
    await agrees(people.editor);
  });

  test("of a routine from before its writer was kept is its maker's until anything of it is saved, and then nobody's", async () => {
    const value = customer();
    const forget = (id: string) =>
      client.query(
        "UPDATE routines SET name_by_user_id = NULL, words_by_user_id = NULL WHERE id = $1",
        [id],
      );
    const { id } = await named(`${value} 현황`);
    await forget(id);
    expect((await read(as("writer"), id)).name).toBe(`${value} 현황`);
    expect((await read(as("editor"), id)).name).toBe(`${MARK} 현황`);
    // Saved as it was, it is kept as its maker's.
    await edit("editor", id, () => "다시 정리");
    expect((await kept(id)).namedByUserId).toBe(people.writer);
    await forget(id);
    for (const who of PEOPLE) {
      expect((await read(as(who), id)).name).toBe(`${MARK} 현황`);
    }
    // Nor is it theirs who save it as it is.
    await edit("editor", id, () => "또 정리");
    for (const who of PEOPLE) {
      expect((await read(as(who), id)).name).toBe(`${MARK} 현황`);
    }
    expect((await kept(id)).name).toBe(`${value} 현황`);
  });
});

describe("[보안] a save that would leave a hidden part to be seen", () => {
  test("is refused and on record: who, when, which routine and which of its words, and none of them", async () => {
    const [inName, inWords] = [1, 2].map(() =>
      String(randomInt(100_000, 1_000_000)),
    ) as [string, string];
    const { id } = await made(
      `내선 ${inWords} 로 알림`,
      "writer",
      `내선 ${inName} 알림`,
    );
    const mark = "[가린 값: 내선]";
    const bare = (shown: string) => shown.replace("내선", "번호");
    const error = {
      code: "BAD_REQUEST",
      message: "A hidden part would no longer be hidden, so nothing was saved",
    };
    const by = (who: Who, uncovered: string[]) => ({
      operation: "edit_routine",
      who: people[who],
      result: { reason_code: "hidden_part_uncovered", uncovered },
      error,
    });
    const refusedAs = {
      reason_code: "hidden_part_uncovered",
      uncovered: [mark],
    };
    const name = `번호 ${mark} 알림`;
    expect((await refused(edit("editor", id, bare))).details).toEqual(
      refusedAs,
    );
    expect(
      (await refused(edit("owner", id, (text) => text, { name }))).details,
    ).toEqual(refusedAs);
    await refused(edit("owner", id, bare, { name }));
    const { hidden_digest } = await read(as("editor"), id);
    await refused(
      serviceOver().saveInstructions(as("editor"), id, {
        instructions: `번호 ${mark} 로 알림`,
        ...(hidden_digest !== undefined && { hidden_digest }),
      }),
    );
    expect(await refusalsOf(id)).toEqual([
      by("editor", ["instructions"]),
      by("owner", ["name"]),
      by("owner", ["name", "instructions"]),
      {
        ...by("editor", ["instructions"]),
        operation: "save_routine_instructions",
      },
    ]);
    const all = await receiptsOf(id);
    for (const word of [inName, inWords, "번호", mark]) {
      // The receipt of its making alone has its name.
      expect(all.replace(`내선 ${inName} 알림`, "")).not.toContain(word);
    }
    expect(await kept(id)).toMatchObject({
      name: `내선 ${inName} 알림`,
      instructions: `내선 ${inWords} 로 알림`,
      revision: 0,
    });
  });

  test("is alone in that: one refused for a mark, a reading or its length is not on record so", async () => {
    const { id } = await made(`고객 ${customer()} 현황`);
    await refused(edit("editor", id, () => "고객"));
    await refused(edit("editor", id, () => "고객 [가린 값: 손님]"));
    await refused(edit("editor", id, (t) => t, { hidden_digest: "0" }));
    expect(await refusalsOf(id)).toEqual([]);
  });
});

describe("[보안] a routine's card", () => {
  const offer = (who: Who, request: RoutineRequest) =>
    cards().offer(as(who), request);
  const shownCard = async (who: Who, request: RoutineRequest) => {
    const answer = await offer(who, request);
    if (answer.outcome !== "shown") throw new Error(answer.reason);
    return answer.card;
  };
  const press = (who: Who, card: { id: string; version: number }) =>
    cards().press(as(who), card.id, card.version);
  const place = () => ({ sessionId: world.sessionId, turnSequence: 1 });
  const change = (id: string, instructions?: string): RoutineRequest => ({
    act: "change",
    place: place(),
    routineId: id,
    changes: {
      name: "weekly",
      ...(instructions !== undefined && { instructions }),
    },
  });

  test("changes another's words by their marks, and shows the presser none of what was hidden", async () => {
    const value = customer();
    const { id } = await made(`고객 ${value} 현황`);
    const card = await shownCard("editor", change(id, `고객 ${MARK} 요약`));
    expect((await press("editor", card)).outcome).toBe("done");
    expect((await kept(id)).instructions).toBe(`고객 ${value} 요약`);
    expect((await read(as("editor"), id)).instructions).toBe(
      `고객 ${MARK} 요약`,
    );
  });

  test("that leaves the words as they are does not show them to the presser either", async () => {
    const { id } = await made(`고객 ${customer()} 현황`);
    const card = await shownCard("editor", change(id));
    await press("editor", card);
    expect(await read(as("editor"), id)).toMatchObject({
      name: "weekly",
      instructions: `고객 ${MARK} 현황`,
    });
    // The writer's own press leaves the words theirs.
    const own = await made(`고객 ${customer()} 현황`);
    await press("writer", await shownCard("writer", change(own.id)));
    expect((await read(as("writer"), own.id)).instructions).toBe(
      own.instructions,
    );
  });

  test("is not put up with a mark of no part of the words", async () => {
    const { id } = await made(`고객 ${customer()} 현황`);
    for (const words of ["고객 [가린 값: 손님 번호]", "고객 [가린 값]"]) {
      expect(await offer("editor", change(id, words))).toEqual({
        outcome: "refused",
        reason: "unavailable",
      });
    }
  });

  test("does not say that nothing would change where a part is hidden", async () => {
    const value = customer();
    const { id } = await made(`고객 ${value} 현황`);
    const request = (instructions: string): RoutineRequest => ({
      act: "change",
      place: place(),
      routineId: id,
      changes: { instructions },
    });
    const same = await offer("editor", request(`고객 ${value} 현황`));
    expect(same.outcome).toBe("shown");
  });

  test("pressed, is on record as changing the words wherever a part was hidden in them", async () => {
    const said = async (text: string, words: string, unread = false) => {
      const { id } = await made(text);
      const card = await shownCard("editor", change(id, words));
      failing = unread;
      await press("editor", card);
      failing = false;
      return (await receiptsOf(id)).includes('"instructions"');
    };
    const value = customer();
    const text = `고객 ${value} 현황`;
    expect(await said(text, text)).toBe(true);
    expect(await said(text, `고객 ${customer()} 현황`)).toBe(true);
    expect(await said(text, text, true)).toBe(true);
    expect(await said("현황", "현황")).toBe(false);
  });

  test("renames by the marks, and shows the presser none of what was hidden in the name", async () => {
    const value = customer();
    const rename = (id: string, name: string): RoutineRequest => ({
      act: "change",
      place: place(),
      routineId: id,
      changes: { name },
    });
    const { id } = await made("정리", "writer", `${value} 현황`);
    const card = await shownCard("editor", rename(id, `${MARK} 요약`));
    expect((await press("editor", card)).outcome).toBe("done");
    expect((await kept(id)).name).toBe(`${value} 요약`);
    for (const who of PEOPLE) {
      expect((await read(as(who), id)).name).toBe(`${MARK} 요약`);
    }
    // Neither what is not said again nor what is the same tells of it.
    const again = await made("정리", "writer", `${value} 현황`);
    const same = await shownCard("editor", rename(again.id, `${value} 현황`));
    await press("editor", same);
    expect((await read(as("editor"), again.id)).name).toBe(`${MARK} 현황`);
    expect(await receiptsOf(again.id)).toContain('"changed":["name"]');
    const left = await made("정리", "writer", `${value} 현황`);
    const request: RoutineRequest = {
      act: "change",
      place: place(),
      routineId: left.id,
      changes: { instructions: "요약" },
    };
    await press("editor", await shownCard("editor", request));
    expect((await read(as("writer"), left.id)).name).toBe(`${value} 현황`);
    expect((await read(as("editor"), left.id)).name).toBe(`${MARK} 현황`);
    expect(await offer("editor", rename(id, "[가린 값: 손님]"))).toEqual({
      outcome: "refused",
      reason: "unavailable",
    });
  });

  test("of a new routine shows its maker what it showed them", async () => {
    const value = customer();
    const card = await shownCard("editor", {
      act: "make",
      agentId: world.agentId,
      place: place(),
      words: {
        name: `from a card ${value}`,
        instructions: `고객 ${value} 현황`,
        schedule: TIMES.schedule,
        timeZone: TIMES.time_zone,
      },
      bindingId: binding,
      channelId: "C1",
      threadTs: null,
      runTokenMax: null,
    });
    const { rows } = await client.query<{ card: SurfaceRoutineCard }>(
      "SELECT body -> 'routine_card' AS card FROM slack_outbox WHERE dedupe_key = $1",
      [routineCardDedupeKey(card.id)],
    );
    expect(rows).toHaveLength(1);
    await press("editor", card);
    const list = await serviceOver().list(as("editor"), world.agentId);
    const routine = list.items.find(({ name }) =>
      name.startsWith("from a card"),
    );
    expect(routine?.instructions).toBe(`고객 ${MARK} 현황`);
    expect(routine?.name).toBe("from a card [Hidden value: 고객 번호]");
    expect((await kept(routine?.id ?? "")).instructions).toBe(
      `고객 ${value} 현황`,
    );
  });
});
