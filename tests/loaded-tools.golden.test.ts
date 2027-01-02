import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  CHANNEL_READ_TOOL_VALUES,
  CONVERSATION_TURN_DECISION_VALUES,
  type ConversationRuntimeTurn,
  conversationDecisionTools,
  conversationRepositoryReadTools,
  GITHUB_MCP_FIXED_TOOLS,
} from "@werft-ai/contracts";
import { CONVERSATION_WAIT_TOOL } from "@werft-ai/contracts/conversation-waits";
import {
  givingToolDefinitions,
  handoffPart,
  personTurnToolDefinitions,
  sessionRoutinesPart,
  sessionStopWorkPart,
  talkRecordToolDefinition,
  WERFT_MCP_INSTRUCTIONS,
} from "@werft-ai/platform";
import { werftMcpParts } from "../apps/control-host/src/api/routes/extensions/builtin/werft-mcp.ts";
import { ConversationTools } from "../apps/worker/src/conversation/conversation-tools.ts";
import {
  turnActingTools,
  turnChannelReadTools,
  turnDecisionTools,
  turnInstructions,
  turnRepositoryReadTools,
} from "../apps/worker/src/conversation/turn-runner.ts";
import {
  FILES_ARE_HANDED_OVER,
  SESSION_TOOLS,
} from "../packages/adapters/runtimes/claude/src/repository-instructions.ts";
import { WEB_INPUT_TURN_DECISIONS } from "../packages/platform/src/conversations/web-inputs.ts";

// What the model of each place is sent of Werft's own on every request: the
// table in the repository, so a change that makes it grow shows in its diff.
// Regenerate for an intended change: UPDATE_GOLDEN=1 bun test <file>.

const GOLDEN = join(import.meta.dir, "fixtures/golden/loaded-tools.md");

/** Read for nothing but the tools' own words: no store is asked. */
const NO_STORES = {} as never;

type Row = { whole: string[]; named: string[]; instructions: string };

/**
 * Only the names, but for a tool marked to be there from the start: a work
 * session finds the other definitions as it needs them.
 */
function workSession(): Row {
  const werft = [
    ...werftMcpParts({ version: "test" }, NO_STORES),
    handoffPart(NO_STORES),
    sessionRoutinesPart(NO_STORES),
    sessionStopWorkPart(NO_STORES),
  ].flatMap((part) => part.tools ?? []);
  return {
    whole: werft
      .filter((tool) => tool.loadedAtStart)
      .map(({ name, description, inputSchema }) =>
        JSON.stringify({ name, description, inputSchema }),
      ),
    named: [
      ...werft
        .filter((tool) => !tool.loadedAtStart)
        .map(({ name }) => `mcp__werft__${name}`),
      ...GITHUB_MCP_FIXED_TOOLS.map((name) => `mcp__github__${name}`),
    ],
    instructions: `${WERFT_MCP_INSTRUCTIONS}\n\n${SESSION_TOOLS}\n\n${FILES_ARE_HANDED_OVER}`,
  };
}

/** A conversation has no search: each of its tools is sent whole. */
function conversation(given: Partial<ConversationRuntimeTurn>): Row {
  const turn = given as ConversationRuntimeTurn;
  const { tools } = new ConversationTools(NO_STORES).server(
    "key",
    turnDecisionTools(turn),
    turnRepositoryReadTools(turn),
    turnChannelReadTools(turn),
    turnActingTools(turn),
    turn.handoff_tools ?? [],
    turn.draft_unclear_tasks === true,
    turn.reply_calls_asker === true,
  );
  return {
    whole: tools.map(({ name, description, inputSchema }) =>
      JSON.stringify({ name, description, inputSchema }),
    ),
    named: [],
    instructions: turnInstructions(turn)
      .map(({ text }) => text)
      .join("\n\n"),
  };
}

// As the control host fills a turn of each place, with every permission of
// the agent's Slack app given.
const called = (place: "channel" | "dm") =>
  conversation({
    decision_tools: [
      ...conversationDecisionTools(
        "user",
        place,
        CONVERSATION_TURN_DECISION_VALUES,
      ),
    ],
    wait_tools: [CONVERSATION_WAIT_TOOL],
    handoff_tools: [
      ...givingToolDefinitions(),
      ...personTurnToolDefinitions(place === "dm"),
      ...(place === "dm" ? [talkRecordToolDefinition()] : []),
    ],
    channel_read_tools: [...CHANNEL_READ_TOOL_VALUES],
    tasks_read_files: true,
    ...(place === "channel" ? { reply_calls_asker: true } : {}),
  });

const PLACES: Record<string, () => Row> = {
  "Work session": workSession,
  "Channel, called": () => called("channel"),
  "Direct message": () => called("dm"),
  "Thread it is in": () =>
    conversation({
      decision_tools: [
        ...conversationDecisionTools(
          "agent",
          "channel",
          CONVERSATION_TURN_DECISION_VALUES,
          "free",
        ),
      ],
      repository_read_tools: [
        ...conversationRepositoryReadTools("agent", "channel"),
      ],
      channel_read_tools: [...CHANNEL_READ_TOOL_VALUES],
      tasks_read_files: true,
    }),
  Web: () =>
    conversation({
      decision_tools: [...WEB_INPUT_TURN_DECISIONS],
      channel_read_tools: ["read_channel"],
      tasks_read_files: true,
      handoff_tools: [
        talkRecordToolDefinition(),
        ...personTurnToolDefinitions(true),
      ],
    }),
};

function table(): string {
  const rows = Object.entries(PLACES).map(([place, rowOf]) => {
    const { whole, named, instructions } = rowOf();
    const toolText = [...whole, ...named].join("\n").length;
    return [
      place,
      whole.length,
      named.length,
      toolText,
      instructions.length,
      Math.ceil((toolText + instructions.length) / 4),
    ];
  });
  return [
    "# What Werft adds to every request",
    "",
    "Generated by `tests/loaded-tools.golden.test.ts`. Tokens are the characters divided by four, an estimate. The engine's own tools and prompt, the agent's instructions, and the MCP servers an agent is given are not counted.",
    "",
    "| Place | Tools sent whole | Tools sent by name | Characters of tools | Characters of instructions | Tokens, about |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...rows.map((row) => `| ${row.join(" | ")} |`),
    "",
  ].join("\n");
}

test("what each place is sent on every request is the table in the repository", async () => {
  const current = table();
  if (process.env.UPDATE_GOLDEN === "1") await Bun.write(GOLDEN, current);
  expect(current).toBe(await Bun.file(GOLDEN).text());
});
