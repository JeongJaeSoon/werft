import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SENT_TEXT_FIELDS,
  sentError,
  sentFields,
} from "../packages/observability/src/otlp/sent-fields.ts";

const DOCS = join(
  import.meta.dir,
  "../apps/docs/content/docs/run-server/self-hosting",
);

const LANGUAGES = ["", ".en", ".ja"];

function sentLogs(language: string): string[] {
  const page = readFileSync(
    join(DOCS, `data-locations${language}.mdx`),
    "utf8",
  );
  const [, section = ""] = page.split("[#sent-logs]\n");
  return section.split(/^#/m, 1).join("").split("\n");
}

test("the names the docs say a tool shows are the ones sent", () => {
  const error = Object.keys(
    sentError({
      kind: "TypeError",
      message: "a text, which is never sent",
      code: "internal",
      category: "internal",
      retryable: false,
      source: "slack",
      source_code: "not_in_channel",
      causes: [{ kind: "Error", code: "internal" }],
    }),
  );
  const shown = error.map((name) =>
    name.startsWith("werft.error.") ? "werft.error.*" : name,
  );
  for (const language of LANGUAGES) {
    const lines = sentLogs(language);
    const [intro = ""] = lines.filter((line) => line !== "");
    const example = /`(werft\.[a-z_]+)`/.exec(intro)?.[1];
    expect([language, example]).toEqual([
      language,
      ...Object.keys(sentFields({ repository_id: "werft" })),
    ]);
    const row = lines.find((line) => line.includes("| `error`")) ?? "";
    const named = [...row.matchAll(/`([a-z.]+\.[a-z*]+)`/g)].map(
      ([, name]) => name,
    );
    expect([language, named.sort()]).toEqual([
      language,
      [...new Set(shown)].sort(),
    ]);
  }
});

test("the log fields the docs say are sent are the ones that are", () => {
  for (const language of LANGUAGES) {
    const table = sentLogs(language).filter((line) => line.startsWith("|"));
    const listed = table.flatMap((row) =>
      [...(row.split("|")[2] ?? "").matchAll(/`([a-z_]+)`/g)].map(
        ([, name]) => name,
      ),
    );
    expect([language, listed.sort()]).toEqual([
      language,
      [
        ...Object.values(SENT_TEXT_FIELDS).flat(),
        // By how the name ends, and the error's own parts.
        "_at",
        "_id",
        "_ids",
        "error",
      ].sort(),
    ]);
  }
});
