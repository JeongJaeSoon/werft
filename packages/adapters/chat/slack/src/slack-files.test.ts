import { describe, expect, test } from "bun:test";
import {
  slackFileCount,
  withFilesNote,
  withoutFilesNote,
} from "./slack-files.ts";

describe("a post's files", () => {
  test("are counted, one at least for a file post that lists none", () => {
    expect(slackFileCount({ subtype: "file_share", files: [{}, {}] })).toBe(2);
    expect(slackFileCount({ subtype: "file_share" })).toBe(1);
    // A mention with files carries no subtype.
    expect(slackFileCount({ files: [{}] })).toBe(1);
    expect(slackFileCount({ files: "x" })).toBe(0);
  });

  test("are said under the text as not read, and never make a text of nothing", () => {
    const said = withFilesNote("summarize this", 2);
    expect(said).toStartWith("summarize this\n\n[2 files came with");
    expect(said).toContain("cannot open them");
    expect(withFilesNote("summarize this", 0)).toBe("summarize this");
    expect(withFilesNote(" ", 1)).toBe("");
  });

  test("are taken off again to judge the writer's own words, which may end in brackets", () => {
    for (const words of ["멈춰", "[1 file] see it"]) {
      expect(withoutFilesNote(withFilesNote(words, 1))).toBe(words);
      expect(withoutFilesNote(words)).toBe(words);
    }
  });
});
