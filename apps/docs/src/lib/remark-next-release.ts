import { resolve } from "node:path";
import { withNextRelease } from "./upgrade-notes";

/** The part of remark's processor this plugin wraps. */
type Remark = {
  parser?(text: string, file: { path: string; value: unknown }): unknown;
};

/** Shows the next release's upgrade notes in the upgrade pages. */
export function remarkNextRelease(this: Remark) {
  const { parser } = this;
  this.parser = (text, file) => {
    // The build runs in apps/docs.
    const page = withNextRelease(resolve("..", ".."), file.path, text);
    // The search index and llms-full.txt cut their text out of the source by
    // the tree's positions, so both change together.
    file.value = page;
    return parser?.(page, file);
  };
}
