import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { skillNameSchema } from "@werft-ai/contracts";
import { INSTRUCTION_PATTERNS, maskSecrets } from "../../../text-checks.ts";
import {
  checkSkillVersion,
  plainTextHostExtractor,
} from "../../skills/skill-checks.ts";
import { WERFT_MCP_INSTRUCTIONS } from "../instructions.ts";
import { createWerftMcpServer } from "../server.ts";
import {
  guidePart,
  readSkillTool,
  WERFT_SKILL_ENTRY,
  WERFT_SKILL_URI,
} from "./guide.ts";
import {
  GUIDE_TEXTS,
  GUIDE_TOPICS,
  guideFile,
  PACKAGES_DOWNLOAD,
  TURN_GUIDE_TOPICS,
  WERFT_SKILL,
  WERFT_SKILL_NAME,
} from "./guide-texts.ts";

const GRANT = { sessionId: "session-1", attemptId: "att_1" };

type Answer = {
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

function ask(ofAssistant = false) {
  const handle = createWerftMcpServer({
    parts: [guidePart({ version: "v9.9.9" }, async () => ofAssistant)],
    version: "v9.9.9",
  });
  return async (method: string, params?: unknown): Promise<Answer> =>
    (await handle(
      GRANT,
      {
        jsonrpc: "2.0",
        id: 1,
        method,
        ...(params === undefined ? {} : { params }),
      },
      "req-1",
    )) as Answer;
}

// As a host reads it: YAML, so a value YAML reads otherwise fails here.
function frontmatterOf(text: string): Record<string, unknown> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (match === null) throw new Error("no frontmatter");
  return Bun.YAML.parse(match[1] ?? "") as Record<string, unknown>;
}

describe("the guide part of the built-in werft server", () => {
  test("a conversation's turn is offered no guide to the machine of a work session, and refused one it names", async () => {
    const tool = readSkillTool<null>();
    const ofSession = GUIDE_TOPICS.filter(
      (topic) => !TURN_GUIDE_TOPICS.includes(topic),
    );
    expect(ofSession).toEqual([
      "cjk-fonts",
      "excel-files",
      "package-installs",
      "github-pushes",
    ]);
    const index = await tool.call({}, null);
    for (const topic of ofSession) {
      // What a session is told to read, before it tries for itself.
      expect(WERFT_MCP_INSTRUCTIONS).toContain(`\`${topic}\``);
      expect(JSON.stringify([tool.inputSchema, index])).not.toContain(topic);
      expect((await tool.call({ topic }, null)).isError).toBe(true);
    }
  });

  test("serves its usage guide as a read-only tool the engine has from its first request", async () => {
    const server = ask();
    const tools = (await server("tools/list")).result?.tools as {
      name: string;
      annotations: unknown;
      _meta: unknown;
    }[];
    expect(tools.map((tool) => tool.name)).toEqual(["read_skill"]);
    const [tool] = tools;
    expect(tool?.annotations).toEqual({ readOnlyHint: true });
    expect(tool?._meta).toEqual({ "anthropic/alwaysLoad": true });
    const read = async (args: Record<string, unknown>) =>
      (await server("tools/call", { name: "read_skill", arguments: args }))
        .result as { isError?: boolean; content: { text: string }[] };
    // One part at a time, with nothing of the others.
    for (const topic of GUIDE_TOPICS) {
      expect((await read({ topic })).content).toEqual([
        { type: "text", text: GUIDE_TEXTS[topic].text } as never,
      ]);
    }
    // Arguments an engine adds on its own are no reason to refuse.
    const first = await read({ name: "werft" });
    expect(first.content[0]?.text).toBe(WERFT_SKILL);
    for (const topic of GUIDE_TOPICS) expect(WERFT_SKILL).toContain(topic);
    expect((await read({ topic: "other" })).isError).toBe(true);
  });

  test("the assistant's session, which reaches no package registry, is told of none and sent to no manager", async () => {
    const told = async (ofAssistant: boolean) => {
      const server = ask(ofAssistant);
      const topic = "package-installs";
      const uri = `skill://${WERFT_SKILL_NAME}/${guideFile(topic)}`;
      const answers = [
        await server("initialize", {}),
        await server("tools/call", {
          name: "read_skill",
          arguments: { topic },
        }),
        await server("resources/read", { uri }),
      ];
      return answers.map(({ result }) => JSON.stringify(result));
    };
    const [start = "", ...guides] = await told(false);
    expect(start).toContain(PACKAGES_DOWNLOAD);
    for (const guide of guides) expect(guide).toContain("a manager of the");
    for (const text of await told(true)) {
      expect(text).not.toMatch(/registr|manager of/);
    }
    const [, ...own] = await told(true);
    for (const guide of own)
      expect(guide).toContain("Nothing can be downloaded");
  });

  test("serves the same guide as the skill's files, with an entry that binds their bytes", async () => {
    const server = ask();
    expect((await server("resources/list")).result?.resources).toEqual([
      {
        uri: WERFT_SKILL_URI,
        name: WERFT_SKILL_NAME,
        title: "Werft usage guide",
        description: WERFT_SKILL_ENTRY.frontmatter.description,
        mimeType: "text/markdown",
      },
    ]);
    expect(WERFT_SKILL_ENTRY.resources.map(({ uri }) => uri)).toEqual([
      WERFT_SKILL_URI,
      ...GUIDE_TOPICS.map(
        (topic) => `skill://${WERFT_SKILL_NAME}/${guideFile(topic)}`,
      ),
    ]);
    // What a host verifies: the bytes read match the manifest, and the
    // frontmatter the entry. The server masks on the way out, so the guide
    // holds nothing it would mask and change the digest of.
    for (const { uri, digest, size } of WERFT_SKILL_ENTRY.resources) {
      const read = (await server("resources/read", { uri })).result
        ?.contents as { uri: string; mimeType: string; text: string }[];
      expect(read).toEqual([
        { uri, mimeType: "text/markdown", text: expect.any(String) },
      ]);
      const text = read[0]?.text ?? "";
      const bytes = new TextEncoder().encode(text);
      expect({ digest, size }).toEqual({
        digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
        size: bytes.byteLength,
      });
      expect(maskSecrets(text)).toBe(text);
    }
    expect(frontmatterOf(WERFT_SKILL)).toEqual(WERFT_SKILL_ENTRY.frontmatter);
    // The URI ends in the skill's name, which is a valid Werft skill name.
    expect(WERFT_SKILL_URI).toBe(`skill://${WERFT_SKILL_NAME}/SKILL.md`);
    expect(skillNameSchema.safeParse(WERFT_SKILL_NAME).success).toBe(true);
    // A URI that is not its own is no answer of this part.
    expect(
      (await server("resources/read", { uri: "skill://other/SKILL.md" })).error
        ?.code,
    ).toBe(-32002);
  });

  test("the guide passes the checks a workspace skill gets before it is approved", () => {
    const texts = [
      ["SKILL.md", WERFT_SKILL],
      ...GUIDE_TOPICS.map((topic) => [
        guideFile(topic),
        GUIDE_TEXTS[topic].text,
      ]),
    ] as const;
    const files = texts.map(([path = "", text]) => {
      const bytes = new TextEncoder().encode(text);
      return {
        path,
        mode: 0o644 as const,
        bytes,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    });
    expect(checkSkillVersion(null, files, plainTextHostExtractor)).toEqual([]);
    // Nothing that widens what a host lets it do.
    expect(Object.keys(frontmatterOf(WERFT_SKILL))).toEqual([
      "name",
      "description",
    ]);
    for (const line of texts.flatMap(([, text = ""]) => text.split("\n"))) {
      const normal = line.normalize("NFKC").toLowerCase();
      for (const { pattern } of INSTRUCTION_PATTERNS) {
        expect(normal).not.toMatch(pattern);
      }
    }
  });

  test("the guide says to check status first, answer from the console's menus, and give no CLI setup", () => {
    for (const said of [
      "Check this agent's status first",
      "connected, not connected, or not allowed for this agent",
      "Werft console menu",
      "search the documentation",
      "gh auth login",
      "never returns a secret value",
    ]) {
      expect(GUIDE_TEXTS.your_status.text).toContain(said);
    }
  });

  test("serves the three common checks as prompts that start from the agent's status", async () => {
    const server = ask();
    const prompts = (await server("prompts/list")).result?.prompts as {
      name: string;
      arguments?: unknown;
    }[];
    expect(prompts.map((prompt) => prompt.name)).toEqual([
      "check_github_connection",
      "check_slack_connection",
      "what_this_agent_can_do",
    ]);
    for (const { name, arguments: args } of prompts) {
      expect(args).toBeUndefined();
      const { result } = await server("prompts/get", { name });
      const messages = result?.messages as {
        role: string;
        content: { type: string; text: string };
      }[];
      expect(messages).toHaveLength(1);
      expect(messages[0]?.role).toBe("user");
      expect(messages[0]?.content.text).toContain(
        "Check your status on the werft server first",
      );
      expect(messages[0]?.content.text).toContain("Werft console menu");
    }
  });
});
