import { describe, expect, test } from "bun:test";
import { connectionsFor, openFileLimit } from "./open-files.ts";

const LIMITS = (soft: string, hard: string) =>
  [
    "Limit                     Soft Limit           Hard Limit           Units     ",
    "Max cpu time              unlimited            unlimited            seconds   ",
    "Max processes             unlimited            unlimited            processes ",
    `Max open files            ${soft.padEnd(20)} ${hard.padEnd(20)} files     `,
    "Max locked memory         8388608              8388608              bytes     ",
  ].join("\n");

describe("openFileLimit", () => {
  test("reads the soft limit off the kernel's table, not the hard one", () => {
    expect(openFileLimit(() => LIMITS("1024", "524288"))).toBe(1024);
    expect(openFileLimit(() => LIMITS("524288", "1048576"))).toBe(524_288);
  });

  test("an unlimited soft limit is what the kernel lets one process open", () => {
    expect(openFileLimit(() => LIMITS("unlimited", "unlimited"))).toBe(
      1_048_576,
    );
  });

  test("no table, one without the row, or a limit that is no count reads as unknown", () => {
    expect(openFileLimit(() => null)).toBeNull();
    expect(openFileLimit(() => "Max cpu time  1  1  seconds")).toBeNull();
    for (const soft of ["0", "-1", "many", "12.5"]) {
      expect(openFileLimit(() => LIMITS(soft, "1024"))).toBeNull();
    }
  });
});

describe("connectionsFor", () => {
  test("a quarter of the descriptors", () => {
    expect(connectionsFor(1_048_576)).toBe(262_144);
    expect(connectionsFor(524_288)).toBe(131_072);
    expect(connectionsFor(65_536)).toBe(16_384);
    expect(connectionsFor(10_241)).toBe(2_560);
  });

  test("a 1,024 limit, and one that cannot be read, give the 256 it always was", () => {
    expect(connectionsFor(1_024)).toBe(256);
    expect(connectionsFor(null)).toBe(256);
  });
});
