import { expect, test } from "bun:test";
import type { EarlierWork } from "./earlier-work.ts";
import type { SourceKey } from "./source-sets.ts";
import { toldTalkBefore } from "./talk-before.ts";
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
  { team = false, open = true } = {},
) => {
  const said = async () => ({
    text: "what was said",
    sources: [],
    posts: [],
    said: [],
  });
  return toldTalkBefore(
    {
      talkBefore: said,
      ownWordsBefore: said,
      earlier: {
        earlierWork: async () => [{ ...WORK, ...over }],
        readsFolders: async () => true,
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
