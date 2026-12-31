import {
  type AgentError,
  agentErrorJson,
  wrongInputError,
} from "@werft-ai/contracts/agent-error";
import { z } from "zod";

/** The one exchange a call belongs to: the session and attempt its grant names. */
export type WerftMcpCall = {
  sessionId: string;
  attemptId: string;
  requestId: string;
};

export type WerftMcpToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/**
 * A tool of the built-in `werft` server. Only reports, look-around proposals,
 * progress notes, a move to a code channel, files of the session's Slack
 * thread, waits, handoffs, what a turn says it needs of its person's accounts,
 * the routines of the assistant's person and posts to a personal session's
 * thread write to Werft.
 * Every tool answers with no secret value: a token, a key or a credential is never part of a
 * result, only whether one is set. The server masks what looks like one on
 * the way out, as a second line and not as the way to keep it out.
 */
export type WerftMcpTool<Call = WerftMcpCall> = {
  name: string;
  /** When to use it, what it returns and what it never returns, with example questions. */
  description: string;
  /** JSON Schema of the arguments; an object at its root. */
  inputSchema: Record<string, unknown>;
  /** Writes in Werft: listed without the read-only hint. */
  writes?: true;
  /**
   * An engine that leaves a server's tools to a search sends this one whole
   * from the first request all the same. For the few a model must see before
   * it knows to look for them.
   */
  loadedAtStart?: true;
  /**
   * Whether the call's session sees the tool, asked on every list and every
   * call: a session it is not available to finds no such tool. Every
   * session sees a tool without it.
   */
  availableTo?(call: Call): Promise<boolean>;
  /**
   * The engine's permission stage judges every call of it (a person, or auto
   * mode's classifier): a claim never names it in `trusted`. A session that
   * gets one has it in its run's own tool list (`sessionRuntimeConfig`).
   */
  judged?: true;
  /**
   * Whether a person approves every call of it in this session, asked as
   * the tool is listed to the attempt's engine: the entry is marked so the
   * engine asks whatever its permission mode. An engine reads the entry
   * when it starts and keeps it, so the tool holds its calls to what it
   * answered here. Absent, the entry carries no mark.
   */
  asksPerson?(call: Call): Promise<boolean>;
  call(args: unknown, call: Call): Promise<WerftMcpToolResult>;
};

export type WerftMcpResource = {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
};

export type WerftMcpResourceTemplate = {
  uriTemplate: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
};

export type WerftMcpResourceContents = {
  uri: string;
  mimeType?: string;
  text: string;
};

export type WerftMcpResources = {
  list(call: WerftMcpCall): Promise<readonly WerftMcpResource[]>;
  templates?: readonly WerftMcpResourceTemplate[];
  /** The contents of `uri`, or null when the URI is not one of this part's. */
  read(
    uri: string,
    call: WerftMcpCall,
  ): Promise<readonly WerftMcpResourceContents[] | null>;
};

export type WerftMcpPromptMessage = {
  role: "user" | "assistant";
  content: { type: "text"; text: string };
};

export type WerftMcpPrompt = {
  name: string;
  title?: string;
  description: string;
  arguments?: readonly {
    name: string;
    description?: string;
    required?: boolean;
  }[];
  get(
    args: Readonly<Record<string, string>>,
    call: WerftMcpCall,
  ): Promise<{ description?: string; messages: WerftMcpPromptMessage[] }>;
};

/**
 * What one area adds to the built-in `werft` server. The server's
 * capabilities, lists and the tool names a claim trusts all follow from the
 * parts it is made with, so an area adds to its own part and nothing else.
 */
export type WerftMcpPart = {
  tools?: readonly WerftMcpTool[];
  resources?: WerftMcpResources;
  prompts?: readonly WerftMcpPrompt[];
  /**
   * What the handshake says to this call's session after the server's own
   * instructions; null for a session it has nothing to say to.
   */
  instructions?(call: WerftMcpCall): Promise<string | null>;
};

/** What every part is made with. */
export type WerftMcpPartContext = {
  /** The Werft version this image was built as (`werftVersionOf`). */
  version: string;
};

/** What a call that did nothing, or not all it was asked, answers. */
export const errorResult = (error: AgentError): WerftMcpToolResult => ({
  isError: true,
  content: [{ type: "text", text: agentErrorJson(error) }],
});

/** The same value as text for the model and as the structured result. */
export const jsonResult = (
  value: Record<string, unknown>,
): WerftMcpToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  structuredContent: value,
});

/** The JSON Schema a model is given of a tool's arguments. */
export function toolInputSchema(input: z.ZodType): Record<string, unknown> {
  const { $schema: _, ...schema } = z.toJSONSchema(input, {
    io: "input",
    unrepresentable: "any",
    override: ({ jsonSchema }) => {
      // It says over again, at length, what `format` says.
      if (jsonSchema.format !== undefined) delete jsonSchema.pattern;
    },
  });
  return { type: "object", ...schema };
}

/** A tool whose arguments are parsed with `input` before `call` sees them. */
export function werftTool<Input extends z.ZodType, Call = WerftMcpCall>(tool: {
  name: string;
  description: string;
  input: Input;
  call(args: z.infer<Input>, call: Call): Promise<WerftMcpToolResult>;
}): WerftMcpTool<Call> {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: toolInputSchema(tool.input),
    async call(args, call) {
      const parsed = tool.input.safeParse(args ?? {});
      if (!parsed.success) {
        return errorResult(wrongInputError(parsed.error.issues));
      }
      return tool.call(parsed.data, call);
    },
  };
}
