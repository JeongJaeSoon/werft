import { expect, test } from "bun:test";
import { SAVE_BLOCK_KINDS, type SaveBlockKind } from "@werft-ai/contracts";
import { savesFailingNoticeText } from "./unsaved-work-notice.ts";

test.each(["ko", "ja", "en"] as const)(
  "in %s, a push to GitHub is advised only where one can keep the work",
  (locale) => {
    const advised = (pushable: boolean) =>
      SAVE_BLOCK_KINDS.filter((kind) =>
        savesFailingNoticeText(locale, pushable, {
          kind,
          path: null,
        }).includes("GitHub"),
      );
    expect(advised(true)).toEqual(["storage", "unknown"]);
    expect(advised(false)).toEqual([]);
  },
);

test("with no cause known, none is made up, and one with a name is told by it", () => {
  const said = (kind: SaveBlockKind, path: string | null) =>
    savesFailingNoticeText("en", true, { kind, path });
  expect(savesFailingNoticeText("en", true, null)).toBe(said("unknown", null));
  expect(said("submodule_changed", "vendor/lib")).toContain(
    "the submodule `vendor/lib`",
  );
  expect(said("submodule_changed", null)).toContain("a submodule");
});
