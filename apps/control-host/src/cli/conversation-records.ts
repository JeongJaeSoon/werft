import {
  type ConversationId,
  conversationIdSchema,
  emailSchema,
  normalizeEmail,
} from "@werft-ai/contracts";
import {
  type ConversationRecordsDeletion,
  type Database,
  deleteConversationRecords,
  deletionRecordNotWritten,
} from "@werft-ai/db";
import { UsageError } from "@werft-ai/platform";
import { withDeletionRecords } from "../api/deletion-records.ts";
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
             history, the agent's buffered messages of the conversation, and the conversation's
             own turns, routine turns included, with the database's copy of their Slack posts. A
             post not sent yet is not sent. Messages those name that no session's turn holds are
             marked deleted first, and the sessions with one among their sources stop. Sessions,
             their turns, inputs, events, transcripts and checkpoints stay, and so do posts already
             in Slack. The turn of a routine run that has not started its work stays too: run this
             again once it has. It can be run again: it deletes what the conversation then has of
             the above.
  --by       a live admin of the conversation's workspace, kept as who deleted
  --dry-run  counts what would go and changes nothing
Environment: DATABASE_URL (required), and the API's object store settings. The deletion is recorded
             there, so that a database restored from an older backup makes it again.
Output: one line of JSON on stdout.
Exit codes: 0 done (also when nothing was left to delete); 1 unexpected error; 2 usage;
            3 no such conversation; 4 refused: a DM conversation, --by is not an admin, or the
            deletion's record could not be written`;

export type ConversationRecordsCommand = {
  command: "delete";
  conversationId: ConversationId;
  by: string;
  dryRun: boolean;
};

export function parseConversationRecordsCommand(
  argv: string[],
): ConversationRecordsCommand {
  const usage = (message?: string) => new UsageError(withUsage(USAGE, message));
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
  io: ConversationRecordsIo,
): Promise<{ exit: number; line: Record<string, unknown> }> {
  const { ok, not_found, refused } = CONVERSATION_RECORDS_EXIT;
  // Stdout is the one line of JSON.
  const logger = {
    warn: (message: string) => io.err(`conversation-records: ${message}`),
  };
  let result: ConversationRecordsDeletion;
  try {
    result = await withDeletionRecords(logger, io.env, (records) =>
      deleteConversationRecords(
        db,
        {
          conversationId: command.conversationId,
          by: command.by,
          dryRun: command.dryRun,
        },
        records,
      ),
    );
  } catch (error) {
    const outcome = deletionRecordNotWritten(error);
    if (outcome === null) throw error;
    return { exit: refused, line: { outcome } };
  }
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
          posts: result.counts.posts,
          introductions: result.counts.introductions,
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
    parse: parseConversationRecordsCommand,
    run: (command, db) => run(command, db, io),
  });
}

export async function runCommand(): Promise<void> {
  await runIoCommand("conversation-records", runConversationRecords);
}

if (import.meta.main) {
  await runCommand();
}
