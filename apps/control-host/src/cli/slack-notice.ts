import {
  agentIdSchema,
  type ConversationRollout,
  type ConversationRolloutRefusal,
  conversationRolloutSchema,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import { type Database, setConversationRollout } from "@werft-ai/db";
import { UsageError } from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { readArgs, UNREADABLE_ARGS, withUsage } from "./cli-args.ts";
import {
  type DatabaseCommandIo,
  runDatabaseCommand,
  runIoCommand,
} from "./database-command.ts";

// Shows and changes an agent's conversation switch. Rows of the retired
// Slack notice approval are not read.

export const SLACK_NOTICE_EXIT = {
  ok: 0,
  unexpected: 1,
  usage: 2,
  not_found: 3,
  refused: 4,
} as const;

const USAGE = `Usage: bun run apps/control-host/src/cli/slack-notice.ts show --agent <agent_id>
       bun run apps/control-host/src/cli/slack-notice.ts set-rollout --agent <agent_id> --rollout off|shadow|on
  show  the agent's conversation switch (rollout) and workspace
  set-rollout  the agent's conversation switch, as an admin sets it in the console: on
        only from shadow; off removes what the agent holds for judgment; leaving on cancels the
        agent's Slack turns not started yet. A change writes a set_conversation_rollout receipt
        with by operator_cli; setting the value it holds changes and records nothing. Either
        way the value is the operator's: a new agent's shadow day no longer moves it.
Environment: DATABASE_URL (required)
Output: one line of JSON on stdout, ids and values only.
Exit codes: 0 done (set-rollout also when unchanged); 1 unexpected error; 2 usage; 3 no such agent;
            4 set-rollout refused: reason_code rollout_on_requires_shadow (on asked from off)`;

export type SlackNoticeCommand =
  | { command: "show"; agentId: string }
  | { command: "set-rollout"; agentId: string; rollout: ConversationRollout };

export function parseSlackNoticeCommand(argv: string[]): SlackNoticeCommand {
  const usage = (message?: string) => new UsageError(withUsage(USAGE, message));
  const parsed = readArgs(
    argv,
    { agent: { type: "string" }, rollout: { type: "string" } },
    () => usage(UNREADABLE_ARGS),
  );
  const [command, ...extra] = parsed.positionals;
  const { agent, rollout } = parsed.values;
  if (extra.length > 0) throw usage();
  if (
    command === "set-rollout" &&
    agent !== undefined &&
    rollout !== undefined
  ) {
    const id = agentIdSchema.safeParse(agent.toLowerCase());
    if (!id.success) throw usage("--agent must be a UUID");
    const value = conversationRolloutSchema.safeParse(rollout);
    if (!value.success) throw usage("--rollout must be off, shadow or on");
    return { command, agentId: id.data, rollout: value.data };
  }
  if (rollout !== undefined) throw usage();
  // Checked here: a malformed id would reach the uuid column as a 22P02.
  if (command === "show" && agent !== undefined) {
    const id = agentIdSchema.safeParse(agent.toLowerCase());
    if (!id.success) throw usage("--agent must be a UUID");
    return { command, agentId: id.data };
  }
  throw usage();
}

export type SlackNoticeIo = DatabaseCommandIo;

async function run(
  command: SlackNoticeCommand,
  db: Database,
): Promise<{ exit: number; line: Record<string, unknown> }> {
  const notFound = {
    exit: SLACK_NOTICE_EXIT.not_found,
    line: { outcome: "not_found" },
  };
  const [agent] = await db
    .select({
      workspaceId: schema.agents.workspaceId,
      rollout: schema.agents.conversationRollout,
    })
    .from(schema.agents)
    .where(eq(schema.agents.id, command.agentId));
  if (agent === undefined) return notFound;
  if (command.command === "set-rollout") {
    const result = await setConversationRollout(db, {
      workspaceId: agent.workspaceId,
      agentId: command.agentId,
      rollout: command.rollout,
      by: "operator_cli",
    });
    if (result.outcome === "changed" || result.outcome === "unchanged") {
      return {
        exit: SLACK_NOTICE_EXIT.ok,
        line: {
          outcome: result.outcome,
          agent_id: command.agentId,
          before: result.before,
          after: result.after,
          buffered_dropped: result.bufferedDropped,
          cancelled_turns: result.cancelledTurns,
          report_modes_kept: result.reportModesKept,
          untold_threads: result.untoldThreads,
        },
      };
    }
    if (result.outcome !== "on_requires_shadow") return notFound;
    return {
      exit: SLACK_NOTICE_EXIT.refused,
      line: {
        outcome: "refused",
        agent_id: command.agentId,
        reason_code:
          "rollout_on_requires_shadow" satisfies ConversationRolloutRefusal,
      },
    };
  }
  return {
    exit: SLACK_NOTICE_EXIT.ok,
    line: {
      outcome: "shown",
      agent_id: command.agentId,
      workspace_id: agent.workspaceId,
      rollout: agent.rollout,
    },
  };
}

/** Returns the exit code. */
export async function runSlackNotice(
  argv: string[],
  io: SlackNoticeIo,
): Promise<number> {
  return runDatabaseCommand(argv, io, {
    name: "slack-notice",
    exit: SLACK_NOTICE_EXIT,
    parse: parseSlackNoticeCommand,
    run,
  });
}

export async function runCommand(): Promise<void> {
  await runIoCommand("slack-notice", runSlackNotice);
}

if (import.meta.main) {
  await runCommand();
}
