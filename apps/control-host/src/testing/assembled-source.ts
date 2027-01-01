import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * The files of the features an entry file adds (`.add(feature)` to its
 * `assemble`), in the order it adds them: what a test reads where it checks
 * how the entry is put together. None for a file that assembles nothing.
 */
export function assembledFeatures(
  entry: string,
): { name: string; path: string; text: string }[] {
  const source = readFileSync(entry, "utf8");
  const chain = source.split("await assemble(")[1] ?? "";
  return [...chain.matchAll(/\.add\((\w+)\)/g)].map(([, name = ""]) => {
    const from = source.match(
      new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from "([^"]+)"`),
    )?.[1];
    if (from === undefined) throw new Error(`${entry} imports no ${name}`);
    const path = join(dirname(entry), from);
    return { name, path, text: readFileSync(path, "utf8") };
  });
}

/** The entry file and its features' files, as one text. */
export function assembledSource(entry: string): string {
  return [
    readFileSync(entry, "utf8"),
    ...assembledFeatures(entry).map(({ text }) => text),
  ].join("\n");
}
