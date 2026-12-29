import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";
import { ClaudeSdkRuntime } from "./runtime.ts";

const MODEL = "claude-sonnet-5";
/** The engine's refusals, one of each shape. */
const REFUSALS = [
  "ls: this folder is denied by your permission settings\n",
  "the file is covered by a Read deny rule\n",
  "Permission to use Bash with command x has been denied.",
];
const PERSON_REFUSES = "npm publish";

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;
afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
});

test("the calls a rule refused are told of one, and no other call is", async () => {
  isolated = await createIsolatedWorkspace({ prefix: "rule-refusals-" });
  const { home, workspace } = isolated;
  const ran = REFUSALS.flatMap((text, at) => [
    { text, command: `cp ${at}.txt ran-${at} && cat ${at}.txt` },
    // It names a refused file too, and fails.
    { text, command: `echo x.key > failed-${at}; cat ${at}.txt; exit 3` },
  ]);
  for (const [at, text] of REFUSALS.entries())
    await writeFile(join(workspace, `${at}.txt`), text);
  const steps: [string, Record<string, unknown>][] = [
    ...ran.map(({ command }): [string, object] => ["Bash", { command }]),
    ["Bash", { command: PERSON_REFUSES }],
    ["Bash", { command: "git -c a.b=c status" }],
    ["Bash", { command: "cat server.key" }],
    ["Read", { file_path: join(workspace, "server.key") }],
  ] as [string, Record<string, unknown>][];
  server = startFakeAnthropicServer((request) => {
    const messages = (request.body.messages ?? []) as {
      role?: string;
      content?: unknown;
    }[];
    const done = messages.filter(
      ({ role, content }) =>
        role === "assistant" &&
        Array.isArray(content) &&
        content.some(({ type }) => type === "tool_use"),
    ).length;
    const next = steps[done];
    return next === undefined
      ? textReply("done")
      : toolReply(...next, `toolu_${done}_`);
  });
  let refusedByPerson = 0;
  const run = new ClaudeSdkRuntime({
    endpoints: [server.url],
    models: [MODEL],
  }).start(
    {
      claudeConfigDir: home,
      correlationId: "rule-refusals",
      cwd: workspace,
      home,
      maxTurns: steps.length + 2,
      mode: "new",
      model: MODEL,
      permissionMode: "default",
      profile: {
        kind: "anthropic",
        endpoint: server.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      tools: ["Read", "Bash"],
    },
    {
      onPermission: async ({ input }) => {
        if (input.command !== PERSON_REFUSES)
          return { behavior: "allow", updatedInput: input };
        refusedByPerson++;
        return { behavior: "deny", message: REFUSALS[0] ?? "", byPeople: true };
      },
    },
  );
  const drained = (async () => {
    for await (const _ of run) {
      // Only what the model was sent counts here.
    }
  })();
  run.send({ message: "go", uuid: crypto.randomUUID() });
  run.finishInput();
  await drained;

  expect(refusedByPerson).toBe(1);
  for (const at of REFUSALS.keys()) {
    expect(existsSync(join(workspace, `ran-${at}`))).toBe(true);
    expect(existsSync(join(workspace, `failed-${at}`))).toBe(true);
  }
  const sent = JSON.stringify(server.requests.at(-1)?.body.messages);
  // Each result reached the model as it was printed.
  for (const text of REFUSALS)
    expect(sent.split(text.trim()).length).toBeGreaterThan(2);
  const told = steps.flatMap(([tool], at) =>
    [
      ...sent.matchAll(
        new RegExp(`${tool} \\(toolu_${at}_\\) was refused \\w+`, "g"),
      ),
    ].map(([note]) => note),
  );
  const first = ran.length + 1;
  expect(told).toEqual([
    `Bash (toolu_${first}_) was refused before`,
    `Bash (toolu_${first + 1}_) was refused because`,
    `Read (toolu_${first + 2}_) was refused because`,
  ]);
}, 90_000);
