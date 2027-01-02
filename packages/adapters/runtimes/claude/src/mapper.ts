import {
  ENGINE_REQUEST_FAILED,
  MCP_SERVER_LEFT_OUT_SUBTYPE,
  type McpServerLeftOutFor,
  type PendingQuestion,
  type QuestionAnswer,
  type SessionEvent,
  sessionEventSchema,
} from "@werft-ai/contracts";
import { CLAUDE_AGENT_SDK_VERSION } from "@werft-ai/runtime-claude-codec";
import {
  countSecretShapes,
  inOneLimit,
  maskAnswer,
  maskForReader,
  maskOrWithhold,
  redactWhole,
} from "@werft-ai/system";

import type {
  AgentFrame,
  EngineRule,
  NativeEnvelope,
  NativeSdkMessage,
} from "./driver.ts";

export const TOOL_DESCRIPTION_MAX_CODE_POINTS = 200;

/**
 * For the checks of one message. This process serves one run and no requests,
 * and what it leaves out of an event is never read again.
 */
const CHECK_LIMIT_MS = 2_000;

/**
 * `toolDescriptions` are what the MCP relays were told of their tools, by
 * engine name, when `message` is the engine's init. The engine itself names
 * its tools there but describes none, not even in `mcpServerStatus()`.
 * `notRun` says of a call whose result `message` carries that the call never
 * ran (TurnLedger.notRun): its result event is marked `not_run`.
 */
export function frameFromNativeMessage(
  native: NativeSdkMessage,
  correlationId: string,
  cursor: string,
  toolDescriptions?: ReadonlyMap<string, string>,
  notRun?: (toolUseId: string) => boolean,
): AgentFrame {
  const message = native.type === "user" ? withoutFileBytes(native) : native;
  const envelope: NativeEnvelope = {
    correlation_id: correlationId,
    message: sanitizeNativeMessage(message),
    schema_version: "sdk-envelope/v1",
    sdk_version: CLAUDE_AGENT_SDK_VERSION,
  };
  const events = projectPublicEvents(
    envelope,
    cursor,
    toolDescriptions,
    notRun,
  );
  const masked = inOneLimit(
    () => countSecretShapes(shownContent(message)),
    CHECK_LIMIT_MS,
  );
  return {
    envelope,
    events,
    ...(masked === 0 ? {} : { maskedSecrets: masked }),
  };
}

/**
 * `value` with each picture or document a tool returned as its kind and size,
 * such as `[PNG 358 KB]`: the model has the bytes, and no reader of an event
 * shows them.
 */
function withoutFileBytes<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutFileBytes) as T;
  const block = record(value);
  if (block === undefined) return value;
  const source = record(block.source);
  if (source?.type === "base64" && typeof source.data === "string") {
    const kind = String(source.media_type).split("/").at(-1)?.toUpperCase();
    const kilobytes = Math.ceil(
      Buffer.byteLength(source.data, "base64") / 1024,
    );
    return { type: "text", text: `[${kind} ${kilobytes} KB]` } as T;
  }
  return Object.fromEntries(
    Object.entries(block).map(([key, item]) => [key, withoutFileBytes(item)]),
  ) as T;
}

/**
 * The content blocks `projectPublicEvents` shows. The engine's other copies
 * of them would count the same value again.
 */
function shownContent(message: NativeSdkMessage): unknown[] {
  const content = record(message.message)?.content;
  if (!Array.isArray(content)) return [];
  if (message.type === "assistant") {
    return typeof message.error === "string" ? [] : content;
  }
  return message.type === "user"
    ? content.filter((block) => record(block)?.type === "tool_result")
    : [];
}

export function isEngineInit(message: NativeSdkMessage): boolean {
  return message.type === "system" && message.subtype === "init";
}

export function sanitizeNativeMessage(
  message: NativeSdkMessage,
): NativeSdkMessage {
  return inOneLimit(() => maskOrWithhold(message), CHECK_LIMIT_MS);
}

/** Throws `SecretFilterError` when a text in it could not be checked. */
export function redactToolInput(
  input: Record<string, unknown>,
): Record<string, unknown> {
  return redactWhole(input);
}

export function projectPublicEvents(
  envelope: NativeEnvelope,
  cursor: string,
  toolDescriptions?: ReadonlyMap<string, string>,
  notRun?: (toolUseId: string) => boolean,
): SessionEvent[] {
  const message = envelope.message;
  if (message.type === "assistant") {
    if (typeof message.error === "string") {
      return [
        event(cursor, "error", {
          code: message.error,
          message: ENGINE_REQUEST_FAILED,
        }),
      ];
    }
    const nativeMessage = record(message.message);
    const content = Array.isArray(nativeMessage?.content)
      ? nativeMessage.content
      : [];
    return content.map((block, index) => {
      const safeBlock = record(block) ?? { type: "unknown" };
      return event(
        `${cursor}:${index}`,
        safeBlock.type === "tool_use" ? "tool_use" : "assistant",
        {
          type: "assistant",
          message: { ...nativeMessage, content: [safeBlock] },
          parent_tool_use_id:
            typeof message.parent_tool_use_id === "string"
              ? message.parent_tool_use_id
              : null,
        },
      );
    });
  }
  if (message.type === "user") {
    const nativeMessage = record(message.message);
    if (!Array.isArray(nativeMessage?.content)) return [];
    return nativeMessage.content.flatMap((block, index) => {
      const safeBlock = record(block);
      if (safeBlock?.type !== "tool_result") return [];
      const id = safeBlock.tool_use_id;
      // The engine's own block says only that the call ended in an error.
      const data =
        typeof id === "string" && notRun?.(id) === true
          ? { ...safeBlock, not_run: true }
          : safeBlock;
      return [event(`${cursor}:${index}`, "tool_result", data)];
    });
  }
  if (message.type === "result") {
    return [
      event(cursor, "result", {
        type: "result",
        subtype:
          typeof message.subtype === "string" ? message.subtype : "unknown",
        session_id:
          typeof message.session_id === "string"
            ? message.session_id
            : "unknown-session",
        is_error: message.is_error,
        stop_reason: message.stop_reason,
        terminal_reason: message.terminal_reason,
        usage: message.usage,
      }),
    ];
  }
  if (message.type === "stream_event") return [];
  if (message.type === "system" && message.subtype === "mirror_error") {
    return [
      event(cursor, "error", {
        code: "mirror_error",
        message: "Agent SDK transcript mirror failed",
      }),
    ];
  }
  if (isEngineInit(message)) {
    return [
      event(cursor, "system", {
        type: "system",
        subtype: "init",
        tools: inOneLimit(
          () => toolCatalog(message.tools, toolDescriptions),
          CHECK_LIMIT_MS,
        ),
      }),
    ];
  }
  if (message.type === "system") {
    return [
      event(cursor, "system", {
        type: "system",
        subtype:
          typeof message.subtype === "string" ? message.subtype : "unknown",
        // What the engine is busy with, such as summarizing the conversation.
        ...(message.subtype === "status" &&
        (typeof message.status === "string" || message.status === null)
          ? { status: message.status }
          : {}),
      }),
    ];
  }
  return [
    event(cursor, "system", {
      type: "system",
      subtype: "sdk_event",
      native_type: message.type,
      schema_version: envelope.schema_version,
      sdk_version: envelope.sdk_version,
      correlation_id: envelope.correlation_id,
    }),
  ];
}

/** The public warning that an approver's note never reached the model. */
export function noteUndeliveredEvent(
  id: string,
  tool: string,
  toolUseId: string,
  why: string,
): SessionEvent {
  return event(id, "system", {
    type: "system",
    subtype: "warning",
    message: `The approver's instruction for the ${tool} call ${toolUseId} was not handed to the model: ${why}`,
  });
}

/** That a turn runs without an MCP server's tools (`mcpServerLeftOutOf`). */
export function mcpServerLeftOutEvent(
  id: string,
  server: string,
  reason: McpServerLeftOutFor,
): SessionEvent {
  return event(id, "system", {
    type: "system",
    subtype: MCP_SERVER_LEFT_OUT_SUBTYPE,
    server,
    reason,
  });
}

export const QUESTION_TOOL = "AskUserQuestion";

/**
 * What people are shown of an approval request, redacted. Redaction keeps the
 * shape, so question and option ids still name the unredacted questions an
 * answer is turned back into. A question with nothing to show is asked as a
 * permission. Throws `SecretFilterError` when the input could not be checked:
 * nobody is asked about what they cannot be shown.
 */
export function approvalView(
  tool: string,
  input: Record<string, unknown>,
):
  | { kind: "permission"; display: Record<string, unknown> }
  | { kind: "question"; questions: PendingQuestion[] } {
  const questions = tool === QUESTION_TOOL ? questionsOf(input) : null;
  return questions === null
    ? {
        kind: "permission",
        display: personView(input),
      }
    : {
        kind: "question",
        questions: inOneLimit(() => maskAnswer(questions), CHECK_LIMIT_MS),
      };
}

/** Throws `SecretFilterError` when a text in it could not be checked. */
export function personView<T>(value: T): T {
  return inOneLimit(() => maskForReader(value), CHECK_LIMIT_MS);
}

/**
 * The rules a person is asked to keep allowing, as they are shown: the same
 * redaction as the tool input. What the engine gets back is built from the
 * run's own copy, never from this one.
 */
export function rememberView(rules: readonly EngineRule[]): EngineRule[] {
  return inOneLimit(
    () => maskForReader(rules.map((rule) => ({ ...rule }))),
    CHECK_LIMIT_MS,
  );
}

/** The SDK takes answers on the tool input, keyed by each question as asked. */
export function sdkAnswers(
  input: Record<string, unknown>,
  answers: readonly QuestionAnswer[],
): Record<string, string> {
  return Object.fromEntries(
    (questionsOf(input) ?? []).flatMap((question) => {
      const answer = answers.find(
        (item) => item.question_id === question.question_id,
      );
      return answer === undefined
        ? []
        : [[question.prompt, answerText(question, answer)]];
    }),
  );
}

function answerText(question: PendingQuestion, answer: QuestionAnswer): string {
  const labels = answer.selected_option_ids.map(
    (id) =>
      question.options.find((candidate) => candidate.option_id === id)?.label ??
      id,
  );
  if (answer.free_text !== undefined) labels.push(answer.free_text);
  return labels.join(", ");
}

// A person must read a question as the model asked it: a control character
// (line breaks and tabs aside) can hide or reorder what a card shows, and a
// prompt past this length does not fit one.
const QUESTION_PROMPT_MAX_CODE_POINTS = 2000;
const HIDDEN_CONTROL = /(?![\t\n\r])\p{Cc}/u;
// A NUL hides nothing on a card: the API stores each as the replacement
// character, so a question holding one is still asked.
const NUL = String.fromCharCode(0);

function unreadable(question: PendingQuestion): boolean {
  return (
    [...question.prompt].length > QUESTION_PROMPT_MAX_CODE_POINTS ||
    [question.prompt, ...question.options.map((option) => option.label)].some(
      (text) => HIDDEN_CONTROL.test(text.replaceAll(NUL, "")),
    )
  );
}

/**
 * The questions an AskUserQuestion input asks, or null when it carries none
 * to show or one a person could not read as asked. Ids are positional so an
 * answer can only name a question and an option that was offered.
 */
function questionsOf(input: Record<string, unknown>): PendingQuestion[] | null {
  const raw = input.questions;
  if (!Array.isArray(raw)) return null;
  const questions = raw.flatMap((value, index) => {
    if (value === null || typeof value !== "object") return [];
    const item = value as Record<string, unknown>;
    const prompt = typeof item.question === "string" ? item.question : null;
    if (prompt === null) return [];
    const options = Array.isArray(item.options) ? item.options : [];
    return [
      {
        question_id: `q${index}`,
        prompt,
        options: options.flatMap((option, position) => {
          const label =
            option !== null &&
            typeof option === "object" &&
            typeof (option as Record<string, unknown>).label === "string"
              ? ((option as Record<string, unknown>).label as string)
              : null;
          return label === null
            ? []
            : [{ option_id: `q${index}o${position}`, label }];
        }),
        multi_select: item.multiSelect === true,
        allow_free_text: true,
      },
    ];
  });
  return questions.length > 0 && !questions.some(unreadable) ? questions : null;
}

/**
 * The engine's tools by name, each MCP tool with its server's description.
 * A description is server-supplied text, so it is redacted like any engine
 * output, kept to one line and cut to TOOL_DESCRIPTION_MAX_CODE_POINTS.
 */
function toolCatalog(
  names: unknown,
  descriptions: ReadonlyMap<string, string> | undefined,
): { name: string; description?: string }[] {
  return (Array.isArray(names) ? names : [])
    .filter((name): name is string => typeof name === "string" && name !== "")
    .map((name) => {
      const given = descriptions?.get(name);
      const description =
        given === undefined ? undefined : descriptionLine(given);
      return description === undefined ? { name } : { name, description };
    });
}

function descriptionLine(text: string): string | undefined {
  const line = maskOrWithhold(text)
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
  const points = [...line];
  if (points.length <= TOOL_DESCRIPTION_MAX_CODE_POINTS) {
    return line === "" ? undefined : line;
  }
  return `${points
    .slice(0, TOOL_DESCRIPTION_MAX_CODE_POINTS - 1)
    .join("")
    .trimEnd()}…`;
}

function event(
  id: string,
  eventName: SessionEvent["event"],
  data: unknown,
): SessionEvent {
  return sessionEventSchema.parse({ id, event: eventName, data });
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}
