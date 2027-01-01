import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  anthropicSkillsMarketplace,
  MARKETPLACE_REFUSALS,
} from "../skill-marketplace-fixtures.ts";
import { startFakeGitHub } from "./github.ts";

// Local catalogs use production's App JWT and installation-token flow. The
// signing key lives in this disposable stack's volume, so a restarted fake
// keeps the key the console already holds for the repository.
const env = process.env;
const keyFile =
  env.FAKE_GITHUB_APP_KEY_FILE ?? "/var/lib/fake-github/app-key.pem";
let privateKey: string;
try {
  privateKey = readFileSync(keyFile, "utf8");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  privateKey = generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();
  mkdirSync(dirname(keyFile), { recursive: true, mode: 0o700 });
  writeFileSync(keyFile, privateKey, { flag: "wx", mode: 0o600 });
}
if (privateKey.trim() === "") throw new Error(`${keyFile} is empty`);
const owner = env.FAKE_GIT_OWNER ?? "agent";
const repositories = process.argv.slice(2);
if (repositories.length === 0)
  throw new Error("at least one repository is required");
// A private skills repository the App is installed on, as a workspace adds
// one once it installed the App there.
const PRIVATE_SKILLS = "fixtures/private-skills";
const git = await startFakeGitHub({
  appId: 1,
  installationId: 1,
  // The App covers the sample repositories and the private skills one: the
  // public skills repositories are read through the public path, as on
  // GitHub where the App is not installed on anthropics/skills.
  installedOn: [
    ...repositories.map((name) => `${owner}/${name}`),
    PRIVATE_SKILLS,
  ],
  // The verify stack takes the App off a repository and installs it again.
  control: true,
  publicKey: createPublicKey(privateKey)
    .export({ type: "spki", format: "pem" })
    .toString(),
  hostname: "0.0.0.0",
  port: Number(env.FAKE_GIT_PORT ?? "3000"),
});
// The same first commit in every stack: a session restored from a backup into a
// new one finds the commit it stands on, as it would on GitHub.
for (const name of repositories) {
  await git.createRepository(
    owner,
    name,
    { "README.md": `# ${name}\n` },
    { commitDate: "2026-01-01T00:00:00Z" },
  );
}
// A public skills repository, as a workspace adds one from the console: the
// API reaches it through this fake only where MOCK_GITHUB_API_URL points here.
await git.createRepository(
  "anthropics",
  "skills",
  {
    LICENSE: "Apache License, Version 2.0\n",
    "skills/release-notes/SKILL.md":
      "---\nname: release-notes\ndescription: Use when writing release notes\n---\nStart every note with fixture-skill-v1.\n",
  },
  { private: false, license: "Apache-2.0" },
);
// Repositories that list their skills in .claude-plugin/marketplace.json:
// one shaped like anthropics/skills and one per way the file is refused.
await git.createRepository(
  "fixtures",
  "marketplace-skills",
  anthropicSkillsMarketplace(),
  {
    private: false,
    license: "Apache-2.0",
  },
);
await git.createRepository(
  "fixtures",
  "private-skills",
  {
    "skills/private-notes/SKILL.md":
      "---\nname: private-notes\ndescription: Use when writing private notes\n---\nStart every note with fixture-private-v1.\n",
  },
  { private: true },
);
for (const [code, files] of Object.entries(MARKETPLACE_REFUSALS)) {
  await git.createRepository("fixtures", code.replaceAll("_", "-"), files(), {
    private: false,
  });
}
console.log(
  JSON.stringify({
    msg: "Local fake GitHub App listening",
    port: git.port,
    repositories,
  }),
);
process.on("SIGTERM", async () => {
  await git.stop();
  process.exit(0);
});
