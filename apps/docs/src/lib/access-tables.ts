import {
  type AccessCase,
  OUTGOING,
  OVERLAPS,
  PLACES,
  type Place,
} from "./access-by-place.ts";
import { ACCESS_WORDS } from "./access-words.ts";
import type { Locale } from "./i18n";

const row = (cells: readonly string[]) => `| ${cells.join(" | ")} |`;
const table = (heads: readonly string[], rows: readonly string[][]) =>
  [heads, heads.map(() => "---"), ...rows].map(row).join("\n");

const TABLES = {
  places(lang: Locale) {
    const words = ACCESS_WORDS[lang];
    const listed = (names: readonly string[], between = words.comma) =>
      names.join(between) || words.none;
    return table(
      words.heads.places,
      (Object.keys(PLACES) as Place[]).flatMap((place) => {
        const { name, cases } = words.places[place];
        return Object.entries<AccessCase>(PLACES[place]).map(
          ([when, answer]) => [
            `**${name}**<br />${(cases as Record<string, string>)[when]}`,
            listed(
              answer.connections.map((one) => words.connections[one]),
              " → ",
            ),
            listed(answer.reads.map((one) => words.folders[one])),
            answer.writes === null ? words.none : words.folders[answer.writes],
            words.answers[answer.answers],
            words.readers[answer.readers],
          ],
        );
      }),
    );
  },
  outgoing(lang: Locale) {
    const words = ACCESS_WORDS[lang];
    return table(
      words.heads.outgoing,
      (Object.keys(OUTGOING) as (keyof typeof OUTGOING)[]).map((what) => {
        const { happens, changedBy } = OUTGOING[what];
        return [
          words.outgoing[what],
          words.happens[happens],
          changedBy === null ? words.none : words.changedBy[changedBy],
        ];
      }),
    );
  },
  overlaps(lang: Locale) {
    const { overlaps, overlapAnswers, toolRules, heads, picker, none } =
      ACCESS_WORDS[lang];
    const { tool, several_places, ...signIns } = OVERLAPS;
    return table(heads.overlaps, [
      [
        overlaps.tool,
        `${overlapAnswers.tool}: ${tool.map((rule) => toolRules[rule]).join(" → ")}`,
      ],
      ...(Object.keys(signIns) as (keyof typeof signIns)[]).map((when) => [
        overlaps[when],
        overlapAnswers[signIns[when]],
      ]),
      [
        overlaps.several_places,
        `${overlapAnswers[several_places.reads]}. ${picker.writes}: ${several_places.writes ?? none}`,
      ],
    ]);
  },
};

/** A page's `<AccessTable name="…" />` lines as the tables they stand for. */
export function withAccessTables(path: string, page: string): string {
  const lang = (/\.(en|ja)\.mdx$/.exec(path)?.[1] ?? "ko") as Locale;
  return page.replace(
    /^<AccessTable name="(places|outgoing|overlaps)" \/>$/gm,
    (_, name: keyof typeof TABLES) => TABLES[name](lang),
  );
}

/** What `stackTables` reads and sets of a markdown tree. */
export type Node = {
  type: string;
  value?: string;
  children?: Node[];
  data?: { hProperties: Record<string, string> };
};

/**
 * Names each cell's column on the cell, for global.css to stack the rows on a
 * phone. Browsers may stop reading a restyled table as one, so its roles are
 * written out. Unless `all`, only a table right after a stacked comment.
 */
export function stackTables(page: Node, all: boolean) {
  for (const [at, table] of (page.children ?? []).entries()) {
    if (table.type !== "table") continue;
    if (!all && page.children?.[at - 1]?.value !== "/* stacked */") continue;
    table.data = { hProperties: { role: "table", className: "stacked" } };
    const [head, ...rows] = table.children ?? [];
    const names = head?.children?.map((cell) => cell.children?.[0]?.value);
    for (const row of [head, ...rows]) {
      if (row === undefined) continue;
      row.data = { hProperties: { role: "row" } };
      row.children?.forEach((cell, column) => {
        cell.data = {
          hProperties:
            row === head
              ? { role: "columnheader" }
              : { role: "cell", "data-column": names?.[column] ?? "" },
        };
      });
    }
  }
}
