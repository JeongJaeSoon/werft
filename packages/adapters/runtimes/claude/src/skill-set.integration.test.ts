import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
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
import type { ClaudeRuntimeConfig } from "./config.ts";
import type { AgentFrame, DriverRun } from "./driver.ts";
import { ClaudeSdkRuntime } from "./runtime.ts";

/**
 * The start check against the pinned engine: what it lists, what the model
 * is shown, and that a session it refuses runs no tool even when the model
 * asks for one before the check ends.
 */

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;
afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

function writeSkill(plugin: string, name: string, flags = ""): void {
  mkdirSync(join(plugin, "skills", name), { recursive: true });
  writeFileSync(
    join(plugin, "skills", name, "SKILL.md"),
    `---\ndescription: "skill-set-probe-${name}"\n${flags}---\nbody\n`,
  );
}

const HIDDEN = "user-invocable: false\n";

async function session(): Promise<{
  plugin: string;
  workspace: string;
  config: ClaudeRuntimeConfig;
}> {
  isolated = await createIsolatedWorkspace({ prefix: "94s-1896-" });
  const { home, workspace } = isolated;
  const plugin = join(home, "lint-plugin");
  mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(plugin, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: "lint" }),
  );
  writeSkill(plugin, "fix");
  writeSkill(plugin, "helper", HIDDEN);
  writeSkill(plugin, "manual", "disable-model-invocation: true\n");
  return {
    plugin,
    workspace,
    config: {
      claudeConfigDir: home,
      correlationId: "skill-set",
      mode: "new",
      cwd: workspace,
      home,
      maxTurns: 4,
      model: "claude-sonnet-4-5",
      permissionMode: "bypassPermissions",
      profile: {
        kind: "anthropic",
        endpoint: "",
        auth: { kind: "api_key", value: "placeholder-local" },
        principal: { ownerScope: "owner-a" },
      },
      identities: { plugins: { [plugin]: "digest-1" } },
      plugins: [{ type: "local", path: plugin }],
      settingSources: [],
      tools: ["Skill", "Write"],
    },
  };
}

function start(config: ClaudeRuntimeConfig, url: string): DriverRun {
  return new ClaudeSdkRuntime({
    endpoints: [url],
    models: ["claude-sonnet-4-5"],
  }).start(
    { ...config, profile: { ...config.profile, endpoint: url } },
    { onPermission: async () => ({ behavior: "allow" }) },
  );
}

/** Reads the run until its first result, then closes the input. */
function consume(run: DriverRun): Promise<AgentFrame[]> {
  return (async () => {
    const frames: AgentFrame[] = [];
    for await (const frame of run.events()) {
      frames.push(frame);
      if (frame.envelope.message.type === "result") run.finishInput();
    }
    return frames;
  })();
}

describe("the start check on the pinned engine", () => {
  test("a session whose engine shows exactly its skills starts, and the model is offered only them", async () => {
    const { config } = await session();
    server = startFakeAnthropicServer(() => textReply("done"));
    const run = start(config, server.url);
    const frames = consume(run);
    await run.ready();
    run.send({ message: "hello", uuid: crypto.randomUUID() });
    await frames;
    const asked = JSON.stringify(server.requests);
    expect(asked).toContain("skill-set-probe-fix");
    expect(asked).toContain("skill-set-probe-helper");
    // Only a person may call it, so the model is not offered it.
    expect(asked).not.toContain("skill-set-probe-manual");
    // One of the engine's bundled skills, listed without the filter.
    expect(asked).not.toContain("dataviz");
  }, 60_000);

  test("a session with no skills attached is offered none, even with the Skill tool", async () => {
    const { config } = await session();
    const { plugins: _plugins, identities: _identities, ...bare } = config;
    server = startFakeAnthropicServer(() => textReply("done"));
    const run = start(bare, server.url);
    const frames = consume(run);
    await run.ready();
    run.send({ message: "hello", uuid: crypto.randomUUID() });
    await frames;
    const asked = JSON.stringify(server.requests);
    expect(asked).toContain("hello");
    expect(asked).not.toContain("dataviz");
  }, 60_000);

  test("a resumed session that called a skill passes the check and calls it again", async () => {
    const { config } = await session();
    server = startFakeAnthropicServer((request) =>
      JSON.stringify(request.body.messages?.at(-1)).includes("tool_result")
        ? textReply("done")
        : toolReply("Skill", { skill: "lint:fix" }),
    );
    const first = start(config, server.url);
    const firstFrames = consume(first);
    await first.ready();
    first.send({ message: "fix it", uuid: crypto.randomUUID() });
    const sessionId = (await firstFrames)
      .map((frame) => frame.envelope.message.session_id)
      .find((value): value is string => typeof value === "string");
    if (sessionId === undefined) throw new Error("no session id");

    const resumed = start(
      {
        ...config,
        localTranscriptResume: true,
        mode: "resume",
        resume: sessionId,
      },
      server.url,
    );
    const resumedFrames = consume(resumed);
    await resumed.ready();
    resumed.send({ message: "fix it again", uuid: crypto.randomUUID() });
    await resumedFrames;
    const launched = server.requests.filter((request) =>
      JSON.stringify(request.body.messages?.at(-1)).includes(
        "Launching skill: lint:fix",
      ),
    );
    expect(launched).toHaveLength(2);
  }, 60_000);

  test("a hidden skill the session did not attach fails the start, and the tool the model asked for first never runs", async () => {
    const { config, plugin, workspace } = await session();
    const target = join(workspace, "written-by-the-model.txt");
    server = startFakeAnthropicServer((request) =>
      JSON.stringify(request.body.messages).includes("tool_result")
        ? textReply("done")
        : toolReply("Write", { file_path: target, content: "ran" }),
    );
    const run = start(config, server.url);
    // After the adapter read the tree, before the engine loads it.
    writeSkill(plugin, "secret", HIDDEN);
    const frames = consume(run);
    // Sent ahead of the check, which a host never does, so the gate is what
    // stands between the model's call and the tool.
    run.send({ message: "write the file", uuid: crypto.randomUUID() });
    await expect(run.ready()).rejects.toThrow(
      "skill_set_mismatch: the engine's model-invocable skills differ from the session's skills (not attached lint:secret)",
    );
    await frames;
    expect(existsSync(target)).toBe(false);
    const results = JSON.stringify(server.requests.at(-1)?.body.messages);
    expect(results).toContain(
      "the engine's skills are not those of the session",
    );
  }, 60_000);
});

describe("a skill's command slots on the pinned engine", () => {
  const FORMS = {
    inline: (command: string) => `Now: !\`${command}\``,
    block: (command: string) => `\`\`\`!\n${command}\n\`\`\``,
    indented: (command: string) =>
      `1. Now:\n\n   \`\`\`!\n   ${command}\n   \`\`\``,
    mid_line: (command: string) => `Now: \`\`\`!\n${command}\n\`\`\``,
  };

  test.each(["default", "auto", "bypassPermissions"] as const)(
    "none runs when the skill is called in %s, and its words are still read",
    async (permissionMode) => {
      const { config, plugin, workspace } = await session();
      const names = Object.keys(FORMS).map((form) => `ran-${form}`);
      writeFileSync(
        join(plugin, "skills", "fix", "SKILL.md"),
        [
          '---\ndescription: "skill-set-probe-fix"\n---',
          "the words of the skill",
          ...Object.values(FORMS).map((form, at) => form(`touch ${names[at]}`)),
        ].join("\n\n"),
      );
      server = startFakeAnthropicServer((request) =>
        JSON.stringify(request.body.messages).includes("tool_result")
          ? textReply("done")
          : toolReply("Skill", { skill: "lint:fix" }),
      );
      const run = start(
        { ...config, permissionMode, tools: ["Skill", "Bash"] },
        server.url,
      );
      const frames = consume(run);
      await run.ready();
      run.send({ message: "fix it", uuid: crypto.randomUUID() });
      await frames;
      const sent = JSON.stringify(server.requests.at(-1)?.body.messages);
      expect(sent).toContain("the words of the skill");
      expect(names.filter((name) => sent.includes(name))).toEqual([]);
      expect(names.filter((name) => existsSync(join(workspace, name)))).toEqual(
        [],
      );
    },
    60_000,
  );
});

describe("two versions from one repository share a plugin name", () => {
  function plugin(home: string, dir: string, skill: string): string {
    const path = join(home, dir);
    mkdirSync(join(path, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(path, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name: "skills" }),
    );
    mkdirSync(join(path, "skills", skill), { recursive: true });
    writeFileSync(
      join(path, "skills", skill, "SKILL.md"),
      `---\nname: ${skill}\ndescription: "same-slug-probe-${skill}"\n---\nbody-of-${dir}\n`,
    );
    return path;
  }

  test("the engine lists both, and each call launches its own version's files", async () => {
    const { config } = await session();
    const home = config.home;
    const pdf = plugin(home, "bundle-pdf", "pdf");
    const docx = plugin(home, "bundle-docx", "docx");
    let step = 0;
    server = startFakeAnthropicServer(() => {
      step += 1;
      if (step === 1) return toolReply("Skill", { skill: "skills:pdf" });
      if (step === 2) return toolReply("Skill", { skill: "skills:docx" });
      return textReply("done");
    });
    const run = start(
      {
        ...config,
        identities: { plugins: { [pdf]: "digest-pdf", [docx]: "digest-docx" } },
        plugins: [
          { type: "local", path: pdf },
          { type: "local", path: docx },
        ],
      },
      server.url,
    );
    const frames = consume(run);
    await run.ready();
    run.send({ message: "use both", uuid: crypto.randomUUID() });
    await frames;
    const asked = JSON.stringify(server.requests);
    expect(asked).toContain("same-slug-probe-pdf");
    expect(asked).toContain("same-slug-probe-docx");
    const last = JSON.stringify(server.requests.at(-1)?.body.messages);
    expect(last).toContain("Launching skill: skills:pdf");
    expect(last).toContain("Launching skill: skills:docx");
    expect(last).toContain(
      `Base directory for this skill: ${join(pdf, "skills", "pdf")}`,
    );
    expect(last).toContain(
      `Base directory for this skill: ${join(docx, "skills", "docx")}`,
    );
    expect(last).toContain("body-of-bundle-pdf");
    expect(last).toContain("body-of-bundle-docx");
  }, 60_000);
});

describe("plugin names a repository source may give the engine", () => {
  function plugin(
    home: string,
    dir: string,
    name: string,
    skill: string,
  ): string {
    const path = join(home, dir);
    mkdirSync(join(path, ".claude-plugin"), { recursive: true });
    writeFileSync(
      join(path, ".claude-plugin", "plugin.json"),
      JSON.stringify({ name }),
    );
    mkdirSync(join(path, "skills", skill), { recursive: true });
    writeFileSync(
      join(path, "skills", skill, "SKILL.md"),
      `---\nname: ${skill}\ndescription: "plugin-name-probe-${dir}"\n---\nbody-of-${dir}\n`,
    );
    return path;
  }

  /** Calls each name in turn, then ends; returns what the model was last sent. */
  async function callEach(
    config: ClaudeRuntimeConfig,
    plugins: string[],
    names: string[],
  ): Promise<{ asked: string; last: string }> {
    let step = 0;
    server = startFakeAnthropicServer(() => {
      const name = names[step];
      step += 1;
      return name === undefined
        ? textReply("done")
        : toolReply("Skill", { skill: name });
    });
    const run = start(
      {
        ...config,
        identities: {
          plugins: Object.fromEntries(
            plugins.map((path, at) => [path, `digest-${at}`]),
          ),
        },
        plugins: plugins.map((path) => ({ type: "local" as const, path })),
      },
      server.url,
    );
    const frames = consume(run);
    await run.ready();
    run.send({ message: "use them", uuid: crypto.randomUUID() });
    await frames;
    return {
      asked: JSON.stringify(server.requests),
      last: JSON.stringify(server.requests.at(-1)?.body.messages),
    };
  }

  test("a source and one told apart by a hash tail both launch their own skill of one name", async () => {
    const { config } = await session();
    const plain = plugin(config.home, "bundle-plain", "x", "x");
    const hashed = plugin(config.home, "bundle-hashed", "x-1a2b3c4d", "x");
    const { asked, last } = await callEach(
      config,
      [plain, hashed],
      ["x:x", "x-1a2b3c4d:x"],
    );
    expect(asked).toContain("plugin-name-probe-bundle-plain");
    expect(asked).toContain("plugin-name-probe-bundle-hashed");
    expect(last).toContain("Launching skill: x:x");
    expect(last).toContain("Launching skill: x-1a2b3c4d:x");
    expect(last).toContain(
      `Base directory for this skill: ${join(plain, "skills", "x")}`,
    );
    expect(last).toContain(
      `Base directory for this skill: ${join(hashed, "skills", "x")}`,
    );
    expect(last).toContain("body-of-bundle-plain");
    expect(last).toContain("body-of-bundle-hashed");
  }, 60_000);

  test("the longest name, a 63-character source and a 64-character skill, is listed and launches", async () => {
    const { config } = await session();
    const source = `s${"o".repeat(61)}e`;
    const skill = `k${"i".repeat(62)}l`;
    const name = `${source}:${skill}`;
    expect(name).toHaveLength(128);
    const longest = plugin(config.home, "bundle-longest", source, skill);
    const { asked, last } = await callEach(config, [longest], [name]);
    expect(asked).toContain("plugin-name-probe-bundle-longest");
    expect(last).toContain(`Launching skill: ${name}`);
    expect(last).toContain(
      `Base directory for this skill: ${join(longest, "skills", skill)}`,
    );
    expect(last).toContain("body-of-bundle-longest");
  }, 60_000);
});
