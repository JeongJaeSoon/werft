const SOURCE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

function sourceNameOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/[._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
}

/**
 * The source names a repository may take, in order: its name, then
 * `<owner>-<name>` for when another repository of the workspace holds that.
 * A repository keeps the one it took for good, renamed or removed.
 */
export function sourceNamesFor(fullName: string): string[] {
  const [owner = "", name = ""] = fullName.split("/");
  const names = [sourceNameOf(name), sourceNameOf(`${owner}-${name}`)];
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
