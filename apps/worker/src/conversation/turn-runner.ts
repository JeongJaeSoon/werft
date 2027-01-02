import {
  CHANNEL_READ_TOOL_VALUES,
  type ChannelReadTool,
  CONVERSATION_READ_TOOL_VALUES,
  CONVERSATION_TOOL_SERVER,
  CONVERSATION_TOPIC_SESSION_MAX_BYTES,
  CONVERSATION_TURN_LIMIT_MS,
  CONVERSATION_TURN_MODEL_CALL_LIMIT,
  CONVERSATION_TURN_OUTPUT_BLOCKED,
  CONVERSATION_TURN_REPOSITORY_READ_TOOLS,
  CONVERSATION_TURN_TEXT_MAX,
  CONVERSATION_TURN_TOOL_CALL_LIMIT,
  type ConversationReadTool,
  type ConversationRuntimeTurn,
  type ConversationTurnDecision,
  type ConversationTurnLimit,
  type ConversationTurnResult,
  SCHEDULED_WORK_TOOL,
  TALK_RECORD_TOOL,
} from "@werft-ai/contracts";
import { agentError, agentErrorJson } from "@werft-ai/contracts/agent-error";
import { CONVERSATION_WAIT_TOOL } from "@werft-ai/contracts/conversation-waits";
import { FOLLOW_UP_TOOL } from "@werft-ai/contracts/follow-ups";
import type {
  AgentInputAttachment,
  RuntimeModule,
  RuntimeProcessObserver,
} from "@werft-ai/runtime-core";
import { MemoryFolder } from "../memory-folder.ts";
import type { ConversationTelemetry } from "../telemetry/conversation-turn.ts";
import type { EngineTelemetryRelay } from "../telemetry/engine-relay.ts";
import { NO_TURN_SPANS, type TurnSpans } from "../telemetry/turn-spans.ts";
import {
  type ConversationTools,
  REPOSITORY_READ_INSTRUCTIONS,
} from "./conversation-tools.ts";
import type { PermitRelay } from "./permit-relay.ts";
import type { TopicSession, TopicSessions } from "./topic-sessions.ts";
import type {
  ConversationActingTool,
  ConversationRepositoryReadToolName,
} from "./turn-source.ts";

/** Runs one conversation turn to its end; never throws for a turn that failed. */
export interface ConversationTurnRunner {
  run(
    turn: ConversationRuntimeTurn,
    /** Aborted when the runtime is stopping. */
    stop: AbortSignal,
  ): Promise<ConversationTurnResult>;
}

/**
 * What a conversation turn may call of the engine's own tools: none. The
 * tools that change files, run commands or use git exist in a work session
 * only. The engine is given an empty tool list and, as a second lock, a deny
 * rule for every tool it has built in.
 */
export const CONVERSATION_BUILTIN_TOOLS: readonly string[] = [];

/** The decision tools a turn's engine is given; absent, the fewest. */
export function turnDecisionTools(
  turn: ConversationRuntimeTurn,
): readonly ConversationTurnDecision[] {
  return turn.decision_tools ?? ["reply", "no_reply"];
}

/**
 * The repository read tools a turn's engine is given: those the turn names
 * that this runtime knows, in this runtime's order. A turn from a control
 * host that names none, as an older one does, is given none.
 */
export function turnRepositoryReadTools(
  turn: ConversationRuntimeTurn,
): readonly ConversationRepositoryReadToolName[] {
  const named = new Set(turn.repository_read_tools ?? []);
  return CONVERSATION_TURN_REPOSITORY_READ_TOOLS.filter((tool) =>
    named.has(tool),
  );
}

/** The channel read tools a turn's engine is given, as its repository's are. */
export function turnChannelReadTools(
  turn: ConversationRuntimeTurn,
): readonly ChannelReadTool[] {
  const named = new Set(turn.channel_read_tools ?? []);
  return CHANNEL_READ_TOOL_VALUES.filter((tool) => named.has(tool));
}

/** The tools a turn acts with before it decides, as far as named. */
export const turnActingTools = (
  turn: ConversationRuntimeTurn,
): ConversationActingTool[] => [
  ...(turn.follow_up_tools?.includes(FOLLOW_UP_TOOL)
    ? ([FOLLOW_UP_TOOL] as const)
    : []),
  ...(turn.wait_tools?.includes(CONVERSATION_WAIT_TOOL)
    ? ([CONVERSATION_WAIT_TOOL] as const)
    : []),
  ...(turn.scheduled_work_tools?.includes(SCHEDULED_WORK_TOOL)
    ? ([SCHEDULED_WORK_TOOL] as const)
    : []),
];

/** The tools a turn's engine hands work on with: all the turn carries. */
const turnHandoffTools = (turn: ConversationRuntimeTurn) =>
  turn.handoff_tools ?? [];

/** The tools a turn's engine is started with. */
export function turnTools(turn: ConversationRuntimeTurn): string[] {
  return [
    ...CONVERSATION_BUILTIN_TOOLS,
    ...[
      ...CONVERSATION_READ_TOOL_VALUES,
      ...turnRepositoryReadTools(turn),
      ...turnChannelReadTools(turn),
      ...turnActingTools(turn),
      ...turnHandoffTools(turn).map(({ name }) => name),
      ...turnDecisionTools(turn),
    ].map((tool) => `mcp__${CONVERSATION_TOOL_SERVER}__${tool}`),
  ];
}

/**
 * The platform's word to a conversation turn's engine, appended to its system
 * prompt. The agent's own instructions come later, in the turn's input, and
 * win where the two differ.
 */
const EVERY_TURN_INSTRUCTIONS =
  "Each turn ends with one call to a decision tool, also after reading with the read tools. Text written outside a decision tool reaches nobody: an answer goes in reply's body. Nothing follows an answer by itself, so never say that the rest comes next: give all that was asked for, or say first how much of it this answer holds. Of a post that came cut, say that you did not read the rest, never that the post ends there. A line that starts with \u{1F4CE} names the files attached to a message.";

export const CONVERSATION_TURN_INSTRUCTIONS = `${EVERY_TURN_INSTRUCTIONS} They cannot be opened: when the request needs what is in them, say so and ask for it in words.`;

/** The same where the agent's Slack app may read files. */
export const FILES_IN_TASKS_INSTRUCTIONS = `${EVERY_TURN_INSTRUCTIONS} They cannot be opened here, only in a task: when the request needs what is in them, start a task or pass it to the one at work.`;

/** Added for a turn that proposes tasks and drafts no routine: one nobody called. */
export const UNCALLED_TURN_INSTRUCTIONS =
  "Nobody called you in this turn, so it cannot set up anything that runs at a set time or again and again, and neither can a task you propose. When that is what someone here wants of you, propose no task for it and do not say you will do it or that you cannot: reply in one or two sentences, asking them to mention you and say it again, since you can draft the routine once they do. Promise nothing else that this turn's tools cannot do. Write what you post in the language of the message you answer.";

/**
 * Added for a turn that opens tasks and reads the agent's memory. It only
 * reads it: what someone wants remembered is written by a task it opens.
 */
export const REMEMBER_BY_TASK_INSTRUCTIONS =
  "This turn can read your memory and not change it. When someone asks you to remember something, or to change or forget what you remember, do not ask them to confirm it: call spawn_task with exactly what to save, change or remove, and have the task write it to your memory, answer once in plain words which memory it is in, and say so if it could not be saved. Until that task has answered, say that you are saving it, never that it is saved. Name no memory file, and no memory you were shown before that is not in your memory now.";

/** Added for a turn that opens tasks and has no memory to read. */
export const NO_MEMORY_INSTRUCTIONS =
  "Your memory is off in this conversation. When someone asks you to remember something for later, say that it is off here and that nothing was saved, and open no task for it.";

/** The same in a talk whose own record the turn reads. */
export const NO_MEMORY_IN_TALK_INSTRUCTIONS =
  "Your memory is off here, but this one-to-one conversation goes on: what is said in it is kept, and you can read it again later. When someone asks you to remember something, say that you will go by it in this conversation and that your other conversations will not know of it, and open no task for it. Say nothing of your memory otherwise, and never that what is said here is not kept.";

/** For a turn nobody called that may set one more look at its thread. */
export const UNCALLED_FOLLOW_UP_INSTRUCTIONS = `Nobody called you in this turn. The one thing it can set for later is one more look at this thread, with ${FOLLOW_UP_TOOL}. It cannot set up anything that runs again and again, and neither can a task you propose: when someone here wants that, propose no task for it and ask them in one or two sentences to mention you and say it again, since you can draft the routine once they do. Promise nothing else that this turn's tools cannot do. Write what you post in the language of this thread.`;

/** Added for a turn a person waits on. */
export const ANSWER_EXPECTED_INSTRUCTIONS =
  "A person wrote this message to you and sees how your turn ends. When it only thanks you, says that they saw your answer or ends the talk, post nothing: call no_reply with that as its `reason`, and they see that you read it. Anything else it says to you gets an answer, also when it thanks you first.";

/** Sent once, in the same turn, when the engine ended it with no decision. */
export const DECISION_ASKED_AGAIN =
  "No decision tool was called, so nothing reached the person. Call one decision tool now, and no other tool: to answer, put the answer in reply's body.";

const DECISION_TOOLS_ONLY = agentErrorJson(agentError("DECISION_ONLY"));

const utf8 = new TextEncoder();
// As a request body carries it: quoted and escaped.
const bytesOf = (text: string) => utf8.encode(JSON.stringify(text)).length;

// What a request adds around the next input: the two messages' own wrapping,
// and what the engine attaches to a prompt.
const TURN_OVERHEAD_BYTES = 1_024;

// The engine was started on one model, provider, output cap and set of
// decision, acting, handoff and read tools, of the conversation, repositories
// and channels: a turn on others starts its own, so no turn is given a tool
// its requester is not.
const startedFor = (turn: ConversationRuntimeTurn) =>
  JSON.stringify([
    turn.model,
    turn.provider.kind,
    turn.provider.endpoint,
    turn.call.max_tokens,
    turnDecisionTools(turn),
    turnRepositoryReadTools(turn),
    turnChannelReadTools(turn),
    turnActingTools(turn),
    turn.tasks_read_files === true,
    turn.draft_unclear_tasks === true,
    turn.reply_calls_asker === true,
    turn.tasks_keep_times === true,
    turn.answer_expected === true,
    turnHandoffTools(turn),
    // Its folders are laid out as it starts, and its engine keeps their index.
    turn.memory_folders?.key,
  ]);

/**
 * What a turn that can answer is told of a later time when it was not given
 * the follow-up tool: to promise no such thing, and what to do instead, naming
 * only the tools in `tools`. Null for a turn with that tool, for one that only
 * works or stays quiet, and for one nobody called, which is told its own
 * (`UNCALLED_TURN_INSTRUCTIONS`).
 */
export function laterInstructions(
  tools: readonly string[],
  /**
   * The turn's `tasks_keep_times`; `once` where `scheduled_work` takes what
   * repeats.
   */
  tasksKeepTimes: boolean | "once" = false,
): string | null {
  const has = (tool: string) =>
    tools.includes(`mcp__${CONVERSATION_TOOL_SERVER}__${tool}`);
  const drafts = has("propose_routine");
  if (
    has(FOLLOW_UP_TOOL) ||
    !has("reply") ||
    (has("propose_task") && !drafts)
  ) {
    return null;
  }
  const instead = () => {
    if (drafts) return "draft it with propose_routine.";
    if (tasksKeepTimes === "once") {
      return `start a task for it with spawn_task: the task sets the time itself and answers here then. Until it has, never say that it is set. To change or cancel one that is set, find its task with find_work and hand their message to it with route_to_task: start no other. Only for something that repeats, such as every morning, call ${SCHEDULED_WORK_TOOL} with make, and never say that anything is set.`;
    }
    if (tasksKeepTimes) {
      return "start a task for it with spawn_task: the task sets the reminder or drafts the routine. Until it has, never say that it is set.";
    }
    // Only a one-to-one talk has its record to read.
    return has(TALK_RECORD_TOOL) && has(SCHEDULED_WORK_TOOL)
      ? `call ${SCHEDULED_WORK_TOOL} with make, and never say that anything is set.`
      : "say in your reply that you cannot do that here.";
  };
  return [
    "You cannot come back here by yourself at a set time, so never promise to: do not say that you will look again tomorrow, or remind someone then.",
    `When someone asks for something at a set time, even once ("tell me again tomorrow"), ${instead()}`,
    ...(has(CONVERSATION_WAIT_TOOL)
      ? [
          `${CONVERSATION_WAIT_TOOL} is not for a set time and stays open to you: with it you wait for a pull request's checks, review or merge, or for a reply in this thread, and once it waits you may say that you will go on here when that happens.`,
        ]
      : []),
  ].join(" ");
}

/** Whether its tasks keep times, and those that repeat too. */
function keepsTimes(turn: ConversationRuntimeTurn): boolean | "once" {
  if (turn.tasks_keep_times !== true) return false;
  const work = turnHandoffTools(turn).find(
    ({ name }) => name === SCHEDULED_WORK_TOOL,
  );
  // The one that takes `make` has what to tell of work that repeats.
  const { properties } = (work?.input_schema ?? {}) as {
    properties?: { action?: { enum?: unknown[] } };
  };
  return properties?.action?.enum?.includes("make") ? "once" : true;
}

/**
 * The platform's word to a turn's engine: how it ends, what it may promise,
 * and with repository reads, how to read.
 */
export function turnInstructions(turn: ConversationRuntimeTurn) {
  const decisions = turnDecisionTools(turn);
  const later = laterInstructions(turnTools(turn), keepsTimes(turn));
  return [
    {
      text: turn.tasks_read_files
        ? FILES_IN_TASKS_INSTRUCTIONS
        : CONVERSATION_TURN_INSTRUCTIONS,
    },
    ...(turn.answer_expected ? [{ text: ANSWER_EXPECTED_INSTRUCTIONS }] : []),
    ...(later === null ? [] : [{ text: later }]),
    ...(decisions.includes("propose_task") &&
    !decisions.includes("propose_routine")
      ? [
          {
            text: turnActingTools(turn).includes(FOLLOW_UP_TOOL)
              ? UNCALLED_FOLLOW_UP_INSTRUCTIONS
              : UNCALLED_TURN_INSTRUCTIONS,
          },
        ]
      : []),
    ...(decisions.includes("spawn_task")
      ? [
          {
            text:
              turn.memory_folders !== undefined
                ? REMEMBER_BY_TASK_INSTRUCTIONS
                : turnHandoffTools(turn).some(
                      ({ name }) => name === TALK_RECORD_TOOL,
                    )
                  ? NO_MEMORY_IN_TALK_INSTRUCTIONS
                  : NO_MEMORY_INSTRUCTIONS,
          },
        ]
      : []),
    ...(turnRepositoryReadTools(turn).length === 0
      ? []
      : [{ text: REPOSITORY_READ_INSTRUCTIONS }]),
  ];
}

/** The provider's id for the message an event's block is from, when it gave one. */
function providerMessageId(data: unknown): string | null {
  const message = (data as { message?: { id?: unknown } } | null)?.message;
  return typeof message?.id === "string" && message.id !== ""
    ? message.id
    : null;
}

/** What a session that goes on is sent: its agent's new instructions first. */
const continuedText = (turn: ConversationRuntimeTurn) =>
  turn.instructions_notice === undefined
    ? turn.input.text
    : `${turn.instructions_notice}\n\n${turn.input.text}`;

/** Whether a turn goes on in the topic's live session rather than a new one. */
function goesOn(
  session: TopicSession | null,
  turn: ConversationRuntimeTurn,
  maxBytes: number,
): session is TopicSession {
  return (
    session !== null &&
    session.startedFor === startedFor(turn) &&
    // No check, or one that could not be made, drops it.
    turn.topic_session === "keep" &&
    session.bytes + bytesOf(continuedText(turn)) + TURN_OVERHEAD_BYTES <=
      maxBytes
  );
}

/**
 * The folders of the agent's memory for a new session of the topic: laid out
 * closed, as the turn carries them, and never opened, since a conversation
 * turn only reads them. What cannot be laid out is left out, and the session
 * runs without it. A session the topic keeps goes on with them as they were
 * first laid out: laying them out again for each turn belongs with a
 * conversation turn that can write them.
 */
function memoryOf(
  directory: TopicSession["directory"],
  turn: ConversationRuntimeTurn,
): { memoryDirectory?: string } {
  if (turn.memory_folders === undefined) return {};
  const { files, folders, index } = turn.memory_folders;
  try {
    const folder = new MemoryFolder(directory.home, files, { folders, index });
    folder.layOut();
    return { memoryDirectory: folder.path };
  } catch {
    return {};
  }
}

/**
 * What the reads an earlier try of the turn's input made give now, each an
 * attachment to a new session's first input, in the order the turn names
 * them. A name this runtime has no tool for is passed over, and so is a
 * repository read's, whose arguments the turn does not carry. A read refused or
 * not arrived is left out, and so is the first that would take the input past
 * `room` bytes, with every one after it: the model reads again what it needs.
 * Nothing read here is kept past the input it goes out with.
 */
async function readAgain(input: {
  turn: ConversationRuntimeTurn;
  tools: Pick<ConversationTools, "readNow">;
  signal: AbortSignal;
  room: number;
  at: Date;
}): Promise<AgentInputAttachment[]> {
  const given: readonly string[] = CONVERSATION_READ_TOOL_VALUES;
  const names = [...new Set(input.turn.reads_first ?? [])].filter(
    (name): name is ConversationReadTool => given.includes(name),
  );
  const texts = await Promise.all(
    names.map((tool) => input.tools.readNow(input.turn, tool, input.signal)),
  );
  // The title says it for every one: read now, not by the try that stopped.
  const when = `${input.at.toISOString().slice(11, 16)} UTC`;
  const attached: AgentInputAttachment[] = [];
  let room = input.room;
  for (const [index, text] of texts.entries()) {
    if (text === null) continue;
    room -= bytesOf(text);
    if (room < 0) break;
    attached.push({ title: `${names[index]} — read again ${when}`, text });
  }
  return attached;
}

/**
 * A turn runs in its topic's session: the topic's live engine, when the
 * control host's check keeps it and it has not grown past `maxBytes`, which
 * is sent the turn's input; else a new engine in a new, empty directory, sent
 * the context the control host assembled. The engine never compacts nor
 * resumes a conversation. Its provider calls go through the relay, which
 * carries the running turn's permit to the egress proxy; the proxy adds the
 * credential this process never holds.
 */
export function createConversationTurnRunner(deps: {
  runtime: RuntimeModule;
  sessions: TopicSessions;
  relay: Pick<
    PermitRelay,
    "hold" | "release" | "url" | "requestBytes" | "responseBytes"
  >;
  /** The read tools each session's engine calls, held to the running turn. */
  tools: Pick<
    ConversationTools,
    | "hold"
    | "release"
    | "server"
    | "decision"
    | "readNow"
    | "askedOfChannel"
    | "wrote"
    | "askAgain"
    | "unanswered"
  >;
  /** Left out, no turn has spans. */
  telemetry?: Pick<ConversationTelemetry, "beginTurn" | "engineSender">;
  /** What an engine's own data goes through; left out, none is sent. */
  engineTelemetry?: Pick<
    EngineTelemetryRelay,
    "open" | "hold" | "release" | "close"
  >;
  limitMs?: number;
  maxBytes?: number;
  modelCallLimit?: number;
  toolCallLimit?: number;
}): ConversationTurnRunner {
  const { builtinTools, eventCodec } = deps.runtime;
  if (builtinTools === undefined || eventCodec === undefined) {
    throw new Error(
      `The ${deps.runtime.descriptor.kind} runtime cannot serve conversation turns: it names no built-in tools to deny or reads no answer text`,
    );
  }
  const limitMs = deps.limitMs ?? CONVERSATION_TURN_LIMIT_MS;
  const baseBytes = deps.maxBytes ?? CONVERSATION_TOPIC_SESSION_MAX_BYTES;
  const modelCallLimit =
    deps.modelCallLimit ?? CONVERSATION_TURN_MODEL_CALL_LIMIT;
  const toolCallLimit = deps.toolCallLimit ?? CONVERSATION_TURN_TOOL_CALL_LIMIT;
  const { sessions } = deps;
  // The sessions, by key, whose turn was asked again for its decision alone.
  const decisionOnly = new Set<string>();

  const held = {
    async run(
      turn: ConversationRuntimeTurn,
      stop: AbortSignal,
      spans: TurnSpans,
    ): Promise<ConversationTurnResult> {
      const topicId = turn.scope.topic_id;
      const live = await sessions.get(topicId);
      const maxBytes = baseBytes + (turn.instructions_bytes ?? 0);
      const continued = goesOn(live, turn, maxBytes);
      const exported =
        continued || turn.engine_telemetry === undefined
          ? undefined
          : deps.engineTelemetry?.open(turn.engine_telemetry);
      const start = (
        directory: TopicSession["directory"],
        permitKey: string,
        engines: RuntimeProcessObserver,
      ) => {
        const decides = new Set(
          turnDecisionTools(turn).map(
            (tool) => `mcp__${CONVERSATION_TOOL_SERVER}__${tool}`,
          ),
        );
        return deps.runtime
          .createRuntime({
            stateDir: directory.stateDir,
            // The token is bound to its first request: a retry is another, refused.
            providerMaxRetries: 0,
            // Its session sees the engine exit before the directory goes.
            processObserver: engines,
            precheckTool: async (tool) =>
              decisionOnly.has(permitKey) && !decides.has(tool)
                ? DECISION_TOOLS_ONLY
                : null,
            // Accepted by the control host: nothing is left for the model to
            // say. One it refused leaves none here, and the model decides again.
            endsTurn: () =>
              deps.tools.decision(permitKey) !== undefined ||
              deps.tools.unanswered(permitKey),
          })
          .start({
            config: {
              mode: "new",
              correlationId: turn.turn_id,
              cwd: directory.cwd,
              home: directory.home,
              tmpDir: directory.tmp,
              model: turn.model,
              ...memoryOf(directory, turn),
              // Nobody answers a permission request here: what is not allowed is refused.
              permissionMode: "dontAsk",
              tools: turnTools(turn),
              disallowedTools: builtinTools,
              // The engine's own stop at the call limit, behind the count below.
              maxTurns: modelCallLimit,
              maxOutputTokens: turn.call.max_tokens,
              // A session that grows past its size starts anew instead.
              compactionOff: true,
              ...(exported === undefined ? {} : { telemetry: exported }),
            },
            bindings: {
              principal: { ownerScope: turn.scope.workspace_id },
              provider: {
                kind: turn.provider.kind,
                endpoint: turn.provider.endpoint,
                // The session's key: the relay puts each turn's permit in its place.
                auth: {
                  kind: "egress_token",
                  token: permitKey,
                  transport: deps.relay.url,
                },
              },
            },
            bundle: {
              instructions: turnInstructions(turn),
              repoInstructions: null,
              mcpServers: [],
              localToolServers: [
                deps.tools.server(
                  permitKey,
                  turnDecisionTools(turn),
                  turnRepositoryReadTools(turn),
                  turnChannelReadTools(turn),
                  turnActingTools(turn),
                  turnHandoffTools(turn),
                  turn.draft_unclear_tasks === true,
                  turn.reply_calls_asker === true,
                ),
              ],
            },
          });
      };
      let session: TopicSession;
      try {
        session = continued
          ? live
          : await sessions.open(topicId, start, startedFor(turn), exported);
      } catch {
        if (exported) deps.engineTelemetry?.close(exported);
        return { outcome: "failed", reason: "runtime_failed" };
      }
      const { run } = session;
      const sent = continued
        ? { id: turn.input.id, text: continuedText(turn) }
        : turn.fresh_input;
      // The person's own words too: a context gives them line by line.
      session.said.push(sent.text, turn.input.text);
      deps.tools.hold(session.permitKey, turn, session.said);
      deps.relay.hold(session.permitKey, turn.provider.auth.token);
      if (session.telemetry && deps.telemetry)
        deps.engineTelemetry?.hold(
          session.telemetry,
          deps.telemetry.engineSender(turn),
        );
      // The first cut is the turn's reason; the abort that follows it ends
      // the engine's events with a turn.ended of its own.
      let cut: ConversationTurnLimit | "interrupted" | null = null;
      const reads = new AbortController();
      const cutAt = (why: ConversationTurnLimit | "interrupted") => {
        if (cut !== null) return;
        cut = why;
        reads.abort();
        run.abort();
      };
      const timer = setTimeout(() => cutAt("time_limit"), limitMs);
      const onStop = () => cutAt("interrupted");
      if (stop.aborted) onStop();
      else stop.addEventListener("abort", onStop, { once: true });
      const failed = (
        reason: Extract<
          ConversationTurnResult,
          { outcome: "failed" }
        >["reason"],
        detail?: string,
      ): ConversationTurnResult => ({
        outcome: "failed",
        reason: cut ?? reason,
        ...(cut === null &&
        detail !== undefined &&
        /^[a-z0-9_]{1,64}$/.test(detail)
          ? { detail }
          : {}),
      });
      let attachedBytes = 0;
      const play = async (): Promise<ConversationTurnResult> => {
        // A new session of a turn tried before: what that try read is read
        // again while the engine starts, and goes with the first input.
        const reading = continued
          ? []
          : readAgain({
              turn,
              tools: deps.tools,
              signal: reads.signal,
              room: maxBytes - bytesOf(sent.text) - TURN_OVERHEAD_BYTES,
              at: new Date(sessions.now()),
            });
        if (!continued) await run.ready();
        const attachments = await reading;
        attachedBytes = attachments.reduce(
          (sum, { text }) => sum + bytesOf(text),
          0,
        );
        // With none the input is the one a turn has always sent, unchanged.
        run.send({
          message: sent.text,
          uuid: sent.id,
          ...(attachments.length === 0 ? {} : { attachments }),
        });
        let text = "";
        // Counted on the engine's events, not left to its settings: a provider
        // call is one provider message, each of whose blocks comes as an event
        // of its own and may come after another block's tool result. Without
        // a message id, a call is the model speaking after the turn began or
        // after tool results went back to it.
        let modelCalls = 0;
        const providerMessages = new Set<string>();
        let awaitingCall = true;
        const toolCalls = new Set<string>();
        // Read turn by turn: the stream outlives this turn with its session.
        for (;;) {
          const next = await session.events.next();
          if (next.done === true) break;
          const event = next.value;
          spans.onEvent(event);
          if (event.type === "tool.called") {
            toolCalls.add(event.toolCallId);
            if (toolCalls.size > toolCallLimit) cutAt("tool_call_limit");
            // Its result could go nowhere but to a call past the limit.
            else if (modelCalls >= modelCallLimit) cutAt("model_call_limit");
            continue;
          }
          if (event.type === "approval.requested") {
            // Not reached in dontAsk; refused if an engine ever asks.
            await run.answer({
              localId: event.request.localId,
              inputHash: event.request.inputHash,
              kind: "selected",
              optionKind: "reject_once",
            });
            continue;
          }
          if (event.type === "public") {
            const kind = event.event.event;
            if (kind === "tool_result") awaitingCall = true;
            if (kind !== "assistant" && kind !== "tool_use") continue;
            const callId = providerMessageId(event.event.data);
            if (
              callId === null ? awaitingCall : !providerMessages.has(callId)
            ) {
              if (callId !== null) providerMessages.add(callId);
              awaitingCall = false;
              modelCalls += 1;
              if (modelCalls > modelCallLimit) cutAt("model_call_limit");
            }
            if (kind === "tool_use") continue;
            const neutral = eventCodec.withNeutralFields(event.event);
            const said = (neutral.data as { text?: unknown }).text;
            if (typeof said === "string") {
              text += said;
              deps.tools.wrote(session.permitKey, said);
            }
            continue;
          }
          if (event.type !== "turn.ended") continue;
          if (event.turn.isError || event.turn.abortedByStop) {
            const engineWord = event.turn.failure?.reason;
            // The engine stopped at its own copy of the call limit first.
            if (engineWord === "error_max_turns") {
              return failed("model_call_limit");
            }
            return failed(
              "engine_failed",
              event.turn.failure?.outputBlocked
                ? CONVERSATION_TURN_OUTPUT_BLOCKED
                : engineWord,
            );
          }
          if (cut !== null) return failed("engine_failed");
          // The one decision the control host accepted and recorded, reported for its log.
          const decision = deps.tools.decision(session.permitKey);
          // Once, on what the session already read: the decision alone.
          if (
            decision === undefined &&
            !decisionOnly.has(session.permitKey) &&
            deps.tools.askAgain(session.permitKey)
          ) {
            decisionOnly.add(session.permitKey);
            awaitingCall = true;
            // The engine skips an id it has seen.
            run.send({
              message: DECISION_ASKED_AGAIN,
              uuid: crypto.randomUUID(),
            });
            continue;
          }
          if (
            decision === undefined &&
            deps.tools.unanswered(session.permitKey)
          ) {
            return { outcome: "completed", text: "", unanswered: true };
          }
          return {
            outcome: "completed",
            // Kept a while with the turn's end, and it may quote a channel.
            text: deps.tools.askedOfChannel(session.permitKey)
              ? ""
              : text.slice(0, CONVERSATION_TURN_TEXT_MAX),
            ...(decision === undefined ? {} : { decision }),
          };
        }
        return failed("engine_failed");
      };
      let result: ConversationTurnResult;
      let readChannel = false;
      try {
        result = await play();
      } catch {
        // What the engine threw may quote the conversation; the reason is enough.
        result = failed("runtime_failed");
      } finally {
        clearTimeout(timer);
        reads.abort();
        stop.removeEventListener("abort", onStop);
        decisionOnly.delete(session.permitKey);
        deps.relay.release(session.permitKey);
        if (session.telemetry) deps.engineTelemetry?.release(session.telemetry);
        readChannel = deps.tools.askedOfChannel(session.permitKey);
        deps.tools.release(session.permitKey);
      }
      // What a channel's posts said stays with the turn that was let read
      // them: the topic's next turn starts anew, on the answers alone.
      if (result.outcome === "completed" && !readChannel) {
        // The relay saw the request whole, the engine's own parts with it.
        session.bytes =
          Math.max(
            deps.relay.requestBytes(session.permitKey),
            session.bytes + bytesOf(sent.text) + attachedBytes,
          ) +
          Math.max(
            deps.relay.responseBytes(session.permitKey),
            bytesOf(result.text),
          );
        session.lastUsedAt = sessions.now();
      } else {
        // Where a failed or cut turn left the engine is not known. One that
        // will not end keeps its topic closed; the turn's own reason stands.
        await sessions.drop(topicId).catch(() => undefined);
      }
      return result;
    },
  };

  return {
    // The topic's session is this turn's from its first look to its end:
    // turns of other topics run beside it, and none of them drops it.
    async run(turn, stop) {
      sessions.hold(turn.scope.topic_id);
      const spans = deps.telemetry?.beginTurn(turn) ?? NO_TURN_SPANS;
      let result: ConversationTurnResult | undefined;
      try {
        result = await held.run(turn, stop, spans);
        return result;
      } finally {
        sessions.release(turn.scope.topic_id);
        spans.end({
          status: result?.outcome ?? "failed",
          reason: result?.outcome === "failed" ? result.reason : null,
          usage: null,
        });
      }
    },
  };
}
