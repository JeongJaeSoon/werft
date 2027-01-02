import { MCP_TOOL_PREFIX } from "../agents/agents.ts";
import {
  CONFIRMED_WEB_READ_TOOL,
  WERFT_MCP_SERVER,
} from "../agents/builtin-mcp.ts";
import { mcpToolParts } from "../api/tool-names.ts";
import type { AssistantDraft } from "../domain/assistant-draft.ts";
import { isRecord } from "./record.ts";

/*
 * Says in words what a request waiting for a person is, for every surface
 * that asks (the web approval card and push screen, Slack). Like
 * presentTurnEvent it returns message keys and parameters, not text: each
 * surface owns its wording. Free of zod and of I/O, so a browser bundle can
 * call it; whether a push may be approved needs the checkpoint store, so that
 * verdict is made in the platform and only turned into words here.
 */

export const TOOL_VERB_VALUES = [
  "runCommand",
  "editFile",
  "writeFile",
  "readFile",
  "findFiles",
  "searchContents",
  "readWebPage",
  "searchWeb",
  "openPullRequest",
  "updatePullRequest",
  "commentPullRequest",
  "closePullRequest",
  "reopenPullRequest",
  "mergePullRequest",
  "attachRepository",
  "postToThread",
  "handOffWork",
  "answerAgent",
  "writeToSession",
  "askNewSession",
  "useTool",
  "useMcpTool",
] as const;
export type ToolVerb = (typeof TOOL_VERB_VALUES)[number];

export type ToolVerbKey = `action.tool.${ToolVerb}`;

export interface ToolVerbMessage {
  readonly key: ToolVerbKey;
  /** `useTool`: `tool`. `useMcpTool`: `server` and `tool`. */
  readonly params?: Readonly<Record<string, string>> | undefined;
}

/** What a tool's input points at, read from the platform's own rows. */
export interface ToolRequestContext {
  /** `owner/name` of the repository a GitHub tool acts on. */
  readonly repository?: string | undefined;
  /** The name of the agent a tool writes to. */
  readonly agent?: string | undefined;
  /** What the assistant would send in its person's name, and where. */
  readonly draft?: AssistantDraft | undefined;
  /**
   * The folder the call was made in, as the worker sent it (`folder` of a
   * permission request); absent when an older worker did not say.
   */
  readonly folder?: string | null | undefined;
}

/**
 * The tools that write to another agent once the person whose own account the
 * session used allows it, by their names on the built-in `werft` server.
 */
export const CONFIRMED_HAND_OFF_TOOL = "hand_off_work_confirmed";
export const CONFIRMED_ANSWER_TOOL = "answer_handoff_confirmed";
/** The assistant's, which sends its person's words where others read them. */
export const SEND_DRAFT_TOOL = "send_draft_confirmed";
/** The same as a request about them names them. */
export const SEND_DRAFT_REQUEST_TOOL = `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${SEND_DRAFT_TOOL}`;
export const CONFIRMED_HAND_OFF_REQUEST_TOOL = `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${CONFIRMED_HAND_OFF_TOOL}`;
export const CONFIRMED_ANSWER_REQUEST_TOOL = `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${CONFIRMED_ANSWER_TOOL}`;

/**
 * Whether the request is to write to another agent, or where others read it:
 * a surface says under the
 * text what may be in it and what an allow lasts for, and takes no allow
 * where it cannot show all of the text.
 */
export const writesToAgent = (tool: string): boolean =>
  WRITES_TO_AGENT.includes(tool);
export const WRITES_TO_AGENT: readonly string[] = [
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  CONFIRMED_ANSWER_REQUEST_TOOL,
  SEND_DRAFT_REQUEST_TOOL,
];

/**
 * The built-in `github` server's tool that closes a pull request the session
 * did not open, as a request about it names it: which one it is, by its title
 * and who opened it, is what a person decides on.
 */
export const CLOSE_OTHER_PULL_REQUEST_TOOL = `${MCP_TOOL_PREFIX}github__close_other_pull_request`;
/** Its tool that merges one, whoever opened it: decided on the same way. */
export const MERGE_PULL_REQUEST_TOOL = `${MCP_TOOL_PREFIX}github__merge_pull_request`;

/** What such a request sends, and to whom: an agent, or who took a handoff. */
export type WritingToAgent =
  | { agent_id: string; title: string; request: string }
  | { handoff_id: string; answer: string }
  | { draft_id: string; message: string };

/**
 * The input of a request to write to another agent. Null when it is not
 * exactly the tool's own fields: one more could name another agent than the
 * text goes to.
 */
export function writingToAgent(
  tool: string,
  input: unknown,
): WritingToAgent | null {
  const names =
    tool === CONFIRMED_HAND_OFF_REQUEST_TOOL
      ? ["agent_id", "title", "request"]
      : tool === CONFIRMED_ANSWER_REQUEST_TOOL
        ? ["handoff_id", "answer"]
        : tool === SEND_DRAFT_REQUEST_TOOL
          ? ["draft_id", "message"]
          : null;
  return names !== null &&
    isRecord(input) &&
    Object.keys(input).length === names.length &&
    names.every((name) => typeof input[name] === "string")
    ? (input as WritingToAgent)
    : null;
}

export const TOOL_DETAIL_NAMES = [
  "change",
  "reason",
  "title",
  "openedBy",
] as const;
export type ToolDetailName = (typeof TOOL_DETAIL_NAMES)[number];

/**
 * `change`: the file a tool writes. `reason`: what the agent wrote about why
 * it runs a command. `title` and `openedBy`: of the pull request it closes or
 * merges.
 */
export interface ToolRequestDetail {
  readonly name: ToolDetailName;
  readonly value: string;
}

/**
 * `target`: what the tool acts on. `excerpt`: the first lines of what a file
 * tool writes, a thread post says or another agent is sent, so a person sees
 * the content without opening the raw input.
 * `details`: named values in the order a surface lists them; a value the
 * request does not carry has no entry, and with none the field is left out.
 * `folder`: where in the session's workspace a tool that depends on it was
 * called, listed before `details`: a path ending in "/", `WORKSPACE_ROOT` for
 * the workspace itself, null for a place outside it. Left out for any other
 * tool and when the worker did not say.
 */
export interface ToolRequestPresentation {
  readonly verb: ToolVerbMessage;
  readonly target: string | null;
  readonly excerpt: string | null;
  readonly folder?: string | null | undefined;
  readonly details?: ToolRequestDetail[] | undefined;
}

const TARGET_MAX = 200;
const COMMAND_MAX = 120;
const URL_PATH_MAX = 40;
const EXCERPT_LINES = 3;
const EXCERPT_MAX = 300;
const GITHUB = `${MCP_TOOL_PREFIX}github__`;
/** The tool that offers to ask for an address the session was refused. */
export const ADDRESS_ASK_TOOL = "offer_address_request";
/** As a session's events name it. */
export const ADDRESS_ASK_EVENT_TOOL = `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${ADDRESS_ASK_TOOL}`;
/** As much of the agent's reason as a request's note and a button's value take. */
export const ADDRESS_ASK_WHY_MAX = 300;
/** The tool that posts to a session's thread, as a request about it names it. */
export const THREAD_POST_REQUEST_TOOL = `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__post_to_thread`;
/** The tool that reads one address its person allows, as a request names it. */
export const CONFIRMED_WEB_READ_REQUEST_TOOL = `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${CONFIRMED_WEB_READ_TOOL}`;

const clip = (value: string, max: number) => {
  const chars = [...value];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : value;
};

/** At most EXCERPT_MAX characters, a trailing "…" line when there is more. */
function excerptOf(text: string | null): string | null {
  if (text === null) return null;
  const lines = text.split("\n");
  const more = lines.length > EXCERPT_LINES;
  const head = clip(
    lines
      .slice(0, EXCERPT_LINES)
      .map((line) => clip(line, COMMAND_MAX))
      .join("\n"),
    more ? EXCERPT_MAX - 2 : EXCERPT_MAX,
  );
  return more && !head.endsWith("…") ? `${head}\n…` : head;
}

/** A string field as written, whitespace kept; null when blank. */
function content(input: unknown, key: string): string | null {
  if (typeof input !== "object" || input === null) return null;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** An edit's new text; the first of several, with "…" for the rest. */
function editedText(input: unknown): string | null {
  if (typeof input !== "object" || input === null) return null;
  const edits = (input as { edits?: unknown }).edits;
  if (!Array.isArray(edits)) return content(input, "new_string");
  const first = content(edits[0], "new_string");
  return first !== null && edits.length > 1 ? `${first}\n…` : first;
}

function field(input: unknown, key: string): string | null {
  return content(input, key)?.trim() ?? null;
}

function firstLine(text: string | null): string | null {
  const line = text?.split("\n").find((part) => part.trim() !== "");
  return line === undefined ? null : clip(line.trim(), COMMAND_MAX);
}

function webTarget(url: string | null): string | null {
  if (url === null) return null;
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.host}${clip(path, URL_PATH_MAX)}`;
  } catch {
    return null;
  }
}

/** `owner/name ← branch`, either side left out when unknown. */
function headOf(input: unknown, context: ToolRequestContext): string | null {
  const parts = [context.repository, field(input, "head")].filter(
    (part) => part !== undefined && part !== null && part !== "",
  );
  return parts.length === 0 ? null : parts.join(" ← ");
}

/** `owner/name #12`; null without a number. */
function numberedOf(
  input: unknown,
  context: ToolRequestContext,
): string | null {
  const number = (input as { number?: unknown } | null | undefined)?.number;
  if (typeof number !== "number") return null;
  return context.repository === undefined
    ? `#${number}`
    : `${context.repository} #${number}`;
}

const verb = (name: ToolVerb, params?: Record<string, string>) =>
  ({
    key: `action.tool.${name}`,
    ...(params === undefined ? {} : { params }),
  }) satisfies ToolVerbMessage;

/** Null when the tool is no GitHub tool or nothing about it could be read. */
function githubPresentation(
  tool: string,
  input: unknown,
  context: ToolRequestContext,
): { verb: ToolVerbMessage; target: string } | null {
  if (!tool.startsWith(GITHUB)) return null;
  const numbered = numberedOf(input, context);
  const onNumber = (name: ToolVerb) =>
    numbered === null ? null : { verb: verb(name), target: numbered };
  switch (tool.slice(GITHUB.length)) {
    case "open_pull_request": {
      const head = headOf(input, context);
      const title = field(input, "title");
      const target =
        title === null ? head : head === null ? title : `${title} (${head})`;
      return target === null ? null : { verb: verb("openPullRequest"), target };
    }
    case "update_pull_request": {
      // A call that also changes the title or the body still closes or reopens.
      const state = field(input, "state");
      return onNumber(
        state === "closed"
          ? "closePullRequest"
          : state === "open"
            ? "reopenPullRequest"
            : "updatePullRequest",
      );
    }
    case "comment_pull_request":
      return onNumber("commentPullRequest");
    case "close_other_pull_request":
      return onNumber("closePullRequest");
    case "merge_pull_request":
      return onNumber("mergePullRequest");
    case "attach_repository":
      return context.repository === undefined
        ? null
        : {
            verb: verb("attachRepository"),
            target: context.repository,
          };
    default:
      return null;
  }
}

// One line each: a value must not be able to draw a row of its own.
function detailsOf(tool: string, input: unknown): ToolRequestDetail[] {
  const found: [ToolDetailName, string | null][] = [];
  switch (tool) {
    case "Bash":
    case "Monitor":
      found.push(["reason", firstLine(field(input, "description"))]);
      break;
    case "Edit":
    case "MultiEdit":
    case "Write":
      found.push(["change", pathField(input, "file_path")]);
      break;
    case "NotebookEdit":
      found.push(["change", pathField(input, "notebook_path")]);
      break;
    case CLOSE_OTHER_PULL_REQUEST_TOOL:
    case MERGE_PULL_REQUEST_TOOL:
      found.push(
        ["title", pathField(input, "title")],
        ["openedBy", pathField(input, "opened_by")],
      );
  }
  return found.flatMap(([name, value]) =>
    value ? [{ name, value: clip(value, TARGET_MAX) }] : [],
  );
}

/** The workspace's own top folder, as a worker and the API name it. */
export const WORKSPACE_ROOT = ".";

/**
 * Whether what the call does depends on the folder it is made in. A file tool
 * given a whole path does not: a folder beside that path would only mislead.
 */
export function dependsOnFolder(tool: string, input: unknown): boolean {
  if (runsCommand(tool)) return true;
  switch (tool) {
    case "Glob":
    case "Grep":
      return !field(input, "path")?.startsWith("/");
    case "Edit":
    case "MultiEdit":
    case "Read":
    case "Write":
      return field(input, "file_path")?.startsWith("/") === false;
    case "NotebookEdit":
      return field(input, "notebook_path")?.startsWith("/") === false;
    default:
      return false;
  }
}

/**
 * Whether an allow given for a call made in `given` is for the same call made
 * in `now`. A folder outside the workspace (null), or one nobody named, is
 * not known to be the same one.
 */
export function allowCoversFolder(
  tool: string,
  input: unknown,
  given: string | null | undefined,
  now: string | null | undefined,
): boolean {
  return (
    !dependsOnFolder(tool, input) ||
    (typeof given === "string" && given === now)
  );
}

const inCode = (char: string) => `\\u{${char.codePointAt(0)?.toString(16)}}`;

/** A path or a name on one line, what a person would not see spelled out. */
const pathLine = (path: string): string =>
  spelledOut(path).replace(/[\n\t]/g, inCode);

function shownFolder(folder: string): string {
  if (folder === WORKSPACE_ROOT) return folder;
  return clip(`${pathLine(folder)}/`, TARGET_MAX);
}

function pathField(input: unknown, key: string): string | null {
  const path = field(input, key);
  return path === null ? null : pathLine(path);
}

/**
 * What draws nothing, reorders the rest or only looks like a space. A line
 * break and a tab show as what they are, and emoji are built on the joiner
 * and the two selectors.
 */
const UNSEEN =
  /(?!\n|\t|\u200d|\ufe0e|\ufe0f)[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/gu;

/** A text with what a person would not see spelled out. */
export const spelledOut = (text: string): string =>
  text.replace(UNSEEN, inCode);

const COMMAND_TOOLS: ReadonlySet<string> = new Set(["Bash", "Monitor"]);

/** Whether the tool runs a shell command: what a person allows is that one. */
export const runsCommand = (tool: string): boolean => COMMAND_TOOLS.has(tool);

/**
 * The command a request asks to run, whole and as written, but for the
 * characters nobody could see: what is read is what runs. Null when the
 * request runs no command.
 */
export function shownCommand(tool: string, input: unknown): string | null {
  if (!runsCommand(tool)) return null;
  const command = content(input, "command");
  return command === null ? null : spelledOut(command);
}

/** A command on one line, with "…" where the line leaves some of it out. */
function commandLine(command: string | null): string | null {
  if (command === null) return null;
  const whole = command.trim();
  const end = whole.indexOf("\n");
  return end === -1
    ? clip(whole, TARGET_MAX)
    : `${clip(whole.slice(0, end).trimEnd(), TARGET_MAX - 2)
        .replace(/…$/, "")
        .trimEnd()} …`;
}

/**
 * The plain-words line a card shows over a tool's raw input: what the tool
 * does and what it does it to, with the named values under it. It helps a
 * person decide; the raw input still goes with it, folded. Never throws.
 */
export function presentPendingRequest(
  tool: string,
  input: unknown,
  context: ToolRequestContext = {},
): ToolRequestPresentation {
  const presented = lineOf(tool, input, context);
  const details = detailsOf(tool, input);
  const { folder } = context;
  return {
    ...presented,
    ...(folder === undefined || !dependsOnFolder(tool, input)
      ? {}
      : { folder: folder === null ? null : shownFolder(folder) }),
    ...(details.length === 0 ? {} : { details }),
  };
}

function lineOf(
  tool: string,
  input: unknown,
  context: ToolRequestContext,
): ToolRequestPresentation {
  const of = (
    name: ToolVerb,
    target: string | null,
    excerpt: string | null = null,
  ): ToolRequestPresentation => ({
    verb: verb(name),
    target: target === null ? null : clip(target, TARGET_MAX),
    excerpt: excerptOf(excerpt),
  });
  // What runs, never what the agent says of it: that is a detail beside it.
  if (runsCommand(tool)) {
    return of("runCommand", commandLine(shownCommand(tool, input)));
  }
  switch (tool) {
    case "Edit":
    case "MultiEdit":
      return of("editFile", pathField(input, "file_path"), editedText(input));
    case "NotebookEdit":
      return of(
        "editFile",
        pathField(input, "notebook_path"),
        content(input, "new_source"),
      );
    case "Write":
      return of(
        "writeFile",
        pathField(input, "file_path"),
        content(input, "content"),
      );
    case "Read":
      return of("readFile", pathField(input, "file_path"));
    case "Glob":
      return of("findFiles", field(input, "pattern"));
    case "Grep":
      return of("searchContents", field(input, "pattern"));
    case "WebFetch":
      return of("readWebPage", webTarget(field(input, "url")));
    case CONFIRMED_WEB_READ_REQUEST_TOOL:
      return of("readWebPage", webTarget(field(input, "address")));
    case "WebSearch":
      return of("searchWeb", field(input, "query"));
    case THREAD_POST_REQUEST_TOOL:
      return of("postToThread", null, content(input, "text"));
    case CONFIRMED_HAND_OFF_REQUEST_TOOL:
      return of(
        "handOffWork",
        context.agent ?? field(input, "agent_id"),
        content(input, "request"),
      );
    case CONFIRMED_ANSWER_REQUEST_TOOL:
      return of("answerAgent", context.agent ?? null, content(input, "answer"));
    case SEND_DRAFT_REQUEST_TOOL:
      return of(
        context.draft?.to === "agent" ? "askNewSession" : "writeToSession",
        context.draft?.name ?? null,
        content(input, "message"),
      );
  }
  const github = githubPresentation(tool, input, context);
  if (github !== null) {
    return {
      verb: github.verb,
      target: clip(github.target, TARGET_MAX),
      excerpt: null,
    };
  }
  const named = mcpToolParts(tool);
  if (named !== null) {
    return { verb: verb("useMcpTool", named), target: null, excerpt: null };
  }
  return { verb: verb("useTool", { tool }), target: null, excerpt: null };
}
