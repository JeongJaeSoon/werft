// Skill repositories that list their skills in
// `.claude-plugin/marketplace.json`: one in the shape of anthropics/skills
// (its plugins, each with source "./", the skill paths they name, and the
// `template` directory the file leaves out), and one for each way a marketplace file
// refuses the repository or a skill. Each is a repository's files, as fake
// GitHub's createRepository takes them. Symlinks and submodules are not text
// files, so the listing's own tests build those trees.

export type FixtureFiles = Record<string, string>;

export const skillFile = (name: string) =>
  `---\nname: ${name}\ndescription: Use when ${name} fits the task.\nlicense: Apache-2.0\n---\nFollow the ${name} steps.\n`;

/** The plugins of anthropics/skills' marketplace file, in its order. */
export const ANTHROPIC_SKILLS_PLUGINS = [
  { name: "document-skills", skills: ["xlsx", "docx", "pptx", "pdf"] },
  {
    name: "example-skills",
    skills: [
      "algorithmic-art",
      "brand-guidelines",
      "canvas-design",
      "doc-coauthoring",
      "frontend-design",
      "internal-comms",
      "mcp-builder",
      "skill-creator",
      "slack-gif-creator",
      "theme-factory",
      "web-artifacts-builder",
      "webapp-testing",
    ],
  },
  { name: "claude-api", skills: ["claude-api"] },
  { name: "academy-guide", skills: ["academy-guide"] },
  { name: "discernment-nudge", skills: ["discernment-nudge"] },
] as const;

/** Every skill path the marketplace file names. */
export const ANTHROPIC_SKILLS_LISTED = ANTHROPIC_SKILLS_PLUGINS.flatMap(
  (plugin) => plugin.skills.map((skill) => `skills/${skill}`),
);

/** A directory with a SKILL.md that the marketplace file leaves out. */
export const ANTHROPIC_SKILLS_UNLISTED = ["template"];

export const marketplaceJson = (plugins: unknown) =>
  `${JSON.stringify(
    {
      name: "anthropic-agent-skills",
      owner: { name: "Fixture" },
      metadata: { description: "Example skills", version: "1.0.0" },
      plugins,
    },
    null,
    2,
  )}\n`;

const skillsAt = (paths: readonly string[]): FixtureFiles =>
  Object.fromEntries(
    paths.map((path) => [
      `${path}/SKILL.md`,
      skillFile(path.slice(path.lastIndexOf("/") + 1)),
    ]),
  );

/** The skill directories without a marketplace file. */
export const anthropicSkillsFolders = (): FixtureFiles => ({
  LICENSE: "Apache License, Version 2.0\n",
  "README.md": "# Skills\n",
  ...skillsAt([...ANTHROPIC_SKILLS_LISTED, ...ANTHROPIC_SKILLS_UNLISTED]),
});

/** anthropics/skills as it is: the folders and the marketplace file. */
export const anthropicSkillsMarketplace = (): FixtureFiles => ({
  ...anthropicSkillsFolders(),
  ".claude-plugin/marketplace.json": marketplaceJson(
    ANTHROPIC_SKILLS_PLUGINS.map((plugin) => ({
      name: plugin.name,
      description: `The ${plugin.name} plugin`,
      source: "./",
      strict: false,
      skills: plugin.skills.map((skill) => `./skills/${skill}`),
    })),
  ),
});

/** A marketplace file that names `plugins` beside two folder skills. */
const withPlugins = (plugins: unknown): FixtureFiles => ({
  ...skillsAt(["skills/pdf", "skills/docx"]),
  ".claude-plugin/marketplace.json": marketplaceJson(plugins),
});

/**
 * One repository per refusal, by the reason code the listing gives. The
 * folder skills beside each show a refused marketplace file is not passed
 * over for a folder listing.
 */
export const MARKETPLACE_REFUSALS = {
  /** Past 64 KiB by the tree's size. */
  marketplace_too_large: (): FixtureFiles =>
    withPlugins([
      {
        name: "big",
        description: "x".repeat(70 * 1024),
        source: "./",
        skills: ["./skills/pdf"],
      },
    ]),
  /** Not JSON. */
  marketplace_invalid: (): FixtureFiles => ({
    ...skillsAt(["skills/pdf", "skills/docx"]),
    ".claude-plugin/marketplace.json": '{ "plugins": [\n',
  }),
  /** A plugin whose source is a GitHub repository names no skill. */
  external_source: (): FixtureFiles =>
    withPlugins([
      { name: "local", source: "./", skills: ["./skills/pdf"] },
      {
        name: "elsewhere",
        source: { source: "github", repo: "acme/other-skills" },
      },
    ]),
  /** A `..` step leaves the repository. */
  path_outside_repository: (): FixtureFiles =>
    withPlugins([
      {
        name: "escape",
        source: "./",
        skills: ["./skills/pdf", "../outside/skills/secret"],
      },
    ]),
  /** A path with no directory, and a directory with no SKILL.md. */
  missing_skill_file: (): FixtureFiles => ({
    ...withPlugins([
      {
        name: "partly",
        source: "./",
        skills: ["./skills/pdf", "./skills/gone", "./skills/empty"],
      },
    ]),
    "skills/empty/README.md": "No skill here.\n",
  }),
  /** 201 skill paths named. */
  too_many_skills: (): FixtureFiles =>
    withPlugins([
      {
        name: "many",
        source: "./",
        skills: Array.from({ length: 201 }, (_, i) => `./skills/s${i}`),
      },
    ]),
  /** SKILL.md files past 4 MiB together, each under 64 KiB. */
  listing_too_large: (): FixtureFiles => {
    const paths = Array.from({ length: 70 }, (_, i) => `skills/big-${i}`);
    return {
      ".claude-plugin/marketplace.json": marketplaceJson([
        { name: "big", source: "./", skills: paths.map((p) => `./${p}`) },
      ]),
      ...Object.fromEntries(
        paths.map((path) => [
          `${path}/SKILL.md`,
          `${skillFile(path.slice(7))}${"y".repeat(60 * 1024)}\n`,
        ]),
      ),
    };
  },
} as const satisfies Record<string, () => FixtureFiles>;
