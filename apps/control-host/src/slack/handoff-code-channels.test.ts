// Work handed on by a session that a person moved to a code channel: where its
// line and what came back go, and who may read them there.
import { afterEach, describe, expect, test } from "bun:test";
import {
  type HandoffId,
  type SessionId,
  SLACK_CHANNEL_THREAD_TS,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  createPostgresCodeChannelStore,
  createPostgresHandoffLineReader,
} from "@werft-ai/db";
import { FOLLOW_UP_TEAM } from "@werft-ai/db/testing/follow-ups";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  CODE,
  CONSOLE,
  type CodeChannelHandoffs,
  codeChannelHandoffs,
  ORIGIN,
  type Posted,
} from "../testing/code-channel-handoffs.ts";
import { cutOffIn, hidingBy, receiverSessionOf } from "../testing/handoffs.ts";

const REQUEST = "Add up the third quarter's sales.";
const RESULT = "It came to 412.";
const TITLE = "The third quarter";
const HANDED = "I handed work to ";
const HELD = SLACK_NOTICE_MESSAGES.en.codeChannelHeld;
const HELD_IN_THREAD = SLACK_NOTICE_MESSAGES.en.codeChannelHeldInThread;
const MINUTE = 60_000;
const BOTH = ["U0ASKER", "U0BOT"];
const WITH_ANOTHER = [...BOTH, "U0ELSE"];

let c: CodeChannelHandoffs;
const world = async (
  origin: "public_channel" | "private_channel",
): Promise<CodeChannelHandoffs> => {
  c = await codeChannelHandoffs(await migratedPGlite(), origin);
  return c;
};
afterEach(() => c.close());

const ofKind = (posts: Posted[], kind: string) =>
  posts.filter((post) => post.kind === kind);
const linesOf = (posts: Posted[]) => ofKind(posts, "handoff_line");
const only = (posts: Posted[], kind = "handoff_line"): Posted => {
  const found = ofKind(posts, kind);
  expect(found).toHaveLength(1);
  return found[0] as Posted;
};
const holds = (post: unknown, text: string) =>
  JSON.stringify(post).includes(text);
const held = (posts: Posted[]) =>
  posts.filter(({ text }) => text === HELD || text === HELD_IN_THREAD);

/** Work moved to its code channel. */
async function moved() {
  const begun = await c.begun();
  await c.ends(begun.sessionId, "I will look.");
  await c.pass();
  return { ...begun, channel: await c.moved(begun.sessionId) };
}

/** That work, whose last turn, asked in the code channel, handed on. */
async function handedInCode() {
  const work = await moved();
  await c.writes(work.sessionId, CODE);
  return { ...work, id: await c.hands(work.sessionId) };
}

/** Its line as it stands, with what was said in it. */
async function standing() {
  const work = await handedInCode();
  const post = only(await c.pass());
  const line = only(await c.soon());
  expect(holds(line, REQUEST)).toBe(true);
  return { ...work, post, line };
}

const linkTo = (sessionId: SessionId) => `${CONSOLE}/sessions/${sessionId}`;

/** The post says the fixed words alone, and where to read the work. */
function saysNothing(post: Posted, sessionId: SessionId, text = HELD) {
  expect(post.text).toBe(text);
  expect(post.blocks).toEqual([]);
  expect(post.link).toStartWith(linkTo(sessionId));
}

describe("work of a private channel, everyone of its code channel in both", () => {
  test("the line shows what was said", async () => {
    await world("private_channel");
    await handedInCode();
    const posted = only(await c.pass());
    expect(posted).toMatchObject({
      channel: CODE,
      thread: SLACK_CHANNEL_THREAD_TS,
      edits: null,
    });
    const line = only(await c.soon());
    expect(holds(line, REQUEST)).toBe(true);
    expect(holds(line, TITLE)).toBe(true);
  });

  test("who asked opens on the web the session of the work handed on", async () => {
    await world("private_channel");
    const { sessionId, id } = await handedInCode();
    expect(await c.opens(sessionId)).toBe(true);
    expect(await c.opens(await receiverSessionOf(c.w.db, id))).toBe(true);
    await c.membersNow(CODE, ["U0MATE", "U0BOT"]);
    expect(await c.opens(await receiverSessionOf(c.w.db, id))).toBe(false);
  });

  test("a line stays as it is while no one else comes, and one who leaves takes nothing from it", async () => {
    await world("private_channel");
    await standing();
    expect(linesOf(await c.after(10 * MINUTE))).toEqual([]);
    await c.membersNow(ORIGIN, BOTH);
    expect(linesOf(await c.soon())).toEqual([]);
  });
});

describe("[보안] with someone in the code channel who is not in the private one", () => {
  test("no line goes up, and the turn's answer says so once", async () => {
    await world("private_channel");
    await c.membersNow(CODE, WITH_ANOTHER);
    const { sessionId } = await handedInCode();
    const before = await c.pass();
    expect(linesOf(before)).toEqual([]);
    expect(held(before)).toEqual([]);
    await c.ends(sessionId, "I asked the other agent.");
    const answered = await c.soon();
    expect(linesOf(answered)).toEqual([]);
    expect(answered).toHaveLength(1);
    saysNothing(answered[0] as Posted, sessionId);
    expect(answered[0]?.channel).toBe(CODE);

    // One held does not go because it may later on.
    await c.membersNow(CODE, BOTH);
    for (const wait of [MINUTE, 90 * MINUTE]) {
      expect(await c.after(wait)).toEqual([]);
    }
  });

  test("the channel is told once while answers are held, and again once one went up in between", async () => {
    await world("private_channel");
    const { sessionId } = await moved();
    const answers = async (text: string) => {
      await c.writes(sessionId, CODE);
      await c.ends(sessionId, text);
      return (await c.soon()).map((post) => post.text);
    };
    await c.membersNow(CODE, WITH_ANOTHER);
    expect(await answers("First.")).toEqual([HELD]);
    expect(await answers("Second.")).toEqual([]);
    await c.membersNow(CODE, BOTH);
    expect(await answers("Third.")).toEqual(["Third."]);
    await c.membersNow(CODE, WITH_ANOTHER);
    expect(await answers("Fourth.")).toEqual([HELD]);
  });

  test("a line that stands is left with nothing of the work, and comes back with the next that happens", async () => {
    await world("private_channel");
    const { sessionId, id, post } = await standing();
    await c.membersNow(CODE, WITH_ANOTHER);
    const line = only(await c.soon());
    expect(line.edits).toBe(post.edits ?? line.edits);
    saysNothing(line, sessionId);
    for (const gone of [HANDED, TITLE, REQUEST]) {
      expect(holds(line, gone)).toBe(false);
    }
    expect(await c.lines()).toMatchObject([{ shown: [] }]);
    expect(linesOf(await c.after(10 * MINUTE))).toEqual([]);

    // Nothing is edited because it may show again.
    await c.membersNow(CODE, BOTH);
    expect(linesOf(await c.after(10 * MINUTE))).toEqual([]);
    await c.comesBack(id);
    const back = only(await c.soon());
    expect(back.edits).toBe(line.edits);
    expect(holds(back, RESULT)).toBe(true);
  });

  test("what happens next shows nothing either", async () => {
    await world("private_channel");
    const { sessionId, id } = await standing();
    await c.membersNow(CODE, WITH_ANOTHER);
    await c.soon();
    await c.comesBack(id);
    saysNothing(only(await c.soon()), sessionId);
  });

  test("a line with no words in it is taken away too", async () => {
    await world("private_channel");
    await handedInCode();
    await c.pass();
    // Someone Werft knows nothing of is in both: no words, but who and how many.
    await c.membersNow(ORIGIN, WITH_ANOTHER);
    await c.membersNow(CODE, WITH_ANOTHER);
    const bare = only(await c.soon());
    expect(holds(bare, REQUEST)).toBe(false);
    expect(bare.text).toContain(HANDED);
    await c.membersNow(ORIGIN, BOTH);
    expect(only(await c.soon()).text).toBe(HELD);
  });

  test("one who leaves the private channel is one of them", async () => {
    await world("private_channel");
    const { sessionId } = await standing();
    await c.membersNow(ORIGIN, ["U0MATE", "U0BOT"]);
    saysNothing(only(await c.soon()), sessionId);
  });

  test("a line stands for nobody while Slack does not say who is there", async () => {
    await world("private_channel");
    await handedInCode();
    await c.membersNow(CODE, BOTH);
    c.slack.up = false;
    expect(linesOf(await c.pass())).toEqual([]);
    c.slack.up = true;
    expect(only(await c.after(MINUTE)).text).toContain(HANDED);
  });

  test("a press on the line shows it to who sees the work alone", async () => {
    await world("private_channel");
    await standing();
    const [line] = await c.lines();
    const { workspaceId, agentId } = c.w.world;
    const at = {
      id: line?.id as string,
      workspaceId,
      agentId,
      channelId: CODE,
    };
    const conversations = await c.sql<{ id: string }>(
      "SELECT id FROM conversations",
    );
    const { read } = createPostgresHandoffLineReader(c.w.db);
    const viewer = {
      userId: c.w.person.userId,
      apiKeyId: null,
      agentIds: [agentId, c.receiver],
    };
    const shown = await read(at, {
      ...viewer,
      privateChannels: conversations.map((conversation) => conversation.id),
    });
    expect(holds(shown, REQUEST)).toBe(true);
    expect(await read(at, { ...viewer, privateChannels: [] })).toBeNull();
  });
});

describe("where a line and what came back go", () => {
  const inOrigin = (threadTs: string) => ({
    channel: ORIGIN,
    thread: threadTs,
  });
  const inCode = { channel: CODE, thread: SLACK_CHANNEL_THREAD_TS };

  test("asked in the first thread after the move: there, however often it is handed on", async () => {
    await world("public_channel");
    const { sessionId, threadTs } = await moved();
    await c.writes(sessionId, ORIGIN);
    const first = await c.hands(sessionId);
    await c.ends(sessionId, "I asked.");
    const asked = await c.pass();
    expect(only(asked)).toMatchObject(inOrigin(threadTs));
    expect(only(asked, "reply")).toMatchObject(inOrigin(threadTs));

    // The turn that what came back woke hands on again.
    await c.comesBack(first);
    const second = await c.hands(sessionId, "The fourth quarter");
    await c.ends(sessionId, "One more.");
    const again = await c.soon();
    expect(linesOf(again).length).toBeGreaterThan(0);
    for (const post of [...linesOf(again), only(again, "reply")]) {
      expect(post).toMatchObject(inOrigin(threadTs));
    }
    await c.comesBack(second);
    await c.ends(sessionId, "Both are in.");
    const last = only(await c.soon(), "reply");
    expect(last).toMatchObject({
      ...inOrigin(threadTs),
      text: expect.stringContaining("Both are in."),
    });
  });

  test("a question of the other agent's, passed on to the person, is asked where they asked", async () => {
    await world("public_channel");
    const { sessionId, threadTs } = await moved();
    await c.writes(sessionId, ORIGIN);
    const id = await c.hands(sessionId);
    await c.ends(sessionId, "I asked.");
    await c.pass();
    await c.asks(id, "Gross or net?");
    await c.ends(sessionId, "Gross or net?");
    expect(only(await c.soon(), "reply")).toMatchObject(inOrigin(threadTs));
  });

  test("asked in the code channel: there", async () => {
    await world("public_channel");
    const { sessionId, id } = await handedInCode();
    await c.ends(sessionId, "I asked.");
    const asked = await c.pass();
    expect(only(asked)).toMatchObject(inCode);
    expect(only(asked, "reply")).toMatchObject(inCode);
    await c.comesBack(id);
    await c.ends(sessionId, "It is in.");
    const back = await c.soon();
    for (const post of linesOf(back)) expect(post).toMatchObject(inCode);
    expect(only(back, "reply")).toMatchObject(inCode);
  });

  test("handed on before the move: the line where it stands, the answer in the code channel", async () => {
    await world("public_channel");
    const { sessionId, threadTs } = await c.begun();
    const id = await c.hands(sessionId);
    await c.ends(sessionId, "I asked.");
    const post = only(await c.pass());
    expect(post).toMatchObject(inOrigin(threadTs));
    await c.soon();
    await c.moved(sessionId);
    await c.comesBack(id);
    await c.ends(sessionId, "It is in.");
    const back = await c.soon();
    const line = only(back);
    expect(line).toMatchObject(inOrigin(threadTs));
    expect(line.edits).not.toBeNull();
    expect(holds(line, RESULT)).toBe(true);
    expect(only(back, "reply")).toMatchObject(inCode);
  });

  test("asked in the first thread, and the code channel archived since: in that thread", async () => {
    await world("public_channel");
    const { sessionId, threadTs } = await moved();
    await c.writes(sessionId, ORIGIN);
    const id = await c.hands(sessionId);
    await c.ends(sessionId, "I asked.");
    await c.pass();
    await createPostgresCodeChannelStore(c.w.db).returnToThread(
      { appId: "A0FOLLOW", teamId: FOLLOW_UP_TEAM },
      CODE,
    );
    await c.comesBack(id);
    await c.ends(sessionId, "It is in.");
    const back = await c.soon();
    expect(only(back)).toMatchObject(inOrigin(threadTs));
    expect(only(back, "reply")).toMatchObject(inOrigin(threadTs));
  });

  test("[보안] in the first thread, a line is held by who is in the code channel as an answer is", async () => {
    await world("private_channel");
    const { sessionId, threadTs } = await moved();
    await c.writes(sessionId, ORIGIN);
    await c.hands(sessionId);
    await c.ends(sessionId, "I asked.");
    expect(only(await c.pass())).toMatchObject(inOrigin(threadTs));
    await c.membersNow(CODE, WITH_ANOTHER);
    const line = only(await c.soon());
    expect(line).toMatchObject(inOrigin(threadTs));
    saysNothing(line, sessionId, HELD_IN_THREAD);
  });

  test("[보안] in the first thread, a line shows what was said only while everyone there is in the code channel too", async () => {
    await world("private_channel");
    await c.w.linkedPerson("U0MATE");
    const { sessionId } = await moved();
    await c.writes(sessionId, ORIGIN);
    const id = await c.hands(sessionId);
    await c.pass();
    const line = only(await c.soon());
    expect(line.text).toContain(HANDED);
    expect(holds(line, REQUEST)).toBe(false);
    await c.membersNow(CODE, [...BOTH, "U0MATE"]);
    await c.comesBack(id);
    expect(holds(only(await c.soon()), REQUEST)).toBe(true);
  });

  test("work of a public channel is judged by no code channel's rule in the code channel", async () => {
    await world("public_channel");
    await c.membersNow(CODE, WITH_ANOTHER);
    await handedInCode();
    expect(only(await c.pass()).text).toContain(HANDED);
    expect(only(await c.soon()).text).toContain(HANDED);
  });
});

describe("[보안] what comes back to a thread's session goes by who reads its channel then", () => {
  const giverTurns = (sessionId: SessionId) =>
    c.sql<{ status: string; message: string }>(
      "SELECT status, message FROM turns WHERE session_id = $1 ORDER BY sequence",
      sessionId,
    );
  const bound = (shared: boolean, heard: boolean) =>
    c.sql(
      `UPDATE surface_bindings SET external_shared = $1,
         external_shared_at = CASE WHEN $2 THEN now() END`,
      shared,
      heard,
    );
  /** Work the thread's session handed on, its own turn answered. */
  async function handed() {
    await world("public_channel");
    const { sessionId, threadTs } = await c.begun();
    const id = await c.hands(sessionId);
    await c.ends(sessionId, "I asked.");
    expect(only(await c.pass()).thread).toBe(threadTs);
    return { sessionId, threadTs, id };
  }
  /** The giver answers with what it was told, if a turn of it was woken. */
  async function answers(sessionId: SessionId) {
    const last = (await giverTurns(sessionId)).at(-1);
    if (last?.status === "queued") await c.ends(sessionId, last.message);
    return c.after(MINUTE);
  }
  /** A pass of the api once `ms` went by since it came back. */
  async function later(ms: number) {
    await c.sql(
      `UPDATE agent_handoffs SET look_again_at = NULL,
         ended_at = ended_at - $1 * interval '1 millisecond'`,
      ms,
    );
    await c.apiPass();
  }

  test("the company alone: the session is told, and answers in its thread", async () => {
    const { sessionId, threadTs, id } = await handed();
    await c.comesBack(id);
    const reply = only(await answers(sessionId), "reply");
    expect(reply).toMatchObject({ channel: ORIGIN, thread: threadTs });
    expect(holds(reply, RESULT)).toBe(true);
  });

  test("shared since: the session is not told, then or later, and its thread has nothing of it", async () => {
    const { sessionId, id } = await handed();
    await bound(true, true);
    await c.comesBack(id);
    expect(await giverTurns(sessionId)).toHaveLength(1);
    expect(ofKind(await answers(sessionId), "reply")).toEqual([]);
    await bound(false, true);
    await later(MINUTE);
    expect(await giverTurns(sessionId)).toHaveLength(1);
  });

  test("Slack is asked as it comes back", async () => {
    const { sessionId, id } = await handed();
    c.slack.heard = () => bound(true, true);
    await c.comesBack(id);
    expect(await giverTurns(sessionId)).toHaveLength(1);
  });

  test("a question back is not told either, and the work ends", async () => {
    const { sessionId, id } = await handed();
    await bound(true, true);
    await c.asks(id, "Gross or net?");
    expect(await giverTurns(sessionId)).toHaveLength(1);
    expect(await c.sql("SELECT state, end_reason FROM agent_handoffs")).toEqual(
      [{ state: "ended", end_reason: "giver_stopped" }],
    );
  });

  test("not known: the session is told once it is, and no more past an hour", async () => {
    const { sessionId, id } = await handed();
    await bound(false, false);
    await c.comesBack(id);
    await later(MINUTE);
    expect(await giverTurns(sessionId)).toHaveLength(1);
    await bound(false, true);
    await later(MINUTE);
    expect(await giverTurns(sessionId)).toHaveLength(2);

    await c.ends(sessionId, "It is in.");
    await c.writes(sessionId, ORIGIN);
    const second = await c.hands(sessionId);
    await c.ends(sessionId, "I asked again.");
    await bound(false, false);
    await c.comesBack(second);
    await later(61 * MINUTE);
    await bound(false, true);
    await later(MINUTE);
    expect(await giverTurns(sessionId)).toHaveLength(3);
  });

  /** Told while the company alone read there; a later turn asks again. */
  async function told() {
    const work = await handed();
    await c.comesBack(work.id);
    await c.ends(work.sessionId, "It is in.");
    await c.writes(work.sessionId, ORIGIN);
    return work;
  }

  test("a later turn reads it again where the company alone reads", async () => {
    const { sessionId, id } = await told();
    expect(await c.reads(sessionId, id)).toContain(RESULT);
  });

  // An invitation another organization has yet to take is kept as shared.
  test.each([
    ["shared or invited", true, true],
    ["not known", false, false],
  ])(
    "%s: a later turn reads that it is done, and why its words are left out",
    async (_name, shared, heard) => {
      const { sessionId, id } = await told();
      await bound(shared, heard);
      const text = await c.reads(sessionId, id);
      expect(text).toContain(TITLE);
      expect(text).toContain("It did the work.");
      expect(text).toContain("another organization may read the channel");
      expect(text).not.toContain(RESULT);
      expect(await c.reads(sessionId)).toContain(id);
    },
  );

  test("Slack is asked as a later turn reads it", async () => {
    const { sessionId, id } = await told();
    c.slack.heard = () => bound(true, true);
    expect(await c.reads(sessionId, id)).not.toContain(RESULT);
  });

  test("what never came back there is not read there either", async () => {
    const { sessionId, id } = await handed();
    await bound(true, true);
    await c.comesBack(id);
    await c.writes(sessionId, ORIGIN);
    const text = await c.reads(sessionId, id);
    expect(text).toContain("another organization may read the channel");
    expect(text).not.toContain(RESULT);
  });

  describe("work that was cut off midway", () => {
    const TOOL = "create_issue";
    async function cutOff(id: HandoffId) {
      await cutOffIn(c.w.db, await receiverSessionOf(c.w.db, id), TOOL);
      await c.apiPass();
    }

    test("the company alone: the session is told, and by what tool", async () => {
      const { sessionId, id } = await handed();
      await cutOff(id);
      const last = (await giverTurns(sessionId)).at(-1);
      expect(last?.message).toContain("cut off midway");
      expect(last?.message).toContain(TOOL);
      expect(await c.reads(sessionId)).toContain(TOOL);
    });

    test.each([
      ["shared or invited", true, true],
      ["not known", false, false],
    ])(
      "%s: the session is not told, and reads of it without the tool",
      async (_name, shared, heard) => {
        const { sessionId, id } = await handed();
        await bound(shared, heard);
        await cutOff(id);
        expect(await giverTurns(sessionId)).toHaveLength(1);
        await c.writes(sessionId, ORIGIN);
        for (const text of [
          await c.reads(sessionId),
          await c.reads(sessionId, id),
        ]) {
          expect(text).toContain("cut off midway");
          expect(text).not.toContain(TOOL);
        }
      },
    );
  });
});

test("[보안] a pull request is linked in the code channel only while everyone there may read the work", async () => {
  await world("public_channel");
  const { sessionId } = await moved();
  const url = "https://github.com/acme/app/pull/7";
  await c.sql(
    `INSERT INTO session_outcomes (id, owner_id, session_id, type, url, state,
       state_changed_at)
     VALUES (gen_random_uuid(), $1, $2, 'github_pull_request', $3, 'open', now())`,
    c.w.world.workspaceId,
    sessionId,
    url,
  );
  const linked = async () => {
    await c.channels();
    return (await c.after(MINUTE)).filter((post) => holds(post, url));
  };
  // One Slack says nothing of, and a guest.
  for (const other of ["U0UNKNOWN", "U0GUEST"]) {
    await c.membersNow(CODE, [...BOTH, other]);
    expect(await linked()).toEqual([]);
  }
  await c.membersNow(CODE, [...BOTH, "U0MATE"]);
  expect(await linked()).toMatchObject([{ channel: CODE }]);
});

describe("before the code channel is archived", () => {
  /** The work over, and its thread told so. */
  async function ended() {
    const work = await standing();
    await c.ends(work.sessionId, "It is done.");
    await c.soon();
    await c.closes(work.sessionId);
    await c.channels();
    await c.pass();
    return work;
  }

  test("its line is edited one last time, and judged so", async () => {
    await world("private_channel");
    const { sessionId } = await ended();
    await c.channels();
    expect(c.slack.archived).toEqual([]);
    await c.membersNow(CODE, WITH_ANOTHER);
    saysNothing(only(await c.after(MINUTE)), sessionId);
    await c.channels();
    expect(c.slack.archived).toHaveLength(1);
    expect(linesOf(await c.soon())).toEqual([]);
  });

  test("an edit that fails holds nothing back", async () => {
    await world("private_channel");
    await ended();
    await c.channels();
    c.slack.edits = false;
    expect(linesOf(await c.after(MINUTE))).toEqual([]);
    await c.channels();
    expect(c.slack.archived).toHaveLength(1);
  });

  test("an edit that never goes holds it back no longer than a few minutes", async () => {
    await world("private_channel");
    await ended();
    await c.channels();
    await c.channels();
    expect(c.slack.archived).toEqual([]);
    await c.sql(
      `UPDATE slack_outbox SET created_at = created_at - interval '6 minutes'
       WHERE kind = 'handoff_line' AND status = 'pending'`,
    );
    await c.sql(
      "UPDATE code_channels SET ended_at = ended_at - interval '7 minutes'",
    );
    await c.channels();
    expect(c.slack.archived).toHaveLength(1);
  });
});

test("a line in the code channel of work an owner hid is left as it is", async () => {
  await world("private_channel");
  const { sessionId } = await standing();
  const { hide, restore } = hidingBy(c.w.db, c.w.world.workspaceId, c.w.admin);
  const hiddenId = await hide(sessionId);
  await c.apiPass();
  const looks = async () => (await c.lines()).map(({ version }) => version);
  const before = await looks();
  expect(linesOf(await c.after(120 * MINUTE))).toEqual([]);
  expect(await looks()).toEqual(before);
  await restore(hiddenId);
  expect(only(await c.after(120 * MINUTE)).channel).toBe(CODE);
});
