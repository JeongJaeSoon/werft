import { createHash } from "node:crypto";
import { z } from "zod";
import {
  type WerftMcpCall,
  type WerftMcpPart,
  type WerftMcpPartContext,
  type WerftMcpPrompt,
  type WerftMcpTool,
  werftTool,
} from "../part.ts";
import {
  GUIDE_TEXTS,
  GUIDE_TOPICS,
  guideFile,
  guideIndex,
  NO_PACKAGES_TEXT,
  PACKAGES_DOWNLOAD,
  TURN_GUIDE_TOPICS,
  WERFT_SKILL,
  WERFT_SKILL_DESCRIPTION,
  WERFT_SKILL_NAME,
} from "./guide-texts.ts";

const SKILL_ROOT = `skill://${WERFT_SKILL_NAME}`;
/** Where the skill's `SKILL.md` is read, as the Skills over MCP extension maps it. */
export const WERFT_SKILL_URI = `${SKILL_ROOT}/SKILL.md`;

const PACKAGES_URI = `${SKILL_ROOT}/${guideFile("package-installs")}`;

const FILES: ReadonlyMap<string, string> = new Map([
  [WERFT_SKILL_URI, WERFT_SKILL],
  ...GUIDE_TOPICS.map((topic): [string, string] => [
    `${SKILL_ROOT}/${guideFile(topic)}`,
    GUIDE_TEXTS[topic].text,
  ]),
]);

/**
 * The skill's entry as the Skills over MCP extension describes it: its
 * frontmatter and a complete manifest with each file's digest, so a host
 * binds its approval to these bytes.
 */
export const WERFT_SKILL_ENTRY = {
  uri: WERFT_SKILL_URI,
  frontmatter: {
    name: WERFT_SKILL_NAME,
    description: WERFT_SKILL_DESCRIPTION,
  },
  resources: [...FILES].map(([uri, text]) => {
    const bytes = new TextEncoder().encode(text);
    return {
      uri,
      digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
      size: bytes.byteLength,
    };
  }),
} as const;

export const READ_SKILL_TOOL = "read_skill";

/** One part of the usage guide at a time, for an engine that takes no skill from an MCP server. */
export function readSkillTool<Call>(
  topics: typeof GUIDE_TOPICS = TURN_GUIDE_TOPICS,
  noPackages: (call: Call) => Promise<boolean> = async () => false,
): WerftMcpTool<Call> {
  return {
    ...werftTool({
      name: READ_SKILL_TOOL,
      description:
        "Reads one part of the guide to working in Werft. Read a part once, when you first need it.",
      input: z.object({
        topic: z
          .enum(topics)
          .optional()
          .describe(
            `${topics.map((topic) => `\`${topic}\`: ${GUIDE_TEXTS[topic].when}.`).join(" ")} Left out: this list.`,
          ),
      }),
      call: async ({ topic }, call) => ({
        content: [
          {
            type: "text",
            text:
              topic === undefined
                ? guideIndex(topics)
                : topic === "package-installs" && (await noPackages(call))
                  ? NO_PACKAGES_TEXT
                  : GUIDE_TEXTS[topic].text,
          },
        ],
      }),
    }),
    // It is to be read before the model tries for itself, so it is not left
    // for a search the model makes only once something failed.
    loadedAtStart: true,
  };
}

function asked(text: string) {
  return {
    messages: [
      { role: "user" as const, content: { type: "text" as const, text } },
    ],
  };
}

const NO_CLI =
  "Do not suggest a command-line login or a personal token: in Werft a person connects it for this agent in the Werft console.";

const PROMPTS: WerftMcpPrompt[] = [
  {
    name: "check_github_connection",
    title: "Check the GitHub connection",
    description:
      "Checks whether this agent can use GitHub in Werft, and where that is changed in the console.",
    get: async () =>
      asked(
        `Check whether you can use GitHub here. Check your status on the werft server first and answer from it: whether the Werft GitHub App is connected, which repositories you may use (as far as I may see them), and the Werft console menu where that is changed. If something is not connected, find the documentation page on the werft server that says how to connect it and give its link. ${NO_CLI}`,
      ),
  },
  {
    name: "check_slack_connection",
    title: "Check the Slack connection",
    description:
      "Checks whether this agent is connected to Slack in Werft, and where that is changed in the console.",
    get: async () =>
      asked(
        `Check whether you are connected to Slack here. Check your status on the werft server first and answer from it: whether the Werft Slack app is connected, your Slack identity, the channels you listen in (as far as I may see them), and the Werft console menu where that is changed. If something is not connected, find the documentation page on the werft server that says how to connect it and give its link. ${NO_CLI}`,
      ),
  },
  {
    name: "what_this_agent_can_do",
    title: "What this agent can do",
    description:
      "Lists what this agent is connected to and may use in Werft: integrations, MCP servers, skills and tools.",
    get: async () =>
      asked(
        "Tell me what you can do here in Werft. Check your status on the werft server first and answer from it: your GitHub and Slack connections, your MCP servers, skills and tools, and the Werft version. For anything not connected or not allowed for you, name the Werft console menu where it is changed.",
      ),
  },
];

/** How to use this server: the usage guide (also as a tool, for an engine that takes no skill) and the prompts for common checks. */
export function guidePart(
  _context: WerftMcpPartContext,
  /** Whether the session is the assistant's, which reaches no registry. */
  ofAssistant: (sessionId: string) => Promise<boolean>,
): WerftMcpPart {
  const noPackages = ({ sessionId }: WerftMcpCall) => ofAssistant(sessionId);
  return {
    instructions: async (call) =>
      (await noPackages(call)) ? null : PACKAGES_DOWNLOAD,
    tools: [readSkillTool(GUIDE_TOPICS, noPackages)],
    resources: {
      list: async () => [
        {
          uri: WERFT_SKILL_URI,
          name: WERFT_SKILL_NAME,
          title: "Werft usage guide",
          description: WERFT_SKILL_DESCRIPTION,
          mimeType: "text/markdown",
        },
      ],
      read: async (uri, call) => {
        const text =
          uri === PACKAGES_URI && (await noPackages(call))
            ? NO_PACKAGES_TEXT
            : FILES.get(uri);
        return text === undefined
          ? null
          : [{ uri, mimeType: "text/markdown", text }];
      },
    },
    prompts: PROMPTS,
  };
}
