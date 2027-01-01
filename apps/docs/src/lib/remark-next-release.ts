import { resolve } from "node:path";
import { type Node, stackTables, withAccessTables } from "./access-tables";
import { withNextRelease } from "./upgrade-notes";

/** The part of remark's processor this plugin wraps. */
type Remark = {
  parser?(text: string, file: { path: string; value: unknown }): unknown;
};

/**
 * Shows the next release's upgrade notes in the upgrade pages and the tables
 * made of data in the page about access by place, and marks the tables that
 * stack on a phone.
 */
export function remarkNextRelease(this: Remark) {
  const { parser } = this;
  this.parser = (text, file) => {
    // The build runs in apps/docs.
    const source = withNextRelease(resolve("..", ".."), file.path, text);
    const page = withAccessTables(file.path, source);
    // The search index and llms-full.txt cut their text out of the source by
    // the tree's positions, so both change together.
    file.value = page;
    const tree = parser?.(page, file);
    stackTables(tree as Node, page !== source);
    return tree;
  };
}
