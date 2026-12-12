import {
  type ConversationId,
  conversationIdSchema,
  emailSchema,
  normalizeEmail,
} from "@werft-ai/contracts";
import { type Database, deleteConversationRecords } from "@werft-ai/db";
import { readArgs, UNREADABLE_ARGS, withUsage } from "./cli-args.ts";
import {
  type DatabaseCommandIo,
  runDatabaseCommand,
  runIoCommand,
} from "./database-command.ts";

// An admin's delete of one channel conversation's records. There is no route:
// whoever can run a command in the API container runs it, naming the workspace
// admin it is done for.

export const CONVERSATION_RECORDS_EXIT = {
  ok: 0,
  unexpected: 1,
  usage: 2,
  not_found: 3,
  refused: 4,
} as const;

const USAGE = `Usage: bun run apps/control-host/src/cli/conversation-records.ts delete --conversation <conversation_id> --by <admin's address> [--dry-run]
  delete     deletes the agent's engagement rows in the channel, the channel's summary with its
             history, and the agent's buffered messages of the conversation. Messages those name
             that no turn holds are marked deleted first, and the sessions with one among their
             sources stop. Sessions, turns, their inputs, events, transcripts and checkpoints stay.
  --by       a live admin of the conversation's workspace, kept as who deleted
  --dry-run  counts what would go and changes nothing
Environment: DATABASE_URL (required)
Output: one line of JSON on stdout.
Exit codes: 0 done (also when nothing was left to delete); 1 unexpected error; 2 usage;
            3 no such conversation; 4 refused: a DM conversation, or --by is not an admin`;

export class ConversationRecordsUsageError extends Error {}

export type ConversationRecordsCommand = {
  command: "delete";
  conversationId: ConversationId;
  by: string;
  dryRun: boolean;
};

export function parseConversationRecordsCommand(
  argv: string[],
): ConversationRecordsCommand {
  const usage = (message?: string) =>
    new ConversationRecordsUsageError(withUsage(USAGE, message));
  const parsed = readArgs(
    argv,
    {
      conversation: { type: "string" },
      by: { type: "string" },
      "dry-run": { type: "boolean" },
    },
    () => usage(UNREADABLE_ARGS),
  );
  const [command, ...extra] = parsed.positionals;
  if (command !== "delete" || extra.length > 0) throw usage();
  const { conversation, by } = parsed.values;
  if (conversation === undefined || by === undefined) {
    throw usage("--conversation and --by are required");
  }
  // Checked here: a malformed id would reach the uuid column as a 22P02.
  const id = conversationIdSchema.safeParse(conversation.toLowerCase());
  if (!id.success) throw usage("--conversation must be a UUID");
  const address = emailSchema.safeParse(by);
  if (!address.success) throw usage("--by must be an email address");
  return {
    command,
    conversationId: id.data,
    by: normalizeEmail(address.data),
    dryRun: parsed.values["dry-run"] === true,
  };
}

export type ConversationRecordsIo = DatabaseCommandIo;

async function run(
  command: ConversationRecordsCommand,
  db: Database,
): Promise<{ exit: number; line: Record<string, unknown> }> {
  const result = await deleteConversationRecords(db, {
    conversationId: command.conversationId,
    by: command.by,
    dryRun: command.dryRun,
  });
  const { ok, not_found, refused } = CONVERSATION_RECORDS_EXIT;
  switch (result.outcome) {
    case "not_found":
      return { exit: not_found, line: { outcome: result.outcome } };
    case "dm_not_supported":
    case "not_admin":
      return { exit: refused, line: { outcome: result.outcome } };
    default:
      return {
        exit: ok,
        line: {
          outcome: result.outcome,
          conversation_id: command.conversationId,
          engagements: result.counts.engagements,
          summary_lines: result.counts.summaryLines,
          buffered: result.counts.buffered,
          turns: result.counts.turns,
          marked: result.counts.marked,
          sessions_stopped: result.sessionsStopped,
        },
      };
  }
}

/** Returns the exit code. */
export async function runConversationRecords(
  argv: string[],
  io: ConversationRecordsIo,
): Promise<number> {
  return runDatabaseCommand(argv, io, {
    name: "conversation-records",
    exit: CONVERSATION_RECORDS_EXIT,
    usageError: ConversationRecordsUsageError,
    parse: parseConversationRecordsCommand,
    run,
  });
}

export async function runCommand(): Promise<void> {
  await runIoCommand("conversation-records", runConversationRecords);
}

if (import.meta.main) {
  await runCommand();
}
