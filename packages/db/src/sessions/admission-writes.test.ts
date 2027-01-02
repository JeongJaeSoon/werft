import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const sources = readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter(
    (file) =>
      file.endsWith(".ts") &&
      !file.endsWith(".test.ts") &&
      !file.startsWith("testing/"),
  )
  .sort()
  .map((file) => [file, readFileSync(join(root, file), "utf8")] as const);

/** What a row or a column of that name holds, or the type of one. */
const READ =
  /\b[\w.]+\.(?:admissionState|admission)\b|columnAsJoined\(|AdmissionState\b|string;|SQL\b|Exclude<|\(typeof /
    .source;
const NAMED = new RegExp(
  [
    // An outcome names the state it met.
    String.raw`^(?!.*outcome:).*\badmissionState:(?! (?:${READ})).*$`,
    // Shorthand, but for a destructuring.
    String.raw`^(?!.*\} = )(?:.*\{.*[{,] |\s*|.*\{ )admissionState(?:,| \}).*$`,
  ].join("|"),
  "gm",
);

/** Each `admissionState` a source gives something it did not read. */
const named = (source: string): string[] =>
  [...source.matchAll(NAMED)].map(([line]) => line.trim());

test("every write of a session's admission goes through admissionBy", () => {
  const written = Object.fromEntries(
    sources.flatMap(([file, source]) => {
      const lines = [
        ...named(source),
        // A column being set has no table before it.
        ...[
          ...source.matchAll(
            /\bSET\b(?:(?!\bWHERE\b|\bFROM\b)[^`;])*(?<![.\w])admission_state\s*=[^=]/g,
          ),
        ].map(([statement]) => statement),
      ];
      return lines.length === 0 ? [] : [[file, lines]];
    }),
  );
  expect(written).toEqual({
    "schema.ts": ["admissionState,"],
    "sessions/schema.ts": [
      "admissionState,",
      'admissionState: admissionState("admission_state")',
    ],
    // What a group of its columns is called.
    "sessions/session-state.ts": ['admissionState: "lifecycle",'],
    // A copy that is judged as if the session had moved, and not written.
    "sessions/execution-gone.ts": ['admissionState: "active",'],
    "sessions/parked-group.ts": ['{ ...session, admissionState: "active" },'],
  });
});

test("every write that closes a session goes through closedSession", () => {
  const closes = sources.filter(([, source]) =>
    /admissionBy\(\s*"closed"/.test(source),
  );
  expect(closes.map(([file]) => file)).toEqual(["sessions/closed-session.ts"]);
});
