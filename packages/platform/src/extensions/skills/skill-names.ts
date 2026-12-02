import { createHash } from "node:crypto";
import type { GitHubRepositoryId } from "@werft-ai/contracts";

const SOURCE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

declare const sourceKey: unique symbol;

/**
 * What two sources are compared by: sources of two repositories whose keys
 * are equal would give the engine one plugin name.
 */
export type SkillSourceKey = string & { readonly [sourceKey]: true };

/**
 * NFC, lowered, every run of characters outside `a-z0-9` one hyphen, no
 * hyphen at either end, cut to 63. Source names are made by it too, so a
 * source name is the key of the text it came from.
 */
export function sourceKeyOf(text: string): SkillSourceKey {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63) as SkillSourceKey;
}

/**
 * The source names a repository may take, in order: its name, then
 * `<owner>-<name>` for when another repository of the workspace holds that.
 * A repository keeps the one it took for good, renamed or removed.
 */
export function sourceNamesFor(fullName: string): string[] {
  const [owner = "", name = ""] = fullName.split("/");
  const names = [sourceKeyOf(name), sourceKeyOf(`${owner}-${name}`)];
  return [...new Set(names)].filter((one) => SOURCE_NAME.test(one));
}

/** A repository skill's workspace name: `<source>:<SKILL.md name>`. */
export function skillNameOf(sourceName: string, skillName: string): string {
  return `${sourceName}:${skillName}`;
}

/** One bundle a session pins, as the plugin names it gives the engine are told apart by. */
export type ExtensionPluginPin = {
  /** The workspace name it is pinned by. */
  name: string;
  /** The plugin name its bundle stored. */
  slug: string;
  /** The GitHub repository the version was read from; null for an upload. */
  source: GitHubRepositoryId | null;
};

/**
 * The plugin name a source gives the engine when another source's plugin
 * name has the same key: the key's start, then 8 hex of its repository.
 */
export function pluginNameApart(
  slug: string,
  source: GitHubRepositoryId,
): string {
  const start = sourceKeyOf(slug).slice(0, 54).replace(/-+$/, "");
  const tail = createHash("sha256")
    .update(String(source))
    .digest("hex")
    .slice(0, 8);
  return start === "" ? tail : `${start}-${tail}`;
}

/**
 * Pinned bundles whose plugin names have one key but whose versions were read
 * from different repositories, by workspace name, with the plugin name each
 * is given instead. Of each such set one repository keeps the name: the one
 * whose source name has that key (a repository skill's `<source>:`, a path
 * skill's own name), else the lowest repository id. Uploads are never in it.
 * It reads only what a pinned version holds, so it answers the same for a
 * session whenever it is asked.
 */
export function pluginNamesApart(
  pins: readonly ExtensionPluginPin[],
): Map<string, string> {
  const sets = new Map<SkillSourceKey, ExtensionPluginPin[]>();
  for (const pin of pins) {
    if (pin.source === null) continue;
    const key = sourceKeyOf(pin.slug);
    sets.set(key, [...(sets.get(key) ?? []), pin]);
  }
  const apart = new Map<string, string>();
  for (const [key, set] of sets) {
    const sources = [...new Set(set.map((pin) => pin.source as number))];
    if (sources.length < 2) continue;
    const owners = set
      .filter((pin) => sourceKeyOf(pluginSlugOf(pin.name)) === key)
      .map((pin) => pin.source as number);
    const keeper = Math.min(...(owners.length > 0 ? owners : sources));
    for (const pin of set) {
      if (pin.source !== null && pin.source !== keeper) {
        apart.set(pin.name, pluginNameApart(pin.slug, pin.source));
      }
    }
  }
  return apart;
}

/** The plugin name its bundle carries: the source of a repository skill, an upload's own name. */
export function pluginSlugOf(name: string): string {
  return name.split(":")[0] ?? name;
}

/** The skill's directory in its bundle, which its `SKILL.md` names. */
export function skillDirectoryOf(name: string): string {
  return name.split(":").at(-1) ?? name;
}
