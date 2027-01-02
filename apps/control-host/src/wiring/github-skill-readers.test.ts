import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { startFakeGitHub } from "@werft-ai/testkit";
import { wireGitHubSkillReaders } from "./github-api.ts";

test("the server's reader of public skills asks for a token that may read metadata alone", async () => {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const github = await startFakeGitHub({
    appId: 101,
    publicKey: keys.publicKey
      .export({ type: "spki", format: "pem" })
      .toString(),
    permissions: { contents: "write", issues: "write", metadata: "read" },
  });
  try {
    await github.createRepository("anthropics", "open", { "a.md": "a\n" });
    const app = {
      appId: 101,
      apiBase: github.origin,
      privateKey: keys.privateKey
        .export({ type: "pkcs1", format: "pem" })
        .toString(),
    };
    const readers = wireGitHubSkillReaders({
      logger: { info() {}, warn() {}, error() {} } as never,
    });
    const askedBy = async (reader: (typeof readers)["public"]) => {
      const before = github.tokenRequests.length;
      await reader.repository(app, 1, "anthropics", "open");
      return github.tokenRequests
        .slice(before)
        .map(
          ({ body }) => (body as { permissions?: unknown } | null)?.permissions,
        );
    };
    expect(await askedBy(readers.public)).toEqual([{ metadata: "read" }]);
    expect(await askedBy(readers.installation)).not.toEqual([
      { metadata: "read" },
    ]);
  } finally {
    await github.stop();
  }
});
