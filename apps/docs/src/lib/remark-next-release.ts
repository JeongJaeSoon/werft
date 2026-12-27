import { join } from "node:path";
import type { Root } from "mdast";
import type { Parser, Processor } from "unified";
import { withNextRelease } from "./upgrade-notes";

/** Shows the next release's upgrade notes in the upgrade pages. */
export function remarkNextRelease(this: Processor) {
  const parse = this.parser as Parser<Root>;
  this.parser = (text, file) => {
    // The build runs in apps/docs.
    const page = withNextRelease(join(process.cwd(), "../.."), file.path, text);
    // The search index and llms-full.txt cut their text out of the source by
    // the tree's positions, so both change together.
    file.value = page;
    return parse(page, file);
  };
}
