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

/** The plugin name its bundle carries: the source of a repository skill, an upload's own name. */
export function pluginSlugOf(name: string): string {
  return name.split(":")[0] ?? name;
}

/** The skill's directory in its bundle, which its `SKILL.md` names. */
export function skillDirectoryOf(name: string): string {
  return name.split(":").at(-1) ?? name;
}
