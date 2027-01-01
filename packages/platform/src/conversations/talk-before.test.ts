import { expect, test } from "bun:test";
import type { EarlierWork } from "./earlier-work.ts";
import type { TalkMessage } from "./ports/talk-fold-store.ts";
import type { SourceKey } from "./source-sets.ts";
import {
  type TalkedBefore,
  talkedBefore,
  toldTalkBefore,
} from "./talk-before.ts";
import { THREAD_SOURCES } from "./talk-told.ts";

// What is read of the talk and of its threads is in
// packages/db/src/surface/earlier-work.test.ts.

const posts = (count: number): SourceKey[] =>
  Array.from({ length: count }, (_, at) => ({
    inputId: null,
    place: { teamId: "T1", channelId: "D1", ts: `1.${at}` },
  }));

const WORK: EarlierWork = {
  sessionId: "session" as EarlierWork["sessionId"],
  title: null,
  result: "made it",
  at: new Date(0),
  sources: [],
  asked: [],
  folders: [],
  noOtherMemory: true,
  staysPrivate: false,
  closedToGuests: null,
  foundBySearch: null,
  files: [],
};

const told = (
  over: Partial<EarlierWork>,
  {
    team = false,
    open = true,
    reads = true,
    talk = { text: "what was said", sources: [], posts: [], said: [] },
  }: {
    team?: boolean;
    open?: boolean;
    /** Whether it reads the memory the work is made of. */
    reads?: boolean;
    talk?: TalkedBefore;
  } = {},
) => {
  const said = async () => talk;
  return toldTalkBefore(
    {
      talkBefore: said,
      ownWordsBefore: said,
      earlier: {
        earlierWork: async () => [{ ...WORK, ...over }],
        readsFolders: async () => reads,
        addFile: async () => {},
      },
      carriedAuthors: async () => [],
    } as unknown as Parameters<typeof toldTalkBefore>[0],
    {
      reads: { open, elsewhere: false, channels: [], found: null },
      sources: null,
      staysPrivate: false,
      team,
      fileCount: 0,
    } as unknown as Parameters<typeof toldTalkBefore>[1],
  );
};

test("[보안] a team's thread is given nothing of a talk that may not be told, its people's own words neither", async () => {
  expect((await told({}, { team: true })).talkBefore?.text).toBe(
    "what was said",
  );
  const closed = await told({}, { team: true, open: false });
  expect(closed.talkBefore).toBeUndefined();
});

test("[보안] a thread told of work that stays its person's stays so itself", async () => {
  expect((await told({})).staysPrivate).toBe(false);
  expect((await told({ staysPrivate: true })).staysPrivate).toBe(true);
});

test("[보안] work that came from more than a thread starts with is not told", async () => {
  const before = async (count: number) =>
    (await told({ sources: posts(count) })).talkBefore;
  expect((await before(THREAD_SOURCES))?.earlier?.[0]?.text).toContain(
    "made it",
  );
  expect(await before(THREAD_SOURCES + 1)).not.toHaveProperty("earlier");
  expect(JSON.stringify(await before(THREAD_SOURCES + 1))).not.toContain(
    "made it",
  );
});

const MISSING = "some of those answers could not be given to you";
const WORK_MISSING =
  "the result of some of that work, with its files, could not be given to you";

test("[보안] a thread is told that the result of earlier work is missing, what to say of it and to ask for the file, and nothing of the work", async () => {
  expect((await told({})).talkBefore?.text).not.toContain(WORK_MISSING);
  const mine = { title: "the launch", result: "in ten days", folders: ["f"] };
  for (const untold of [
    await told({ ...mine, noOtherMemory: false }, { open: false }),
    await told({ ...mine, staysPrivate: true }, { open: false }),
    await told(
      { ...mine, closedToGuests: { channels: null } },
      { open: false },
    ),
    await told(mine, { reads: false }),
    await told({ ...mine, sources: posts(THREAD_SOURCES + 1) }),
    await told({ result: null } as never),
  ]) {
    const { talkBefore } = untold;
    expect(talkBefore?.text).toContain("what was said");
    expect(talkBefore?.text).toContain(WORK_MISSING);
    expect(talkBefore?.text).toContain("do not guess what it was");
    expect(talkBefore?.text).toContain(
      "ask them to upload the file here again",
    );
    expect(talkBefore?.text).toContain("say that you do not know");
    expect(JSON.stringify(talkBefore)).not.toMatch(/the launch|in ten days/);
    expect(untold.fileIds).toEqual([]);
    expect(untold.staysPrivate).toBe(false);
  }
});

test("[보안] a team's thread is told of no one's earlier work, missing or not", async () => {
  const { talkBefore } = await told({ result: null } as never, { team: true });
  expect(talkBefore?.text).toBe("what was said");
});

const message = (
  over: Partial<TalkMessage>,
  answer: { text: string; elsewhere: boolean; sources?: SourceKey[] } | null,
): TalkMessage => ({
  id: "input" as TalkMessage["id"],
  at: new Date(0),
  said: "a table, please",
  post: null,
  threadTs: null,
  web: true,
  threads: [],
  answer: answer && {
    posts: [],
    sources: [],
    held: { sources: [], notes: false },
    ...answer,
  },
  ...over,
});

const TABLE = { text: "the table", elsewhere: false };

test("a thread is given what was answered before it, and is told of no answer missing", () => {
  const text = talkedBefore([message({}, TABLE)], "dm")?.text;
  expect(text).toContain("you: the table");
  expect(text).not.toContain(MISSING);
  expect(talkedBefore([message({}, null)], "dm")?.text).not.toContain(MISSING);
  expect(talkedBefore([message({}, null)], "dm", true)?.text).not.toContain(
    MISSING,
  );
  expect(talkedBefore([], "dm", true)).toBeNull();
});

test.each([
  ["its turn held what may not be told", [message({}, TABLE)], true],
  [
    "it was made from another channel",
    [message({}, { ...TABLE, elsewhere: true })],
    false,
  ],
  [
    "it came from too much to name",
    [message({ answerUntold: true }, null)],
    false,
  ],
  [
    "the person's words are not kept either",
    [message({ said: null }, TABLE)],
    true,
  ],
  [
    "the talk came from too much to name",
    [message({}, { ...TABLE, sources: posts(300) })],
    false,
  ],
] as const)(
  "[보안] an answer left out as %s is said to be missing, with none of its words",
  (_why, messages, ownWords) => {
    const text = talkedBefore(messages, "dm", ownWords)?.text;
    expect(text).toContain(MISSING);
    expect(text).not.toContain("the table");
  },
);

test("[보안] of a talk that came from more than a thread starts with, a thread is told that answers are missing alone", async () => {
  const before = async (answered: boolean, text = "what was said") =>
    (
      await told(
        { sources: posts(THREAD_SOURCES + 1) },
        {
          talk: {
            text,
            sources: posts(THREAD_SOURCES + 1),
            posts: posts(1),
            said: answered ? [{ sources: [], notes: false }] : [],
          },
        },
      )
    ).talkBefore;
  const missing = await before(true);
  expect(missing?.text).toContain(MISSING);
  expect(missing?.text).not.toContain("what was said");
  expect(missing?.direct).toEqual([]);
  // With no answer among it, the work of its threads alone is.
  const alone = await before(false);
  expect(alone?.text).toStartWith("You had also worked for the person");
  expect(alone?.text).not.toMatch(/what was said|made it/);
  expect(alone?.text).not.toContain(MISSING);
  // It is known to hold nothing of any memory.
  expect(alone).toMatchObject({ direct: [], folders: [] });
  const own = talkedBefore([message({}, TABLE)], "dm", true)?.text;
  expect((await before(false, own))?.text).toStartWith("You had answered");
});

test("[보안] a thread that hears answers of the talk is known to have heard it up to the last of them, and one that hears none is not", async () => {
  const message = (minute: number, answer: boolean) =>
    ({
      at: new Date(Date.UTC(2026, 0, 1, 9, minute)),
      said: "a word",
      post: null,
      answer: answer
        ? {
            at: new Date(Date.UTC(2026, 0, 1, 10, minute)),
            text: "an answer",
            sources: [],
            posts: [],
            elsewhere: false,
            held: { sources: [], notes: false },
          }
        : null,
    }) as unknown as TalkMessage;
  const heard = async (messages: TalkMessage[], ownWords = false) => {
    const talk = talkedBefore(messages, "dm", ownWords);
    if (talk === null) throw new Error("no talk");
    return (await told({}, { talk })).talkBefore?.heard_until;
  };
  const both = [message(2, true), message(1, true), message(3, false)];
  expect(await heard(both)).toBe("2026-01-01T10:02:00.000Z");
  expect(await heard(both, true)).toBeUndefined();
  expect(await heard([message(3, false)])).toBeUndefined();
});
