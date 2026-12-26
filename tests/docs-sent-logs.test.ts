import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SENT_TEXT_FIELDS } from "../packages/observability/src/otlp/sent-fields.ts";

const DOCS = join(
  import.meta.dir,
  "../apps/docs/content/docs/run-server/self-hosting",
);

test("the log fields the docs say are sent are the ones that are", () => {
  for (const language of ["", ".en", ".ja"]) {
    const page = readFileSync(
      join(DOCS, `data-locations${language}.mdx`),
      "utf8",
    );
    const [, section = ""] = page.split("[#sent-logs]\n");
    const table = section
      .split(/^#/m, 1)
      .join("")
      .split("\n")
      .filter((line) => line.startsWith("|"));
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
