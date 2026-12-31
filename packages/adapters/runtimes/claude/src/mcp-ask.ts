import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  type CallToolResult,
  isJSONRPCErrorResponse,
  isJSONRPCResultResponse,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import {
  MCP_CONFIRM_MESSAGE_MAX_LENGTH,
  type McpConfirmRequest,
  mcpConfirmRequestSchema,
} from "@werft-ai/contracts";
import {
  type AgentError,
  agentError,
  agentErrorJson,
} from "@werft-ai/contracts/agent-error";
import { sha256Hex } from "@werft-ai/system/mcp-confirm";
import type { FileContent } from "./mcp-files.ts";

/** The revision in which a server asks by answering a call with a question. */
const ASKING_REVISION = "2026-07-28";
const META = "io.modelcontextprotocol";
const MISSING_CLIENT_CAPABILITY = -32021;
/** How often one call may come back with a question or a wait. */
const ROUNDS = 3;

/** A server's question about one tool call, for a person to answer. */
export type McpAsk = {
  /** The engine's id of the call. */
  toolUseId: string;
  /** The call as the model made it: a file is its path. */
  tool: string;
  input: Record<string, unknown>;
  confirm: McpConfirmRequest;
  signal: AbortSignal;
};

/** `refused` is what the model is told. */
export type McpAskAnswer = { choice: string } | { refused: AgentError };

export type McpAskHost = {
  ask(ask: McpAsk): Promise<McpAskAnswer>;
  /**
   * Whether a person allowed this very call before it goes out, as a tool of
   * `asks` needs. Yes once: in a run nobody answers in, never.
   */
  takeAllowed?: ((toolUseId: string) => boolean) | undefined;
  /** What the server writes its question in. */
  language?: string;
};

/**
 * Whether a server refused a call because the client cannot be asked. It has
 * done nothing then: the same call can be sent again by a client that can.
 */
export const wantsToAsk = (error: unknown) =>
  error instanceof McpError && error.code === MISSING_CLIENT_CAPABILITY;

/**
 * `fetch` for the SDK's transport, which reads a JSON-RPC error only from a
 * 200: one that came as a 400 is handed on as one, so its code is kept.
 */
export async function fetchReadingRefusals(
  url: string | URL,
  init?: RequestInit,
): Promise<Response> {
  const response = await fetch(url, init);
  if (response.status !== 400) return response;
  const body = await response.text();
  let refusal: unknown;
  try {
    refusal = JSON.parse(body);
  } catch {
    // Not JSON: the refusal of something on the way.
  }
  return isJSONRPCErrorResponse(refusal)
    ? Response.json(refusal)
    : new Response(body, { status: 400, headers: response.headers });
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

type Result = Record<string, unknown>;

/** One `tools/call` of the asking revision: no handshake, one exchange. */
async function exchange(
  server: { url: string; token: string },
  params: { name: string } & Record<string, unknown>,
  options: { language?: string | undefined; signal: AbortSignal },
): Promise<Result> {
  const transport = new StreamableHTTPClientTransport(new URL(server.url), {
    fetch: fetchReadingRefusals,
    requestInit: {
      headers: {
        authorization: `Bearer ${server.token}`,
        "mcp-protocol-version": ASKING_REVISION,
        "mcp-method": "tools/call",
        "mcp-name": params.name,
        ...(options.language === undefined
          ? {}
          : { "accept-language": options.language }),
      },
    },
  });
  const { signal } = options;
  let onAbort: (() => void) | undefined;
  try {
    return await new Promise<Result>((resolve, reject) => {
      onAbort = () => reject(new Error("The call was given up"));
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort, { once: true });
      transport.onmessage = (message) => {
        if (isJSONRPCResultResponse(message)) resolve(message.result);
        if (isJSONRPCErrorResponse(message)) {
          const { code, message: said, data } = message.error;
          reject(new McpError(code, said, data));
        }
      };
      (transport as Transport)
        .start()
        .then(() =>
          transport.send({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              ...params,
              _meta: {
                [`${META}/protocolVersion`]: ASKING_REVISION,
                // Servers name the client in what they ask a person.
                [`${META}/clientInfo`]: { name: "Werft", version: "1" },
                [`${META}/clientCapabilities`]: { elicitation: { form: {} } },
              },
            },
          }),
        )
        .catch(reject);
    });
  } finally {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
    await transport.close();
  }
}

const textOf = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

/**
 * The server's question as one choice among its own options, or null for one
 * a card cannot show whole: another kind of form, or more than it holds.
 */
function confirmOf(
  server: string,
  [key, request]: [string, unknown],
  state: string | undefined,
  contents: readonly FileContent[],
): McpConfirmRequest | null {
  if (!isRecord(request) || request.method !== "elicitation/create") {
    return null;
  }
  const params = isRecord(request.params) ? request.params : {};
  const { mode = "form", message, requestedSchema: form } = params;
  if (mode !== "form" || !isRecord(form) || !isRecord(form.properties)) {
    return null;
  }
  const [field, ...more] = Object.keys(form.properties);
  if (field === undefined || more.length > 0) return null;
  const asked = form.properties[field];
  if (!isRecord(asked) || asked.type !== "string") return null;
  const names = Array.isArray(asked.enumNames) ? asked.enumNames : [];
  const options = Array.isArray(asked.enum)
    ? asked.enum.map((value, index) => ({
        value,
        label: textOf(names[index]) ?? value,
      }))
    : Array.isArray(asked.oneOf)
      ? asked.oneOf.filter(isRecord).map(({ const: value, title }) => ({
          value,
          label: textOf(title) ?? value,
        }))
      : [];
  const words = [textOf(message), textOf(asked.title)].filter(
    (text, index, all) => text !== undefined && all.indexOf(text) === index,
  );
  const said = words.join("\n\n");
  if (said.length > MCP_CONFIRM_MESSAGE_MAX_LENGTH) return null;
  const parsed = mcpConfirmRequestSchema.safeParse({
    server,
    message: said,
    options,
    key,
    field,
    state_sha256: state === undefined ? null : sha256Hex(state),
    contents,
  });
  return parsed.success ? parsed.data : null;
}

/** Beside a no that stands: calling again would put it to a person again. */
const AFTER_NO =
  "Do not make this call again, and do not reach the same result another way. Go on with the rest of the task, and at the end say in one line what was not done and why.";

const NOBODY_THERE = agentError("ROUTINE_ASKS_NO_ONE", {
  fill: { rule: "" },
}).code;

/**
 * `fileInstead`: the server's own words say to hand over a file where nobody
 * was there to answer, which is no way around a person's no.
 */
const told = (refused: AgentError, fileInstead: boolean) =>
  [
    agentErrorJson(refused),
    ...(refused.next === "stop" &&
    !(fileInstead && refused.code === NOBODY_THERE)
      ? [AFTER_NO]
      : []),
  ].map((text) => ({ type: "text" as const, text }));

/**
 * A tool call to a server that asks: what it asks is put to a person, and the
 * same call goes out again with their choice. Whatever a person did not
 * choose is declined, never left open or picked for them.
 */
export async function callThatAsks(
  server: {
    name: string;
    url: string;
    token: string;
    fileInstead?: boolean | undefined;
  },
  call: {
    toolUseId: string | undefined;
    engineTool: string;
    input: Record<string, unknown>;
    name: string;
    /** With the files' contents in place. */
    args: Record<string, unknown>;
    contents: readonly FileContent[];
  },
  host: McpAskHost,
  signals: { call: AbortSignal; exchange: () => AbortSignal },
): Promise<CallToolResult> {
  const sent = { name: call.name, arguments: call.args };
  const send = (more: Record<string, unknown>) =>
    exchange(
      server,
      { ...sent, ...more },
      { language: host.language, signal: signals.exchange() },
    );
  let result = await send({});
  for (let round = 0; result.resultType === "input_required"; round += 1) {
    const state = textOf(result.requestState);
    const back = state === undefined ? {} : { requestState: state };
    const asked = Object.entries(
      isRecord(result.inputRequests) ? result.inputRequests : {},
    );
    // Nothing to answer: the server only wants the call again.
    if (asked.length === 0 && round < ROUNDS) {
      result = await send(back);
      continue;
    }
    const [question] = asked;
    const confirm =
      asked.length === 1 && question !== undefined && round < ROUNDS
        ? confirmOf(server.name, question, state, call.contents)
        : null;
    const answer: McpAskAnswer =
      confirm === null || call.toolUseId === undefined
        ? {
            refused: agentError("MCP_NOT_CONFIRMED", {
              fill: {
                why: "What it asked cannot be shown to a person here, so nobody was asked",
              },
            }),
          }
        : await host.ask({
            toolUseId: call.toolUseId,
            tool: call.engineTool,
            input: call.input,
            confirm,
            signal: signals.call,
          });
    if ("choice" in answer && confirm !== null) {
      result = await send({
        ...back,
        inputResponses: {
          [confirm.key]: {
            action: "accept",
            content: { [confirm.field]: answer.choice },
          },
        },
      });
      continue;
    }
    const settled = await send({
      ...back,
      inputResponses: Object.fromEntries(
        asked.map(([key]) => [key, { action: "decline" }]),
      ),
    }).catch((): Result => ({ isError: true }));
    const { content } = settled as Partial<CallToolResult>;
    return {
      isError:
        settled.isError === true || settled.resultType === "input_required",
      content: [
        ...(Array.isArray(content) ? content : []),
        ...("refused" in answer
          ? told(answer.refused, server.fileInstead === true)
          : []),
      ],
    };
  }
  const { resultType: _, ...complete } = result;
  return { content: [], ...complete };
}
