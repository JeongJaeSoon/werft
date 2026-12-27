import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { ClaudeSdkRuntime } from "./runtime.ts";

/**
 * The date the pinned engine tells its model on its own, and what a turn's
 * `note` does beside it. The engine reads its machine's clock, which is in
 * UTC in the image: without the note a morning in Tokyo is the day before.
 */

const MODEL = "claude-sonnet-4-5";
const NOTE = "It is now Sunday, 2026-12-27 06:04 (Asia/Tokyo).";
const SKILL_BODY = "body-of-the-skill";

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;
const clear = async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
};
afterEach(clear);

type Block = { type: string; text?: string };

/** The texts of the first message the model is sent, by an engine in `zone`. */
async function told(
  input: { message: string; note?: string },
  zone = "UTC",
): Promise<string[]> {
  await clear();
  isolated = await createIsolatedWorkspace({ prefix: "engine-clock-" });
  const { home, workspace } = isolated;
  const plugin = join(home, "lint-plugin");
  mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
  mkdirSync(join(plugin, "skills", "fix"), { recursive: true });
  writeFileSync(
    join(plugin, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "lint" }),
  );
  writeFileSync(
    join(plugin, "skills", "fix", "SKILL.md"),
    `---\ndescription: "fixes"\n---\n${SKILL_BODY}\n`,
  );
  const model = startFakeAnthropicServer(() => textReply("done"));
  server = model;
  const run = new ClaudeSdkRuntime({
    endpoints: [model.url],
    models: [MODEL],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "engine-clock",
      mode: "new",
      cwd: workspace,
      home,
      maxTurns: 2,
      model: MODEL,
      permissionMode: "bypassPermissions",
      profile: {
        kind: "anthropic",
        endpoint: model.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      identities: { plugins: { [plugin]: "digest-1" } },
      plugins: [{ type: "local", path: plugin }],
      sessionEnvironment: { TZ: zone },
      settingSources: [],
      tools: ["Skill"],
    },
    { onPermission: async () => ({ behavior: "allow" }) },
  );
  run.send({ ...input, uuid: crypto.randomUUID() });
  run.finishInput();
  for await (const _frame of run) {
    // Drained so the run can end.
  }
  const body = model.requests[0]?.body as
    | { messages?: { content: string | Block[] }[] }
    | undefined;
  const content = body?.messages?.[0]?.content ?? [];
  return typeof content === "string"
    ? [content]
    : content.flatMap(({ text }) => text ?? []);
}

describe("the date a turn's model is told", () => {
  test("on its own the engine tells the day of its machine's zone", async () => {
    const dayIn = async (zone: string) =>
      (await told({ message: "hello" }, zone))
        .join("\n")
        .match(/Today's date is (\d{4}-\d{2}-\d{2})/)?.[1];
    // 26 hours apart, so never the same day.
    const [east, west] = [
      await dayIn("Pacific/Kiritimati"),
      await dayIn("Etc/GMT+12"),
    ];
    expect(east).toBeDefined();
    expect(west).toBeDefined();
    expect(String(east) > String(west)).toBe(true);
  }, 60_000);

  test("a note comes after that date and ahead of the message, in a text of its own", async () => {
    const texts = await told({ message: "hello", note: NOTE });
    const at = texts.indexOf(NOTE);
    expect(at).toBeGreaterThan(
      texts.findIndex((text) => text.includes("Today's date is")),
    );
    expect(texts.slice(at)).toEqual([NOTE, "hello"]);
  }, 60_000);

  test("a message that calls a skill still calls it beside a note, and not with one joined to it", async () => {
    const beside = await told({ message: "/lint:fix now", note: NOTE });
    expect(beside.join("\n")).toContain(SKILL_BODY);
    expect(beside).toContain(NOTE);
    const joined = await told({ message: `${NOTE}\n\n/lint:fix now` });
    expect(joined.join("\n")).not.toContain(SKILL_BODY);
  }, 60_000);
});
