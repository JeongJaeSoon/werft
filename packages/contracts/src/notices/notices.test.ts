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
  type NoticeAddress,
  type NoticeKind,
  type NoticePart,
  noticeBand,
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
      const notice = { kind, facts: noting(facts, read) } as Notice;
      wordsOf(notice, "ko");
      noticeBand(notice);
    }
    for (const key of given) if (!read.has(key)) unread.push(`${kind}.${key}`);
  }
  expect(unread).toEqual([]);
});

/** Reasons that are Werft's own words, by the value. */
const OWN_REASONS = new Set(["requested", "written"]);
/** What anybody typed, by the fact it is in; an id, a state or a time is not. */
const TYPED = new Set([
  ...["name", "title", "mail", "method", "team", "repository", "reason"],
  ...["from", "version", "addresses"],
]);
/** The facts with each typed text in `names` put in another's place. */
function renamed(
  value: unknown,
  names: (was: string) => string,
  key = "",
): unknown {
  if (typeof value === "string") {
    return TYPED.has(key) && !OWN_REASONS.has(value) ? names(value) : value;
  }
  if (Array.isArray(value)) return value.map((one) => renamed(one, names, key));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([at, one]) => [at, renamed(one, names, at)]),
  );
}

test("what anybody typed is said as it was typed, whatever its letters", () => {
  // Every name a title has a place for, and those any object answers to.
  const places = new Set(["constructor", "toString", "__proto__"]);
  for (const { notice } of everyNotice()) {
    const { title } = NOTICES[notice.kind].view(notice.facts as never);
    for (const [, name] of title.en.matchAll(/\{(\w+)\}/g)) {
      places.add(name as string);
    }
  }
  expect(places.size).toBeGreaterThan(5);
  for (const { state, notice } of everyNotice()) {
    for (const locale of USER_LOCALE_VALUES) {
      const said = (names: (was: string) => string) =>
        wordsOf(
          { kind: notice.kind, facts: renamed(notice.facts, names) } as Notice,
          locale,
        ).words;
      const plain = said((was) => `⟦${was}⟧`);
      for (const place of places) {
        const hostile = (was: string) => `{${place}}$&${was}{${place}}`;
        expect([state, ...said(hostile)]).toEqual([
          state,
          ...plain.map((word) =>
            word.replace(/⟦(.*?)⟧/g, (_, was) => hostile(was)),
          ),
        ]);
        // Nothing but the place's name: a title alone, as a list says it once.
        const alone = `{${place}}`;
        expect([state, said(() => alone)[0]]).toEqual([
          state,
          plain[0]?.replace(/⟦.*?⟧/g, () => alone),
        ]);
      }
    }
  }
});

test("the line above every screen tells of the primary owner's role only as it is now", () => {
  const { handed, handed_with_deletions, first } =
    NOTICE_SAMPLES.primary_owner_received;
  const band = (facts: typeof handed) =>
    facts && noticeBand({ kind: "primary_owner_received", facts });
  expect([band(handed_with_deletions), band(handed), band(first)]).toEqual([
    "rest",
    null,
    null,
  ]);
  const { self, operator, back } = NOTICE_SAMPLES.primary_owner_given;
  const given = (facts: typeof self) =>
    facts && noticeBand({ kind: "primary_owner_given", facts });
  expect([given(self), given(operator), given(back)]).toEqual([
    "first",
    "first",
    null,
  ]);
});

test("of memory with lines that look like a secret it says which file and lines, each with its page", () => {
  const { several } = NOTICE_SAMPLES.memory_secrets_found;
  if (several === undefined) throw new Error("no sample");
  const notice = { kind: "memory_secrets_found", facts: several } as const;
  const { more, note, open } = drawNotice(notice, "ko");
  expect(more.map(({ title, note }) => `${title} | ${note}`)).toEqual([
    "deploy.md | 배포 지기 · 플랫폼 팀 · 3번째 줄",
    "이름이나 설명에 있는 파일 | 배포 지기 · #운영 · 1번째 줄, 2번째 줄, 3번째 줄, 4번째 줄, 5번째 줄 …",
    "deploy.md | 배포 지기 · 나와의 개인 대화 · 7번째 줄, 9번째 줄",
    "deploy.md | 배포 지기 · 모두 · 3번째 줄",
    "deploy.md | 배포 지기 · 비공개 채널 · 3번째 줄",
    "deploy.md | 정산 도우미 · 미분류 기억 · 3번째 줄",
  ]);
  const [team, , person] = more;
  const agent = several.files[0]?.agent.agent;
  const document = several.files[0]?.document;
  expect(team?.open).toEqual({
    label: "파일 열기",
    path: `/agents/${agent}?tab=memory&file=${document}`,
  });
  expect(person?.open?.path).toBe(`/dm/${agent}?panel=1&file=${document}`);
  expect(note).toContain("그 밖에 2개 파일도");
  expect(open).toBeNull();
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
  const many = Array.from({ length: 12 }, (_, at) => ({
    holder: `${at}`,
    mail: `p${at}@acme.test`,
  }));
  const nobody = Object.fromEntries(
    Object.entries(sample).filter(([, value]) => Array.isArray(value)),
  );
  for (const key of Object.keys(nobody)) nobody[key] = [];
  const said = (stuck: NoticeAddress[]) =>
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
    // A line of the talk it is posted in, or what came of a press in it, not
    // a notice to a person.
    .filter(
      (name) =>
        ![
          "routineDraftsDeleted",
          "account.checking",
          "account.not_posted",
        ].includes(name),
    );
  expect(inDm.filter((name) => !old.includes(name))).toEqual([]);
});
