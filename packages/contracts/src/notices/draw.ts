import type { UserLocale } from "../access-control/auth.ts";
import type {
  ListedNoticeView,
  NoticeIcon,
  NoticePerson,
  NoticeText,
  NoticeValue,
  NoticeView,
} from "./definition.ts";

/** A piece of one line; each place draws a person, a time and a channel its own way. */
export type NoticePart =
  | { text: string }
  | { person: { user: string | null; name: string; off: boolean } }
  | { at: string; day: boolean }
  | { channel: string };

/** One notice in one language, for any place to draw. */
export type DrawnNotice = {
  title: NoticePart[];
  lines: { label: string; value: NoticePart[] }[];
  note: string | null;
  more: { title: string; note: string }[];
  links: { label: string; url: string }[];
  open: { label: string; path: string } | null;
  ref: string | null;
};
/** What a row of the list shows, beside the notice itself. */
export type DrawnNoticeRow = {
  icon: NoticeIcon;
  short: string;
  who: NoticePart[];
  fact: NoticePart[];
  todo: string | null;
};

const personPart = (person: NoticePerson): NoticePart => ({
  person: {
    user: person.user,
    name: person.name ?? "",
    off: person.off === true,
  },
});

const isText = (value: NoticeValue): value is NoticeText => "ko" in value;

/** The pieces of a value; none where the reader may not see what it names. */
function parts(value: NoticeValue, locale: UserLocale): NoticePart[] {
  if (isText(value)) return [{ text: value[locale] }];
  if ("user" in value) return [personPart(value)];
  if ("agent" in value) return value.name ? [{ text: value.name }] : [];
  if ("channel" in value) return [{ channel: value.channel }];
  const time: NoticePart = { at: value.at, day: value.day === true };
  if (value.said === undefined) return [time];
  return slots(value.said[locale], { at: time });
}

/** The text with each `{name}` that has a piece replaced by it. */
const slots = (
  text: string,
  pieces: Readonly<Record<string, NoticePart>>,
): NoticePart[] =>
  text
    .split(/(\{\w+\})/)
    .filter((piece) => piece !== "")
    .map((piece) => pieces[piece.slice(1, -1)] ?? { text: piece });

export function drawNoticeView(
  view: NoticeView,
  locale: UserLocale,
): DrawnNotice {
  const people = Object.fromEntries(
    Object.entries(view.people ?? {}).map(([name, person]) => [
      name,
      personPart(person),
    ]),
  );
  return {
    title: slots(view.title[locale], people),
    lines: view.lines.flatMap(([label, value]) => {
      const drawn = parts(value, locale);
      return drawn.length === 0 ? [] : [{ label: label[locale], value: drawn }];
    }),
    note: view.note?.[locale] ?? null,
    more: (view.more ?? []).map(({ title, note }) => ({
      title: title[locale],
      note: note[locale],
    })),
    links: (view.links ?? []).map(({ label, url }) => ({
      label: label[locale],
      url,
    })),
    open: view.open && { label: view.open.label[locale], path: view.open.path },
    ref: view.ref ?? null,
  };
}

/**
 * The notice as lines of text, for a place that draws nothing else: what it
 * opens and links is left out. `said` writes one piece as that place has it.
 */
export function noticeText(
  { title, lines, note, more }: DrawnNotice,
  said: (part: NoticePart) => string,
): string {
  const all = (pieces: readonly NoticePart[]) => pieces.map(said).join("");
  const plain = (text: string) => said({ text });
  return [
    all(title),
    ...lines.map(({ label, value }) => `${plain(label)}: ${all(value)}`),
    ...(note === null ? [] : [plain(note)]),
    ...more.flatMap((one) => [plain(one.title), plain(one.note)]),
  ].join("\n");
}

export const drawNoticeRow = (
  { icon, row }: ListedNoticeView,
  locale: UserLocale,
): DrawnNoticeRow => ({
  icon,
  short: row.short[locale],
  who: row.who === null ? [] : parts(row.who, locale),
  fact: parts(row.fact, locale),
  todo: row.todo?.[locale] ?? null,
});
