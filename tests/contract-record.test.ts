import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const filter = ".github/scripts/contract-blank.jq";

function blank(response: unknown): unknown {
  const { status, stdout, stderr } = spawnSync("jq", ["-f", filter], {
    cwd: root,
    input: JSON.stringify(response),
    encoding: "utf8",
  });
  expect(stderr).toBe("");
  expect(status).toBe(0);
  return JSON.parse(stdout);
}

const secret = () => `ghs_${randomBytes(18).toString("hex")}`;
const number = () => randomInt(1, 1_000_000);

describe("what contract-record.yml uploads", () => {
  test("keeps no string or number but the type and kind names", () => {
    const response = {
      type: "message",
      kind: "Status",
      id: secret(),
      count: number(),
      ok: true,
      none: null,
      nested: {
        token: secret(),
        list: [secret(), number(), [secret()], { type: "text", id: secret() }],
        grid: [[{ id: secret() }]],
      },
    };

    expect(blank(response)).toEqual({
      type: "message",
      kind: "Status",
      id: "redacted",
      count: 0,
      ok: true,
      none: null,
      nested: {
        token: "redacted",
        list: ["redacted", 0, ["redacted"], { type: "text", id: "redacted" }],
        grid: [[{ id: "redacted" }]],
      },
    });
  });

  // The fixtures hold the key names real responses use.
  test("blanks every value of the recorded response shapes", () => {
    const kept = (value: unknown, key = ""): unknown[] => {
      if (typeof value === "object" && value !== null) {
        return Object.entries(value).flatMap(([name, child]) =>
          kept(child, Array.isArray(value) ? "" : name),
        );
      }
      if (key === "type" || key === "kind") return [];
      const blanked = value === "redacted" || value === 0;
      return blanked || typeof value === "boolean" || value === null
        ? []
        : [[key, value]];
    };
    const files = [
      ...new Bun.Glob("tests/fixtures/contracts/*/*.json").scanSync(root),
    ];
    expect(files.length).toBeGreaterThanOrEqual(12);
    for (const file of files) {
      const recorded = JSON.parse(readFileSync(join(root, file), "utf8"));
      expect({ file, kept: kept(blank(recorded)) }).toEqual({
        file,
        kept: [],
      });
    }
  });

  test("blanks a response that is one bare string or number", () => {
    expect(blank(secret())).toBe("redacted");
    expect(blank(number())).toBe(0);
  });

  test("is what the workflow runs", () => {
    expect(
      readFileSync(join(root, ".github/workflows/contract-record.yml"), "utf8"),
    ).toContain(`jq -f ${filter} >"contract-record/$1.json"`);
  });
});
