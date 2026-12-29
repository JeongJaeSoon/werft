import {
  type FakeReply,
  type RecordedRequest,
  textReply,
  toolReply,
} from "./anthropic.ts";
import type { RequestCost } from "./bucket.ts";

/**
 * A Messages API whose script rides in the prompt, so a
 * long-running fake can serve any scenario without knowing it: a user text
 * block reading `GATE-SPEC {"id":…,"steps":[…],"final":…}` is the plan, and
 * the number of tool results after it says which step comes next. The Agent
 * tool's prompt carries its own spec, which is how a subagent gets one.
 *
 * Side requests the engine makes without tools (titles, summaries) are
 * answered with the fallback text and never read a spec, even when they
 * quote one. A request without tools whose last user message carries
 * `CALL-SPEC {"id":…,"reply":…}` (a conversation call's) gets that reply.
 */

export const SPEC_MARKER = "GATE-SPEC ";
export const CALL_SPEC_MARKER = "CALL-SPEC ";

/**
 * A conversation call's script: `reply` answers it, after `steps` when
 * there are any, each a tool call the reply asks for whether or not the
 * request offered that tool, one per call after the spec's prompt.
 */
export type CallSpec = {
  id: string;
  reply: string;
  delayMs?: number;
  steps?: GateStep[];
  /** Tokens each reply reports, and what a FAKE_MESSAGES_BUCKET takes for the call. */
  usage?: { input_tokens: number; output_tokens: number };
  /** The order class a bucket counts the call under (bucket.ts). */
  class?: number;
};

export type GateStep = {
  delayMs?: number;
  /** Streams the call's head at once and the rest this much later (FakeReply.holdMs). */
  holdMs?: number;
  /** An empty delta this often while `holdMs` holds (FakeReply.holdBeatMs). */
  holdBeatMs?: number;
  input: Record<string, unknown>;
  /**
   * More of the input, read from the conversation: each value is a pattern,
   * and the field takes the first group of its first match in the user
   * texts, each up to its spec (which holds the pattern itself), or else in
   * the newest tool result that matches. For an id only the prompt or an
   * earlier step can tell; no match leaves it out.
   */
  read?: Record<string, string>;
  tool: string;
  /** What auto mode's check says of this call (FakeReply.verdicts). */
  verdict?: "flagged" | "not_flagged" | "unavailable";
};

export type GateSpec = {
  final: string;
  finalDelayMs?: number;
  id: string;
  steps: GateStep[];
  /**
   * Tokens each scripted reply reports. `{}` has the Messages fake name no
   * count at all, as some gateways answer.
   */
  usage?: { input_tokens: number; output_tokens: number };
  /** The order class a bucket counts the calls under (bucket.ts). */
  class?: number;
  /**
   * A text to look for in what the model was sent, as base64 so that the
   * prompt carrying this spec does not hold the text itself. The final
   * answer then ends with ` [probe:found]` or ` [probe:missing]`: how a
   * session shows what its engine put in front of the model (an MCP server's
   * instructions, say) without the fake keeping request bodies.
   */
  probe?: string;
  /**
   * Each scripted reply opens with a signed thinking block
   * (`thinkingSignature`), which the engine must send back as it got it.
   */
  thinking?: boolean;
};

/** The signature the thinking block of a spec's step carries; not a real one. */
export function thinkingSignature(specId: string, step: number): string {
  return Buffer.from(`fake-signature:${specId}:${step}`).toString("base64");
}

type Message = { content: unknown; role: string };
type Block = { text?: string; type: string };

export type GateRequest = {
  at: string;
  hasTools: boolean;
  index: number;
  messages: unknown[];
  specId: string | null;
  step: number | null;
  system: unknown;
  /** Names of the tools the request offered. */
  tools: string[];
  /** When the client left before the answer ended: the engine was stopped, or the proxy cut the call. */
  cutAt?: string;
  /**
   * Names a tool search loaded: the `tool_reference` blocks the conversation's
   * tool results carry. A deferred tool is in front of the model only so.
   */
  found: string[];
  /** Whether the request held the text its spec's `probe` names; null with no probe. */
  probed: boolean | null;
};

function blocksOf(message: Message): Block[] {
  if (typeof message.content === "string") {
    return [{ type: "text", text: message.content }];
  }
  return Array.isArray(message.content) ? (message.content as Block[]) : [];
}

/** Tool names the conversation's tool results reference, in order, once each. */
function toolReferencesIn(messages: readonly Message[]): string[] {
  const names = new Set<string>();
  for (const message of messages) {
    if (message?.role !== "user") continue;
    for (const block of blocksOf(message)) {
      const { content } = block as { content?: unknown };
      if (block.type !== "tool_result" || !Array.isArray(content)) continue;
      for (const part of content as { tool_name?: unknown; type?: unknown }[]) {
        if (
          part?.type === "tool_reference" &&
          typeof part.tool_name === "string"
        ) {
          names.add(part.tool_name);
        }
      }
    }
  }
  return [...names];
}

/**
 * `base`, or the first `base_<n>` from 2 up that is not in `used`. The
 * engine drops a call whose id its history already holds, with its result,
 * so a spec sent again on a later turn would never get past its first step
 * under the ids the earlier turn used. Deterministic, so a retried request
 * gets the same id.
 */
export function unusedId(base: string, used: ReadonlySet<string>): string {
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}_${n}`)) n++;
  return `${base}_${n}`;
}

/** The ids of the tool calls the conversation already holds. */
function toolUseIdsIn(messages: readonly Message[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (message?.role !== "assistant") continue;
    for (const block of blocksOf(message)) {
      const { id } = block as { id?: unknown };
      if (block.type === "tool_use" && typeof id === "string") ids.add(id);
    }
  }
  return ids;
}

/** The latest spec in the conversation and how many tool results follow it. */
export function planOf(
  messages: readonly Message[],
): { spec: GateSpec; step: number } | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    // Last block first: after an interrupt the engine merges the cut-off
    // prompt and the next one into a single user message, and the newer
    // spec is the one being asked.
    const blocks = blocksOf(message);
    for (let at = blocks.length - 1; at >= 0; at--) {
      const block = blocks[at];
      if (block?.type !== "text" || block.text === undefined) continue;
      // The first marker: an Agent step's prompt carries the subagent's
      // spec inside this one, escaped as a JSON string. A conversation turn
      // that starts anew holds the messages before it, specs and all, ahead
      // of the line its own begins on.
      const marker = block.text.indexOf(
        SPEC_MARKER,
        block.text.lastIndexOf("\n[now] "),
      );
      if (marker < 0) continue;
      const spec = JSON.parse(
        firstJsonObject(block.text.slice(marker + SPEC_MARKER.length)),
      ) as GateSpec;
      let step = blocks
        .slice(at + 1)
        .filter((candidate) => candidate.type === "tool_result").length;
      for (const later of messages.slice(index + 1)) {
        if (later.role !== "user") continue;
        step += blocksOf(later).filter(
          (candidate) => candidate.type === "tool_result",
        ).length;
      }
      return { spec, step };
    }
  }
  return null;
}

/**
 * The id of every spec the conversation's user prompts carry, oldest first:
 * what the engine replayed to the model as history. A resumed session sends
 * its earlier prompts with the new one; a fresh one sends only the new one.
 */
export function specIdsIn(messages: readonly unknown[]): string[] {
  const ids: string[] = [];
  for (const message of messages as readonly Message[]) {
    if (message?.role !== "user") continue;
    for (const block of blocksOf(message)) {
      if (block.type !== "text" || block.text === undefined) continue;
      const marker = block.text.indexOf(SPEC_MARKER);
      if (marker < 0) continue;
      // A log reader, not a planner: a prompt that only mentions the marker
      // is skipped rather than failing the whole listing.
      try {
        const spec = JSON.parse(
          firstJsonObject(block.text.slice(marker + SPEC_MARKER.length)),
        ) as GateSpec;
        ids.push(spec.id);
      } catch {}
    }
  }
  return ids;
}

/**
 * What earlier replies the call sent back: the signatures of its thinking
 * blocks and the ids of its tool calls and of the results that answer them.
 */
export function carriedIn(messages: readonly unknown[]): {
  signatures: string[];
  tool_uses: string[];
  tool_results: string[];
} {
  const carried = {
    signatures: [] as string[],
    tool_uses: [] as string[],
    tool_results: [] as string[],
  };
  for (const message of messages as readonly Message[]) {
    for (const block of blocksOf(message)) {
      const { id, signature, tool_use_id } = block as {
        id?: unknown;
        signature?: unknown;
        tool_use_id?: unknown;
      };
      if (block.type === "thinking" && typeof signature === "string") {
        carried.signatures.push(signature);
      } else if (block.type === "tool_use" && typeof id === "string") {
        carried.tool_uses.push(id);
      } else if (
        block.type === "tool_result" &&
        typeof tool_use_id === "string"
      ) {
        carried.tool_results.push(tool_use_id);
      }
    }
  }
  return carried;
}

/**
 * The call spec in the text of the last user message that has text, and how
 * many tool results came after it; null when that text carries none.
 */
export function callPlanOf(
  messages: readonly Message[],
): { spec: CallSpec; step: number } | null {
  let step = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    const blocks = blocksOf(message);
    const texts = blocks.filter(
      (block) => block.type === "text" && block.text !== undefined,
    );
    if (texts.length === 0) {
      step += blocks.filter((block) => block.type === "tool_result").length;
      continue;
    }
    for (const block of texts) {
      const marker = block.text?.indexOf(CALL_SPEC_MARKER) ?? -1;
      if (marker < 0) continue;
      const spec = JSON.parse(
        firstJsonObject(
          (block.text ?? "").slice(marker + CALL_SPEC_MARKER.length),
        ),
      ) as CallSpec;
      return { spec, step };
    }
    return null;
  }
  return null;
}

/** Whether `carried` holds the text a spec's `probe` names; null with no probe. */
function probeIn(spec: GateSpec, carried: unknown): boolean | null {
  if (spec.probe === undefined) return null;
  // As JSON writes it, since `carried` is searched as JSON.
  const probed = JSON.stringify(
    Buffer.from(spec.probe, "base64").toString("utf8"),
  ).slice(1, -1);
  return JSON.stringify(carried ?? null).includes(probed);
}

/** A spec's final answer; with a `probe`, also whether `carried` holds the probed text. */
export function finalOf(spec: GateSpec, carried: unknown): string {
  const found = probeIn(spec, carried);
  if (found === null) return spec.final;
  return `${spec.final} [probe:${found ? "found" : "missing"}]`;
}

function inputOf(
  step: GateStep,
  messages: readonly Message[],
): Record<string, unknown> {
  const said = messages
    .filter((message) => message?.role === "user")
    .flatMap(blocksOf)
    .map((block) => block.text?.split(SPEC_MARKER)[0])
    .join("\n");
  const sources = [said, ...toolResultTextsIn(messages).reverse()];
  const read = Object.entries(step.read ?? {}).map(([field, pattern]) => [
    field,
    sources
      .map((source) => new RegExp(pattern).exec(source)?.[1])
      .find((value) => value !== undefined),
  ]);
  return { ...step.input, ...Object.fromEntries(read) };
}

/** What each tool result in the conversation says, in order. */
function toolResultTextsIn(messages: readonly Message[]): string[] {
  return messages
    .filter((message) => message?.role === "user")
    .flatMap(blocksOf)
    .filter((block) => block.type === "tool_result")
    .map((block) =>
      blocksOf({
        role: "user",
        content: (block as { content?: unknown }).content,
      })
        .map((part) => part.text ?? "")
        .join("\n"),
    );
}

/** The spec is followed by whatever the engine appends to a prompt. */
export function firstJsonObject(text: string): string {
  let depth = 0;
  let inString = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (char === "\\") index++;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return text.slice(0, index + 1);
  }
  // With what arrived: a shell that mangles the quoting (macOS bash 3.2)
  // sends the marker without the object.
  throw new Error(
    `unterminated ${SPEC_MARKER.trim()}, got: ${text.slice(0, 80)}`,
  );
}

/**
 * What a bucket takes for the request: the usage and class its spec
 * declares, found as `replyFor` finds the spec. A request with no spec, or
 * a spec that declares none, costs one request and no tokens.
 */
export function costOf(request: RecordedRequest): RequestCost {
  const spec = declaredSpecOf(request);
  return {
    input: spec?.usage?.input_tokens ?? 0,
    output: spec?.usage?.output_tokens ?? 0,
    class: typeof spec?.class === "number" ? spec.class : null,
  };
}

/** The id of the spec the request carries, found as `costOf` finds it; null for none. */
export function specIdOf(request: RecordedRequest): string | null {
  return declaredSpecOf(request)?.id ?? null;
}

function declaredSpecOf(
  request: RecordedRequest,
): { id: string; usage?: GateSpec["usage"]; class?: number } | undefined {
  const messages = (request.body.messages ?? []) as Message[];
  const hasTools = (request.body.tools ?? []).length > 0;
  try {
    return hasTools ? planOf(messages)?.spec : callPlanOf(messages)?.spec;
  } catch {
    // An unreadable spec fails in replyFor, where the request is answered.
    return undefined;
  }
}

export function replyFor(
  request: RecordedRequest,
  recorded: GateRequest[],
  fallback = "ok",
): Promise<FakeReply> | FakeReply {
  const messages = (request.body.messages ?? []) as Message[];
  const hasTools = (request.body.tools ?? []).length > 0;
  const plan = hasTools ? planOf(messages) : null;
  const call = hasTools ? null : callPlanOf(messages);
  recorded.push({
    at: new Date().toISOString(),
    hasTools,
    index: recorded.length,
    messages,
    specId: plan?.spec.id ?? call?.spec.id ?? null,
    step: plan?.step ?? call?.step ?? null,
    system: request.body.system,
    // A deferred tool is not in front of the model until a search loads it.
    tools: (request.body.tools ?? []).flatMap((tool) => {
      const { name, defer_loading } = tool as {
        defer_loading?: unknown;
        name?: unknown;
      };
      return typeof name === "string" && defer_loading !== true ? [name] : [];
    }),
    found: toolReferencesIn(messages),
    probed: plan && probeIn(plan.spec, [request.body.system, messages]),
  });
  const entry = recorded[recorded.length - 1];
  request.signal.addEventListener(
    "abort",
    () => {
      if (entry) entry.cutAt = new Date().toISOString();
    },
    { once: true },
  );
  if (call !== null) {
    const next = call.spec.steps?.[call.step];
    const reply =
      next === undefined
        ? textReply(call.spec.reply)
        : toolReply(
            next.tool,
            next.input,
            unusedId(
              `toolu_call_${call.spec.id}_${call.step}`,
              toolUseIdsIn(messages),
            ),
          );
    const counted =
      call.spec.usage === undefined
        ? reply
        : { ...reply, usage: call.spec.usage };
    const delayMs = next === undefined ? call.spec.delayMs : next.delayMs;
    return delayMs === undefined
      ? counted
      : Bun.sleep(delayMs).then(() => counted);
  }
  if (plan === null) return textReply(fallback);
  const { spec, step } = plan;
  const next = spec.steps[step];
  const toolUseId =
    next === undefined
      ? undefined
      : unusedId(`toolu_gate_${spec.id}_${step}`, toolUseIdsIn(messages));
  const scripted =
    next === undefined || toolUseId === undefined
      ? textReply(finalOf(spec, [request.body.system, messages]))
      : toolReply(next.tool, inputOf(next, messages), toolUseId);
  const reply = {
    ...scripted,
    ...(spec.thinking === true
      ? {
          content: [
            {
              type: "thinking" as const,
              thinking: `Step ${step} of ${spec.id}.`,
              signature: thinkingSignature(spec.id, step),
            },
            ...scripted.content,
          ],
        }
      : {}),
    ...(next?.verdict === undefined || toolUseId === undefined
      ? {}
      : { verdicts: { [toolUseId]: next.verdict } }),
    ...(spec.usage === undefined ? {} : { usage: spec.usage }),
    ...(next?.holdMs === undefined ? {} : { holdMs: next.holdMs }),
    ...(next?.holdBeatMs === undefined ? {} : { holdBeatMs: next.holdBeatMs }),
  };
  const delayMs = next === undefined ? spec.finalDelayMs : next.delayMs;
  return delayMs === undefined ? reply : Bun.sleep(delayMs).then(() => reply);
}
