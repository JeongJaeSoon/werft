import { existsSync, readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";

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

/**
 * The entry file, its features' files and then every file of `folder` those
 * import, one through another, as one text. `folder` is where the entry's
 * parts are; the features' own unless given.
 */
export function assembledSource(entry: string, folder?: string): string {
  const features = assembledFeatures(entry);
  const texts = new Map([[entry, readFileSync(entry, "utf8")]]);
  for (const { path, text } of features) texts.set(path, text);
  const within = folder ?? (features[0] && dirname(features[0].path));
  if (within === undefined) return [...texts.values()].join("\n");
  // A Map hands on what is added while it is walked.
  for (const [path, text] of texts) {
    for (const [, from = ""] of text.matchAll(
      /\b(?:from|import)\s*\(?\s*"(\.{1,2}\/[^"]+\.ts)"/g,
    )) {
      const target = join(dirname(path), from);
      if (!target.startsWith(within + sep) || texts.has(target)) continue;
      if (existsSync(target)) texts.set(target, readFileSync(target, "utf8"));
    }
  }
  return [...texts.values()].join("\n");
}
