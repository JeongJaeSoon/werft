import { describe, expect, test } from "bun:test";
import {
  CONVERSATION_READ_TOOL_RESULT_MAX_BYTES,
  CONVERSATION_TURN_REQUESTER_KIND_VALUES,
} from "@werft-ai/contracts";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  linesOf,
  PRIVATE_REPOSITORY_IN_INTERNAL_CHANNEL,
  REPOSITORY_FILE_WHOLE_READ_BYTES,
  REPOSITORY_READ_BLOCKED_PATHS,
  repositoryFileIsText,
  repositoryFileReadWhole,
  repositoryLineWindow,
  repositoryLogPage,
  repositoryPathBlocked,
  repositoryReadAudience,
} from "./repository-read-rules.ts";

type AudienceInput = Parameters<typeof repositoryReadAudience>[0];

const kinds = fc.constantFrom(...CONVERSATION_TURN_REQUESTER_KIND_VALUES);
const places = fc.constantFrom("channel" as const, "dm" as const);
const sharings = fc.constantFrom(
  "internal" as const,
  "external" as const,
  null,
);
const visibilities = fc.constantFrom(
  "public" as const,
  "private" as const,
  null,
);
const cells = fc.constantFrom("read" as const, "refused" as const, undefined);

const audiences = fc.record({
  requesterKind: kinds,
  place: places,
  sharing: sharings,
  visibility: visibilities,
  privateInInternalChannel: cells,
});

const agentInChannel = {
  requesterKind: "agent",
  place: "channel",
  sharing: "internal",
} as const;

describe("repositoryReadAudience", () => {
  test("a turn that is not the agent's own, a routine's included, never reads", () => {
    assertProperty(
      fc.property(audiences, (input) => {
        fc.pre(input.requesterKind !== "agent");
        expect(repositoryReadAudience(input)).toEqual({
          outcome: "refused",
          reason: "tool_not_allowed",
        });
      }),
      {
        examples: [
          [
            {
              requesterKind: "routine",
              place: "channel",
              sharing: "internal",
              visibility: "public",
              privateInInternalChannel: "read",
            },
          ],
          [
            {
              requesterKind: "slack_user",
              place: "channel",
              sharing: "internal",
              visibility: "public",
              privateInInternalChannel: "read",
            },
          ],
        ],
      },
    );
  });

  test("a channel another organization shares never reads", () => {
    assertProperty(
      fc.property(audiences, (input) => {
        const seen = repositoryReadAudience({ ...input, sharing: "external" });
        expect(seen.outcome).toBe("refused");
      }),
    );
    expect(
      repositoryReadAudience({
        ...agentInChannel,
        sharing: "external",
        visibility: "public",
      }),
    ).toEqual({ outcome: "refused", reason: "external_shared_channel" });
  });

  test("a channel Slack would not say is shared or not never reads", () => {
    assertProperty(
      fc.property(audiences, (input) => {
        const seen = repositoryReadAudience({ ...input, sharing: null });
        expect(seen.outcome).toBe("refused");
      }),
    );
    expect(
      repositoryReadAudience({
        ...agentInChannel,
        sharing: null,
        visibility: "public",
      }),
    ).toEqual({ outcome: "refused", reason: "audience_unconfirmed" });
  });

  test("a DM never reads", () => {
    assertProperty(
      fc.property(audiences, (input) => {
        const seen = repositoryReadAudience({ ...input, place: "dm" });
        expect(seen.outcome).toBe("refused");
      }),
    );
  });

  test("an internal channel reads a public repository", () => {
    expect(
      repositoryReadAudience({ ...agentInChannel, visibility: "public" }),
    ).toEqual({ outcome: "read" });
  });

  test("an internal channel does not read a private repository yet, nor one not known to be public", () => {
    expect(PRIVATE_REPOSITORY_IN_INTERNAL_CHANNEL).toBe("refused");
    for (const visibility of ["private", null] as const) {
      expect(repositoryReadAudience({ ...agentInChannel, visibility })).toEqual(
        { outcome: "refused", reason: "private_repository" },
      );
    }
  });

  test("the private repository cell alone turns that one place to read", () => {
    for (const visibility of ["private", null] as const) {
      expect(
        repositoryReadAudience({
          ...agentInChannel,
          visibility,
          privateInInternalChannel: "read",
        }),
      ).toEqual({ outcome: "read" });
    }
    // Everywhere else the cell changes nothing.
    assertProperty(
      fc.property(audiences, (input) => {
        fc.pre(
          !(
            input.requesterKind === "agent" &&
            input.place === "channel" &&
            input.sharing === "internal" &&
            input.visibility !== "public"
          ),
        );
        const at = (cell: AudienceInput["privateInInternalChannel"]) =>
          repositoryReadAudience({ ...input, privateInInternalChannel: cell });
        expect(at("read")).toEqual(at("refused"));
      }),
    );
  });
});

const segment = fc.stringMatching(/^[a-z0-9_-]{1,12}$/);
const folders = fc.array(segment, { maxLength: 4 });
const mixedCase = (text: string, upper: boolean[]) =>
  [...text]
    .map((char, at) =>
      upper[at % Math.max(1, upper.length)] ? char.toUpperCase() : char,
    )
    .join("");
const blockedNames = fc.oneof(
  fc.constantFrom(...REPOSITORY_READ_BLOCKED_PATHS.names),
  fc
    .tuple(
      fc.constantFrom(...REPOSITORY_READ_BLOCKED_PATHS.namePrefixes),
      segment,
    )
    .map(([prefix, rest]) => `${prefix}${rest}`),
  fc
    .tuple(
      segment,
      fc.constantFrom(...REPOSITORY_READ_BLOCKED_PATHS.nameSuffixes),
    )
    .map(([stem, suffix]) => `${stem}${suffix}`),
);

describe("repositoryPathBlocked", () => {
  test("a listed name, prefix or suffix is blocked under any folders, in any case", () => {
    assertProperty(
      fc.property(
        folders,
        blockedNames,
        fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
        (above, name, upper) => {
          const path = mixedCase([...above, name].join("/"), upper);
          expect(repositoryPathBlocked(path)).toBe(true);
        },
      ),
    );
  });

  test("anything inside a listed folder is blocked, wherever the folder is", () => {
    assertProperty(
      fc.property(
        folders,
        fc.constantFrom(...REPOSITORY_READ_BLOCKED_PATHS.folders),
        folders,
        segment,
        fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }),
        (above, run, below, name, upper) => {
          const path = mixedCase(
            [...above, ...run, ...below, name].join("/"),
            upper,
          );
          expect(repositoryPathBlocked(path)).toBe(true);
        },
      ),
    );
  });

  test("gcloud is a blocked folder under .config only, the two in a row", () => {
    expect(repositoryPathBlocked(".config/gcloud/application.json")).toBe(true);
    expect(repositoryPathBlocked("home/.config/gcloud/a/b.json")).toBe(true);
    expect(repositoryPathBlocked(".config/other/settings.json")).toBe(false);
    expect(repositoryPathBlocked("gcloud/settings.json")).toBe(false);
    expect(repositoryPathBlocked(".config/x/gcloud/settings.json")).toBe(false);
    // A file named like the folder is not inside it.
    expect(repositoryPathBlocked(".config/gcloud")).toBe(false);
  });

  test("names that only look alike are read", () => {
    for (const path of [
      "README.md",
      "src/env.ts",
      "src/environment.ts",
      "docs/keys.md",
      "keys/README.md",
      "id_rsa.pub",
      ".ssh.md",
      "src/key.ts",
      "credentials.md",
    ]) {
      expect(repositoryPathBlocked(path)).toBe(false);
    }
  });
});

describe("a file read whole or not", () => {
  test("up to the size, and no further", () => {
    expect(repositoryFileReadWhole(REPOSITORY_FILE_WHOLE_READ_BYTES)).toBe(
      true,
    );
    expect(repositoryFileReadWhole(REPOSITORY_FILE_WHOLE_READ_BYTES + 1)).toBe(
      false,
    );
  });

  test("a NUL in the first 8,000 bytes marks it as not text, one after does not", () => {
    const at = (index: number) => {
      const bytes = new Uint8Array(9_000).fill(0x61);
      bytes[index] = 0;
      return bytes;
    };
    expect(repositoryFileIsText(new Uint8Array(9_000).fill(0x61))).toBe(true);
    expect(repositoryFileIsText(at(0))).toBe(false);
    expect(repositoryFileIsText(at(7_999))).toBe(false);
    expect(repositoryFileIsText(at(8_000))).toBe(true);
  });
});

type Window = {
  note: string;
  from_line: number;
  to_line: number;
  total_lines: number;
  next_from_line: number | null;
  text: string;
  cut?: true;
};
type Page = Omit<Window, "next_from_line"> & {
  earlier_before_line: number | null;
};

const bytes = (text: string) => new TextEncoder().encode(text).length;
// Short lines, and now and then one longer than a whole result.
const fileText = fc
  .array(
    fc.oneof(
      { weight: 8, arbitrary: fc.string({ unit: "binary", maxLength: 120 }) },
      {
        weight: 1,
        arbitrary: fc.string({ unit: "grapheme", maxLength: 9_000 }),
      },
    ),
    { maxLength: 400 },
  )
  .map((lines) => lines.join("\n"));
const head = { read: "file", repository: "repo-1", path: "src/a.ts" };

describe("repositoryLineWindow", () => {
  test("splits on line breaks, a final one starting no line", () => {
    expect(linesOf("")).toEqual([]);
    expect(linesOf("a")).toEqual(["a"]);
    expect(linesOf("a\r\nb\n")).toEqual(["a", "b"]);
    expect(linesOf("\n")).toEqual([""]);
  });

  test("every window fits a read tool's result, from any line", () => {
    assertProperty(
      fc.property(fileText, fc.integer({ min: 1, max: 500 }), (text, from) => {
        const window = repositoryLineWindow({ text, fromLine: from, head });
        expect(bytes(window)).toBeLessThanOrEqual(
          CONVERSATION_READ_TOOL_RESULT_MAX_BYTES,
        );
      }),
      { runs: 100 },
    );
  });

  test("following next_from_line reads every line once, each window right after the last", () => {
    assertProperty(
      fc.property(fileText, (text) => {
        const all = linesOf(text);
        let from: number | null = 1;
        let last = 0;
        for (let reads = 0; from !== null; reads += 1) {
          expect(reads).toBeLessThanOrEqual(all.length);
          const window = JSON.parse(
            repositoryLineWindow({ text, fromLine: from, head }),
          ) as Window;
          expect(window.from_line).toBe(last + 1);
          expect(window.total_lines).toBe(all.length);
          const shown = all.slice(window.from_line - 1, window.to_line);
          if (window.cut === true) {
            expect(shown).toHaveLength(1);
            expect(shown[0]?.startsWith(window.text)).toBe(true);
          } else {
            expect(window.text).toBe(shown.join("\n"));
          }
          last = window.to_line;
          from = window.next_from_line;
          if (from !== null) expect(from).toBe(window.to_line + 1);
        }
        expect(last).toBe(all.length);
      }),
      { runs: 100 },
    );
  });

  test("a line too long to fit alone is cut and the next window starts after it", () => {
    const long = "x".repeat(CONVERSATION_READ_TOOL_RESULT_MAX_BYTES * 2);
    const text = ["a", long, "b"].join("\n");
    const first = JSON.parse(repositoryLineWindow({ text, head })) as Window;
    expect(first).toMatchObject({
      from_line: 1,
      to_line: 1,
      next_from_line: 2,
    });
    const cut = JSON.parse(
      repositoryLineWindow({ text, fromLine: 2, head }),
    ) as Window;
    expect(cut).toMatchObject({ from_line: 2, to_line: 2, next_from_line: 3 });
    expect(cut.cut).toBe(true);
    expect(cut.text.length).toBeGreaterThan(0);
    expect(long.startsWith(cut.text)).toBe(true);
    const after = JSON.parse(
      repositoryLineWindow({ text, fromLine: 3, head }),
    ) as Window;
    expect(after).toMatchObject({ text: "b", next_from_line: null });
    expect(after.cut).toBeUndefined();
  });

  test("many short lines fill a window to its last byte and no further", () => {
    const text = Array.from({ length: 20_000 }, () => "x").join("\n");
    const raw = repositoryLineWindow({ text, head });
    const window = JSON.parse(raw) as Window;
    expect(bytes(raw)).toBeLessThanOrEqual(
      CONVERSATION_READ_TOOL_RESULT_MAX_BYTES,
    );
    // One more line, three bytes, would not have fit.
    expect(bytes(raw) + 3).toBeGreaterThan(
      CONVERSATION_READ_TOOL_RESULT_MAX_BYTES - 8,
    );
    expect(window.next_from_line).toBe(window.to_line + 1);
  });

  test("a window past the end is empty and the last", () => {
    const window = JSON.parse(
      repositoryLineWindow({ text: "a\nb", fromLine: 5, head }),
    ) as Window;
    expect(window).toMatchObject({
      from_line: 5,
      to_line: 4,
      total_lines: 2,
      next_from_line: null,
      text: "",
    });
  });
});

describe("repositoryLogPage", () => {
  const page = (lines: string[], lastLine: number) =>
    JSON.parse(
      repositoryLogPage({
        lines,
        lastLine,
        totalLines: lastLine,
        head: { read: "ci_log", run_id: 1 },
      }),
    ) as Page;

  test("every page fits, and the pages back from the end meet with no gap or overlap", () => {
    assertProperty(
      fc.property(fileText, (text) => {
        const all = linesOf(text);
        let lastLine = all.length;
        let reads = 0;
        for (;;) {
          expect(reads).toBeLessThanOrEqual(all.length);
          reads += 1;
          const raw = repositoryLogPage({
            lines: all.slice(0, lastLine),
            lastLine,
            totalLines: all.length,
            head: { read: "ci_log", run_id: 1 },
          });
          expect(bytes(raw)).toBeLessThanOrEqual(
            CONVERSATION_READ_TOOL_RESULT_MAX_BYTES,
          );
          const read = JSON.parse(raw) as Page;
          expect(read.to_line).toBe(lastLine);
          const shown = all.slice(read.from_line - 1, read.to_line);
          if (read.cut === true) {
            expect(shown).toHaveLength(1);
            expect(shown[0]?.startsWith(read.text)).toBe(true);
          } else {
            expect(read.text).toBe(shown.join("\n"));
          }
          if (read.earlier_before_line === null) {
            expect(read.from_line).toBeLessThanOrEqual(1);
            break;
          }
          expect(read.earlier_before_line).toBe(read.from_line);
          lastLine = read.earlier_before_line - 1;
        }
      }),
      { runs: 100 },
    );
  });

  test("the first page is the log's end", () => {
    const lines = Array.from({ length: 5_000 }, (_, at) => `line ${at + 1}`);
    const read = page(lines, lines.length);
    expect(read.to_line).toBe(5_000);
    expect(read.text.endsWith("line 5000")).toBe(true);
    expect(read.earlier_before_line).toBe(read.from_line);
    expect(read.from_line).toBeGreaterThan(1);
  });

  test("an empty log is one empty page", () => {
    expect(page([], 0)).toMatchObject({
      from_line: 1,
      to_line: 0,
      earlier_before_line: null,
      text: "",
    });
  });
});
