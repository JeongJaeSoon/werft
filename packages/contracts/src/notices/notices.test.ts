import { describe, expect, test } from "bun:test";
import { USER_LOCALE_VALUES } from "../access-control/auth.ts";
import { SLACK_NOTICE_KINDS } from "../domain/slack-notice-kinds.ts";
import {
  drawListedNotice,
  drawNotice,
  LISTED_NOTICE_KINDS,
  type ListedNotice,
  NOTICES,
  type Notice,
  type NoticeKind,
  type NoticePart,
} from "./index.ts";
import { everyNotice, NOTICE_SAMPLES } from "./samples.ts";

const textOf = (parts: readonly NoticePart[]) =>
  parts
    .map((part) =>
      "text" in part
        ? part.text
        : "person" in part
          ? part.person.name
          : "at" in part
            ? part.at
            : part.channel,
    )
    .join("");

const isListed = (notice: Notice): notice is ListedNotice =>
  (LISTED_NOTICE_KINDS as readonly string[]).includes(notice.kind);

/** Every word one notice shows anywhere, in one language. */
function wordsOf(notice: Notice, locale: (typeof USER_LOCALE_VALUES)[number]) {
  const drawn = drawNotice(notice, locale);
  const row = isListed(notice) ? drawListedNotice(notice, locale).row : null;
  return {
    drawn,
    row,
    words: [
      textOf(drawn.title),
      ...drawn.lines.flatMap(({ label, value }) => [label, textOf(value)]),
      ...(drawn.note === null ? [] : [drawn.note]),
      ...drawn.more.flatMap(({ title, note }) => [title, note]),
      ...drawn.links.map(({ label }) => label),
      ...(drawn.open === null ? [] : [drawn.open.label]),
      // No fact where it is the name of an agent its reader may not see.
      ...(row === null
        ? []
        : [row.short, ...(row.fact.length === 0 ? [] : [textOf(row.fact)])]),
      ...(row?.todo ? [row.todo] : []),
    ],
  };
}

describe("every notice in every state", () => {
  for (const { state, notice } of everyNotice()) {
    for (const locale of USER_LOCALE_VALUES) {
      test(`${notice.kind} ${state} ${locale}`, () => {
        const { drawn, words } = wordsOf(notice, locale);
        for (const word of words) {
          expect(word.trim()).not.toBe("");
          // A slot nobody filled, or a fact that was never given.
          expect(word).not.toMatch(/\{\w+\}|undefined|null|\[object/);
        }
        if (drawn.open !== null) expect(drawn.open.path).toMatch(/^\//);
        // Each language is its own: none was copied from the Korean one.
        if (locale !== "ko") {
          expect(words[0]).not.toBe(wordsOf(notice, "ko").words[0]);
        }
      });
    }
  }
});

/** The facts with every one that is read noted, by its path. */
function noting<T extends object>(facts: T, read: Set<string>, at = ""): T {
  return new Proxy(facts, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof key !== "string" || Array.isArray(target)) return value;
      read.add(`${at}${key}`);
      return typeof value === "object" && value !== null
        ? noting(value, read, `${at}${key}.`)
        : value;
    },
  });
}

test("a notice says something of each of its facts", () => {
  const unread: string[] = [];
  for (const kind of Object.keys(NOTICE_SAMPLES) as NoticeKind[]) {
    const read = new Set<string>();
    const given = new Set<string>();
    for (const facts of Object.values(NOTICE_SAMPLES[kind])) {
      for (const key of Object.keys(facts)) given.add(key);
      wordsOf({ kind, facts: noting(facts, read) } as Notice, "ko");
    }
    for (const key of given) if (!read.has(key)) unread.push(`${kind}.${key}`);
  }
  expect(unread).toEqual([]);
});

test("nothing that only some readers may see is said to the others", () => {
  for (const { notice } of everyNotice()) {
    const facts = notice.facts as { session?: { title: string | null } };
    const title = facts.session?.title;
    const said = wordsOf(notice, "ko").words.join("\n");
    const mayName =
      notice.kind === "approval_waiting" || notice.kind === "session_ended";
    if (title) expect(said.includes(title)).toBe(mayName);
  }
});

test("a sign-in provider's notice names ten and counts the rest, and never tells who cannot sign in to do it", () => {
  const [sample] = Object.values(NOTICE_SAMPLES.company_accounts_off);
  if (sample === undefined) throw new Error("no sample");
  const many = Array.from({ length: 12 }, (_, at) => `p${at}@acme.test`);
  const nobody = Object.fromEntries(
    Object.entries(sample).filter(([, value]) => Array.isArray(value)),
  );
  for (const key of Object.keys(nobody)) nobody[key] = [];
  const said = (stuck: string[]) =>
    wordsOf(
      {
        kind: "company_accounts_off",
        facts: { ...sample, ...nobody, unlinked: many, stuck },
      },
      "en",
    ).words.join("\n");
  const toConnect = "they link it again by logging in and connecting";
  expect(said([])).toContain("p9@acme.test and 2 more");
  expect(said([])).toContain(toConnect);
  expect(said(many)).not.toContain(toConnect);
  expect(said(many)).toContain("they have no other way to log in");
});

test("a long title of a session is shortened", () => {
  const { waiting } = NOTICE_SAMPLES.approval_waiting;
  if (waiting?.state !== "waiting") throw new Error("no sample");
  const { drawn } = wordsOf(
    {
      kind: "approval_waiting",
      facts: {
        ...waiting,
        session: { ...waiting.session, title: `가\n${"나".repeat(200)}` },
      },
    },
    "ko",
  );
  const line = textOf(drawn.lines[0]?.value ?? []);
  expect([...line]).toHaveLength(80);
  expect(line.startsWith("가 나")).toBe(true);
  expect(line.endsWith("…")).toBe(true);
});

test("each name a notice had before is in exactly one definition", () => {
  const old = Object.values(NOTICES).flatMap(
    (definition): readonly string[] => definition.old,
  );
  expect(new Set(old).size).toBe(old.length);
  const inDm = Object.entries(SLACK_NOTICE_KINDS)
    .filter(([, kind]) => "to" in kind && kind.to === "dm")
    .map(([name]) => name)
    // A line of the talk it is posted in, not a notice to a person.
    .filter((name) => name !== "routineDraftsDeleted");
  expect(inDm.filter((name) => !old.includes(name))).toEqual([]);
});
