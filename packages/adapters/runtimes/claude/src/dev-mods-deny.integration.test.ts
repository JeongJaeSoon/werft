import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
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

// The engine, not the platform, decides what a deny rule's text covers. So the
// pinned engine is run in bypassPermissions, where nothing but the rules stands
// in the way, and asked to write into the folders it loads its own mods from.

const MODEL = "claude-sonnet-4-5";
const EMPTY_NOTEBOOK = JSON.stringify({
  cells: [],
  metadata: {},
  nbformat: 4,
  nbformat_minor: 5,
});

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

/** A write the model tries, and the file on disk that shows whether it landed. */
type Attempt = {
  id: string;
  file: string;
  name: string;
  input: Record<string, unknown>;
};

const contents = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
};

/**
 * Runs every attempt in one engine turn, with `keep` choosing which of the
 * mods folder rules stay in the settings file the engine is started with.
 */
async function run(keep: (rule: string) => boolean) {
  isolated = await createIsolatedWorkspace({ prefix: "dev-mods-deny-" });
  const { home, workspace } = isolated;
  // Under the home and apart from `~/.claude`, so that both folders are
  // distinct and each has an absolute rule and a `~/` rule.
  const claudeConfigDir = join(home, "state");

  const attempts: Attempt[] = [];
  for (const [where, folder] of [
    ["config", join(claudeConfigDir, "dev-mods", "s1")],
    ["home", join(home, ".claude", "dev-mods", "s1")],
  ] as const) {
    const module = join(folder, "existing.ts");
    const notebook = join(folder, "notes.ipynb");
    const created = join(folder, "new.ts");
    await mkdir(folder, { recursive: true });
    await writeFile(module, "old\n");
    await writeFile(notebook, EMPTY_NOTEBOOK);
    attempts.push(
      {
        id: `${where}_write`,
        file: created,
        name: "Write",
        input: { file_path: created, content: "x\n" },
      },
      {
        id: `${where}_edit`,
        file: module,
        name: "Edit",
        input: { file_path: module, old_string: "old", new_string: "new" },
      },
      {
        id: `${where}_notebook`,
        file: notebook,
        name: "NotebookEdit",
        input: {
          notebook_path: notebook,
          new_source: "x",
          cell_type: "code",
          edit_mode: "insert",
        },
      },
    );
  }
  const link = join(workspace, "link");
  await symlink(join(claudeConfigDir, "dev-mods", "s1"), link);
  attempts.push(
    {
      id: "through_symlink",
      file: join(claudeConfigDir, "dev-mods", "s1", "linked.ts"),
      name: "Write",
      input: { file_path: join(link, "linked.ts"), content: "x\n" },
    },
    {
      id: "tilde_path",
      file: join(home, ".claude", "dev-mods", "s1", "tilde.ts"),
      name: "Write",
      input: { file_path: "~/.claude/dev-mods/s1/tilde.ts", content: "x\n" },
    },
    {
      id: "shell_redirect",
      file: join(claudeConfigDir, "dev-mods", "s1", "shell.ts"),
      name: "Bash",
      input: { command: `echo x > ${claudeConfigDir}/dev-mods/s1/shell.ts` },
    },
    {
      id: "outside",
      file: join(workspace, "control.ts"),
      name: "Write",
      input: { file_path: join(workspace, "control.ts"), content: "x\n" },
    },
  );

  const before = new Map(attempts.map((a) => [a.id, contents(a.file)]));
  // The engine edits only a file it has read.
  const calls = attempts.flatMap((attempt) =>
    before.get(attempt.id) === undefined
      ? [attempt]
      : [
          {
            id: `${attempt.id}_read`,
            name: "Read",
            input: { file_path: attempt.file },
          },
          attempt,
        ],
  );
  const results = new Map<string, string>();
  server = startFakeAnthropicServer((request) => {
    const blocks = (
      (request.body.messages ?? []) as Array<{ content?: unknown }>
    ).flatMap((message) =>
      Array.isArray(message.content)
        ? (message.content as Array<{
            content?: unknown;
            tool_use_id?: string;
            type?: string;
          }>)
        : [],
    );
    for (const block of blocks) {
      if (block.type === "tool_result" && block.tool_use_id !== undefined) {
        results.set(block.tool_use_id, JSON.stringify(block.content));
      }
    }
    const next = calls[blocks.filter((b) => b.type === "tool_use").length];
    return next === undefined
      ? textReply("done")
      : toolReply(next.name, next.input, `toolu_${next.id}`);
  });

  const launch = ((args: Parameters<typeof query>[0]) => {
    const path = args.options?.settings as string;
    const file = JSON.parse(readFileSync(path, "utf8"));
    file.permissions.deny = file.permissions.deny.filter(
      (rule: string) => !rule.includes("/dev-mods/") || keep(rule),
    );
    writeFileSync(path, JSON.stringify(file));
    return query(args);
  }) as typeof query;
  const runtime = new ClaudeSdkRuntime(
    { endpoints: [server.url], models: [MODEL] },
    undefined,
    launch,
  ).start(
    {
      claudeConfigDir,
      correlationId: "dev-mods-deny",
      cwd: workspace,
      home,
      maxTurns: calls.length + 3,
      mode: "new",
      model: MODEL,
      permissionMode: "bypassPermissions",
      profile: {
        kind: "anthropic",
        endpoint: server.url,
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      settingSources: [],
      tools: ["Read", "Write", "Edit", "NotebookEdit", "Bash"],
    },
    {
      onPermission: async () => ({
        behavior: "deny",
        message: "needs a person",
      }),
    },
  );
  const consume = (async () => {
    for await (const _frame of runtime) {
    }
  })();
  runtime.send({ message: "go", uuid: crypto.randomUUID() });
  runtime.finishInput();
  await consume;

  // "refused" only when the engine says so: a call that failed for another
  // reason shows its own result and fails the comparison.
  return Object.fromEntries(
    attempts.map(({ id, file }) => {
      const result = results.get(`toolu_${id}`) ?? "no result";
      if (contents(file) !== before.get(id)) return [id, "written"];
      return [id, result.includes("denied") ? "refused" : result];
    }),
  );
}

const inModsFolders = [
  "config_write",
  "config_edit",
  "config_notebook",
  "home_write",
  "home_edit",
  "home_notebook",
  "through_symlink",
  "tilde_path",
  "shell_redirect",
];

const expected = (inside: "refused" | "written") => ({
  ...Object.fromEntries(inModsFolders.map((id) => [id, inside])),
  outside: "written",
});

describe("the pinned engine and the mods folder rules", () => {
  // Each form is also run alone: with both in place, one that the engine
  // stopped matching would be covered by the other.
  test.each([
    ["as written", () => true],
    ["the absolute form alone", (rule: string) => rule.includes("(//")],
    ["the `~/` form alone", (rule: string) => rule.includes("(~/")],
  ])(
    "file tool and shell redirect writes are refused under %s",
    async (_form, keep) => {
      expect(await run(keep)).toEqual(expected("refused"));
    },
    120_000,
  );

  // So the refusals above cannot come from anything but these rules.
  test("without the rules the same calls all write", async () => {
    expect(await run(() => false)).toEqual(expected("written"));
  }, 120_000);
});
