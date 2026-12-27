import { describe, expect, test } from "bun:test";
import { join } from "node:path";

// One module searches for secrets and one makes fake ones, so a rule added
// later reaches every text, and nothing that ships can make a fake.

const root = join(import.meta.dir, "..");
const PACKAGE = "@94soon/secret-filter";

/** Files no image and no command of ours runs. */
const isTest = (path: string): boolean =>
  /\.(?:test|test-d|fixture)\.tsx?$/.test(path) ||
  /(?:^|\/)(?:test-support|testing|__fixtures__)\//.test(path) ||
  /^(?:tests|packages\/testkit|apps\/[^/]+\/e2e)\//.test(path);

async function sources(): Promise<Map<string, string>> {
  const listed = Bun.spawnSync(
    ["git", "ls-files", "-co", "--exclude-standard", "-z"],
    { cwd: root },
  );
  expect(listed.exitCode).toBe(0);
  const files = new Map<string, string>();
  for (const path of listed.stdout.toString().split("\0")) {
    if (!/\.(?:[cm]?[jt]sx?|sh|ya?ml)$|(?:^|\/)Dockerfile/.test(path)) continue;
    const file = Bun.file(join(root, path));
    if (await file.exists()) files.set(path, await file.text());
  }
  return files;
}

const holding = (files: Map<string, string>, text: string): string[] =>
  [...files]
    .filter(([path, source]) => !isTest(path) && source.includes(text))
    .map(([path]) => path)
    .sort();

describe("the secret filter", () => {
  test("is imported by the one module every place asks", async () => {
    expect(holding(await sources(), `from "${PACKAGE}`)).toEqual([
      "packages/system/src/secret-filter.ts",
    ]);
  });

  test("makes no fake secret in code that is not a test", async () => {
    const files = await sources();
    // Tests take them from here, which image-prune.sh keeps out of images.
    expect(files.get("packages/testkit/src/secret-shapes.ts")).toContain(
      `"${PACKAGE}/fake"`,
    );
    for (const name of [
      `${PACKAGE}/fake`,
      "testkit/secret-shapes",
      "/secret-shapes.ts",
    ]) {
      expect([name, ...holding(files, name)]).toEqual([name]);
    }
  });

  test("reads all that is posted to Slack: one client, which masks, names the posting methods", async () => {
    const posting =
      /["'`/](?:chat\.(?:postMessage|postEphemeral|update|scheduleMessage|appendStream|startStream|stopStream)|views\.(?:open|push|update|publish))["'`]/;
    const naming = [...(await sources())]
      .filter(
        ([path, source]) =>
          /^(?:apps|packages\/adapters)\/.*\/src\//.test(path) &&
          !isTest(path) &&
          posting.test(source),
      )
      .map(([path]) => path);
    expect(naming).toEqual([
      "packages/adapters/chat/slack/src/slack-config-api.ts",
    ]);
  });
});
