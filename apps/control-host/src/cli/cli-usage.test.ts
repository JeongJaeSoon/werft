import { describe, expect, test } from "bun:test";
import { join } from "node:path";

// What an operator sees when a command refuses its arguments: the exit code,
// nothing on stdout, and stderr byte for byte. Each command runs as its own
// process, as an operator or a script runs it. No argv here reaches a database.

const ROOT = join(import.meta.dir, "../../../..");

const USAGE = {
  admin: `usage: bun run apps/control-host/src/main.ts admin bootstrap-owner --email <address> --out <file>
       bun run apps/control-host/src/main.ts admin close-session <session_id> --reason <text>
       bun run apps/control-host/src/main.ts admin set-primary-owner --email <address>`,
  "budget-unknown": `Usage: bun run apps/control-host/src/cli/budget-unknown.ts list [--account <budget_account_id>] [--limit <n>]
       bun run apps/control-host/src/cli/budget-unknown.ts resolve (--account <budget_account_id> | --call <call_id>...) --by <admin's address> [--refund --reason <text>] [--reason <text>] [--limit <n>] [--dry-run]
  list       the accounts holding the most reservations of unknown end and the total over every
             account, as the reconciler logs them, and the reservations themselves, the oldest mark
             first (of --account when given), at most --limit (default 100, at most 1000)
  resolve    closes the reservations named by --call (repeated), or the oldest of --account, at most
             --limit of them (default and at most 100). By default each is charged at what it
             held; --refund charges nothing and needs --reason. Either way its hold comes off the
             account, its call stops counting as in progress, and a resolve_unknown_budget receipt is
             written. A reservation whose end is not unknown is left as it is. A late report of a
             resolved call adds its difference to the same account and month as an adjustment.
  --by       a live admin of each reservation's workspace, kept as who resolved it
  --reason   why, kept on each receipt (at most 500 characters)
  --dry-run  says what would be resolved and changes nothing
Environment: DATABASE_URL (required)
Output: one line of JSON on stdout.
Exit codes: 0 done (also when nothing was left to resolve); 1 unexpected error; 2 usage;
            4 refused: --by is not an admin of a workspace named, or lost the role mid-run`,
  "conversation-records": `Usage: bun run apps/control-host/src/cli/conversation-records.ts delete --conversation <conversation_id> --by <admin's address> [--dry-run]
  delete     deletes the agent's engagement rows in the channel, the channel's summary with its
             history, and the agent's buffered messages of the conversation. Messages those name
             that no turn holds are marked deleted first, and the sessions with one among their
             sources stop. Sessions, turns, their inputs, events, transcripts and checkpoints stay.
  --by       a live admin of the conversation's workspace, kept as who deleted
  --dry-run  counts what would go and changes nothing
Environment: DATABASE_URL (required)
Output: one line of JSON on stdout.
Exit codes: 0 done (also when nothing was left to delete); 1 unexpected error; 2 usage;
            3 no such conversation; 4 refused: a DM conversation, or --by is not an admin`,
  "conversation-runtime-tokens": `usage: conversation-runtime-tokens.ts list
       conversation-runtime-tokens.ts revoke --id <token_id>`,
  "conversation-turn": `usage: conversation-turn.ts --workspace <id> --agent <id> --conversation <id> --topic <id> --text <text>`,
  grants: `Usage: bun run apps/control-host/src/cli/grants.ts revoke <session_id> --reason <text>
       bun run apps/control-host/src/cli/grants.ts restore <session_id> --reason <text>`,
  keys: `Usage: bun run apps/control-host/src/cli/keys.ts create <owner_id> --scopes <scope>[,<scope>...] [--expires-in-days <days>]
       bun run apps/control-host/src/cli/keys.ts revoke <key_id>
Scopes: sessions:read, sessions:write, sessions:approve, sessions:control, sessions:recover
Without --expires-in-days a key expires in 90 days, or at the installation's maximum for its kind when that is shorter.
This command issues operator keys only. A personal key is made by its owner on the web console, signed in as themselves.`,
  "login-recovery": `Usage: bun run apps/control-host/src/cli/login-recovery.ts status
       bun run apps/control-host/src/cli/login-recovery.ts enable-password
       bun run apps/control-host/src/cli/login-recovery.ts disable-provider (--id <provider_id> | --all)
       bun run apps/control-host/src/cli/login-recovery.ts reset-password --email <owner's address>
  status           the providers, whether passwords are open to everyone, and the emergency admin
  enable-password  opens password sign-in to everyone again
  disable-provider turns the provider(s) off and ends the sessions made through them; if passwords
                   were closed and no provider is left on, opens them in the same transaction
  reset-password   prints a one-time token for a live owner (60 minutes). Setting a password with it
                   (POST /v1/auth/password-reset {"token","password"}) makes that owner the
                   emergency admin; a token nobody uses changes nothing
Environment: DATABASE_URL (required)
Output: one line of JSON on stdout. reset-password's line carries the token: keep it out of logs.
Exit codes: 0 done (also when nothing had to change); 1 unexpected error; 2 usage;
            3 no such provider, or no live owner with that address`,
  "private-channel-sessions": `Usage: bun run apps/control-host/src/cli/private-channel-sessions.ts plan [--workspace <workspace_id> | --agent <agent_id>]
       bun run apps/control-host/src/cli/private-channel-sessions.ts apply [--workspace <workspace_id> | --agent <agent_id>]
  plan   asks Slack what each channel with linked sessions is now and prints, per session that
         would move, how many members would stop seeing it (people_losing) and how many of its
         turns an API key asked for (key_turns). It changes nothing.
  apply  moves them: a private channel's sessions to private_channel (a session its creator
         made private stays private), a public channel's private_channel ones back to workspace,
         and a binding left of the other kind follows (one turned private waits for approval).
         Each session moved gets a share_session receipt (reason operator_private_channel_migration,
         people_losing, null for no_install) carrying the output's run_id, as the binding's receipt
         does; a failed receipt leaves its channel as it was. Running it again changes nothing more.
  A channel of an agent with no Slack install (SLACK_NOT_INSTALLED) is no_install: Slack cannot
  be asked, so its binding's kind is used. A private binding, or a channel no binding knows the
  kind of, narrows to private_channel; a public one is left as it is. Who would stop seeing them
  cannot be told (people_losing "unconfirmed_no_install"); it is not a reason to exit 3.
  Without --workspace or --agent, every workspace.
Environment: DATABASE_URL and PLATFORM_SECRET_KEY, or PLATFORM_SECRET_KEY_FILE naming a file that holds it (required)
Test only:   MOCK_SLACK_API_URL (default https://slack.com/api; for the mock Slack stack)
Output: one line of JSON on stdout, ids and counts only. outcome: planned (plan); moved when apply
        changed a session or a binding, unchanged when it changed nothing, incomplete with exit 3.
Exit codes: 0 done (also when nothing had to change); 1 unexpected error; 2 usage;
            3 incomplete: a channel's kind could not be read (unconfirmed_channels; no_install is not) or a session
              was not moved (skipped); those are left as they were, run it again after fixing them.
              A reason of master_key_mismatch: the stored bot token does not open with the key
              this command got; give it the key the API runs with`,
  settings: `Usage: bun run apps/control-host/src/cli/settings.ts export
       bun run apps/control-host/src/cli/settings.ts import --document <file|-> [--dry-run]
       bun run apps/control-host/src/cli/settings.ts seed --document <file|->`,
  "slack-app": `Usage: bun run apps/control-host/src/cli/slack-app.ts create --workspace <workspace_id> --agent <agent_id> [--replace-uncertain]
       bun run apps/control-host/src/cli/slack-app.ts create --kind link --workspace <workspace_id> [--replace-uncertain]
       bun run apps/control-host/src/cli/slack-app.ts finalize --agent <agent_id>
       bun run apps/control-host/src/cli/slack-app.ts list-bots --agent <agent_id>
       bun run apps/control-host/src/cli/slack-app.ts allow-bot --agent <agent_id> --bot <bot_user_id>
       bun run apps/control-host/src/cli/slack-app.ts disallow-bot --agent <agent_id> --bot <bot_user_id>
  --kind agent (default) makes the agent's app; --kind link makes the
  workspace's account-linking app (Sign in with Slack), which a first
  "Slack 연결" in the console would otherwise make.
  finalize sends the agent app's manifest again with its event subscription
  (<CONSOLE_ORIGIN>/v1/slack/events/<agent_id>), as an install does;
  running it again changes nothing.
  list-bots, allow-bot and disallow-bot show and change the Slack bots the agent
  answers, for tests and recovery; the console (the agent's Slack page) is the
  normal place. allow-bot is checked as the console checks it: a bot added must
  be a live bot of the agent's Slack workspace that belongs to no agent of this
  install (refused as slack_bot_own, slack_bot_werft_agent, slack_bot_other_team
  or slack_bot_unknown). disallow-bot reads nothing from Slack. A change writes
  a set_slack_allowed_bots receipt with by operator_cli; allowing a bot already
  allowed, or disallowing one that is not, changes and records nothing.
Environment: DATABASE_URL and PLATFORM_SECRET_KEY, or PLATFORM_SECRET_KEY_FILE naming a file that holds it (required),
             CONSOLE_ORIGIN (the console's public origin: create's OAuth redirect and finalize's events address,
             unless an owner saved one in Settings > Connections & tools > App integrations > Slack)
Test only:   MOCK_SLACK_API_URL (default https://slack.com/api; for the mock Slack stack)
Exit codes: 0 created, or the agent or workspace already had it, or finalized, or a bot command ran
            (allow-bot and disallow-bot also exit 0 when the list was already as asked); 1 unexpected error; 2 usage;
            3 the config token is missing or Slack no longer takes it (paste a new one);
            4 agent or workspace not found, or the agent has no created app;
            5 the agent has no active release;
            6 the app is still being created or is being deleted (after checking
              api.slack.com/apps, --replace-uncertain gives up on a lost creation);
            7 Slack refused or could not be reached;
            8 finalize: no https events address is known (events_url_unset), nothing was sent;
            9 master_key_mismatch: a stored secret does not open with this key
              (not the key the API runs with), or the two settings hold different keys;
            10 allow-bot: the bot is refused (the error names reason_code and user_ids), or the
               list would pass 20 bots; nothing changed;
            11 the agent's Slack app is not installed, so its bots cannot be read`,
  "slack-inbound-payloads": `Usage: bun run apps/control-host/src/cli/slack-inbound-payloads.ts [--batch-size <n>]
  Clears the payload of Slack inbox rows that were processed and still hold one, the rows a
  release before the one that clears them on completion left behind. Received rows and failed
  rows are left as they are (the reconciler clears a failed row's 7 days after receipt).
  Run it once every host runs a release that clears payloads on completion. Running it again
  changes nothing more.
  --batch-size  rows per statement, each its own transaction (default 1000, at most 10000)
Environment: DATABASE_URL (required)
Output: one line of JSON on stdout: rows holding a payload by status before and after, rows
        cleared, batches, batch size and duration. Counts only, no payload.
Exit codes: 0 done (also when nothing had to change); 1 unexpected error; 2 usage;
            3 processed rows still hold a payload afterwards; a host on an earlier release is
              still running. Run it again once it is gone.`,
  "slack-install": `Usage: bun run apps/control-host/src/cli/slack-install.ts register --workspace <workspace_id> --app-id <app_id>
Environment: SLACK_BOT_TOKEN (required; never an argument), DATABASE_URL (required),
             MOCK_SLACK_API_URL (mock Slack test stack only; default https://slack.com/api)
Exit codes: 0 verified, 1 unexpected error, 2 usage, 3 Slack refused the token,
            4 workspace_conflict, 5 revoked, 6 workspace not found,
            7 the token belongs to another app`,
  "slack-interaction-sign": `Usage: bun run apps/control-host/src/cli/slack-interaction-sign.ts --agent <agent_id> --action-id <id> --value <value>
         --channel <C…> --message-ts <ts> --user <U…>
         [--thread-ts <ts>] [--team <T…>] [--url <interactions url>]
  Posts one button press on a card the agent's Slack app posted to
  /v1/slack/interactions/<agent_id>, signed with that app's signing secret.
  --team     the Slack team; needed only when the app is installed in more than one
  --url      where to post; default http://127.0.0.1:$PORT/v1/slack/interactions/<agent_id>
Environment: DATABASE_URL and the master key (required): PLATFORM_SECRET_KEY, or PLATFORM_SECRET_KEY_FILE
             naming a file that holds it, as the API reads it; PORT (default 3000)
Output: one line of JSON on stdout: the HTTP status, the request id and the error code.
        The secret and the signature are never printed.
Exit codes: 0 the API answered 2xx; 1 unexpected error; 2 usage;
            3 no created Slack app with a signing secret for that agent, or no team;
            4 the API answered another status;
            5 master_key_mismatch: the stored signing secret does not open with this key
              (not the key the API runs with), or the two settings hold different keys`,
  "slack-notice": `Usage: bun run apps/control-host/src/cli/slack-notice.ts show --agent <agent_id>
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
            4 set-rollout refused: reason_code rollout_on_requires_shadow (on asked from off)`,
} as const;

type Command = keyof typeof USAGE;

/** Commands that name themselves before each line they write to stderr. */
const NAMED = new Set<Command>([
  "budget-unknown",
  "conversation-records",
  "login-recovery",
  "private-channel-sessions",
  "slack-app",
  "slack-inbound-payloads",
  "slack-install",
  "slack-interaction-sign",
  "slack-notice",
]);

const UNREADABLE = "unknown option or argument, or an option without its value";
/** The runtime's own words, which these commands pass on as they are. */
const unknownOption = (option: string) =>
  `Unknown option '${option}'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- "${option}"`;
const missingValue = (option: string) =>
  `Option '${option} <value>' argument missing`;

/** argv, exit code, and the line above the usage (null: the usage alone). */
type Case = readonly [
  argv: readonly string[],
  exit: number,
  line: string | null,
];

const CASES: Record<Command, readonly Case[]> = {
  admin: [
    [[], 2, null],
    [["--help"], 2, unknownOption("--help")],
    [["--nope"], 2, unknownOption("--nope")],
    [["bootstrap-owner", "--email"], 2, missingValue("--email")],
    [["nope"], 2, null],
    [["close-session"], 2, null],
    [["close-session", "--help"], 2, unknownOption("--help")],
  ],
  "budget-unknown": [
    [[], 2, null],
    [["--help"], 2, UNREADABLE],
    [["--nope"], 2, UNREADABLE],
    [["list", "--account"], 2, UNREADABLE],
    [["nope"], 2, null],
  ],
  "conversation-records": [
    [[], 2, null],
    [["--help"], 2, UNREADABLE],
    [["--nope"], 2, UNREADABLE],
    [["delete", "--by"], 2, UNREADABLE],
    [["nope"], 2, null],
  ],
  "conversation-runtime-tokens": [
    [[], 2, null],
    [["--help"], 2, null],
    [["--nope"], 2, null],
    [["revoke", "--id"], 2, null],
    [["revoke"], 2, null],
    [["revoke", "--id", "not-an-id"], 2, null],
    [["list", "--id", "0d3f6b1a-52c7-4e0a-9b8e-7a1f4c2d9e60"], 2, null],
    [["list", "more"], 2, null],
    [["nope"], 2, null],
  ],
  "conversation-turn": [
    [[], 2, null],
    [["--help"], 2, null],
    [["--nope"], 2, null],
    [["--agent"], 2, null],
    [["nope"], 2, null],
  ],
  grants: [
    [[], 1, null],
    [["--help"], 1, unknownOption("--help")],
    [["--nope"], 1, unknownOption("--nope")],
    [["revoke", "--reason"], 1, missingValue("--reason")],
    [["nope"], 1, null],
  ],
  keys: [
    [[], 1, null],
    // Without the runtime's advice to pass it after `--`: keys refuses that too.
    [["--help"], 1, "Unknown option '--help'."],
    [["--nope"], 1, "Unknown option '--nope'."],
    [["create", "--scopes"], 1, missingValue("--scopes")],
    [["nope"], 1, null],
  ],
  "login-recovery": [
    [[], 2, null],
    [["--help"], 2, UNREADABLE],
    [["--nope"], 2, UNREADABLE],
    [["reset-password", "--email"], 2, UNREADABLE],
    [["nope"], 2, null],
  ],
  "private-channel-sessions": [
    [[], 2, null],
    [["--help"], 2, UNREADABLE],
    [["--nope"], 2, UNREADABLE],
    [["plan", "--agent"], 2, UNREADABLE],
    [["nope"], 2, null],
  ],
  settings: [
    [[], 1, null],
    [["--help"], 1, unknownOption("--help")],
    [["--nope"], 1, unknownOption("--nope")],
    [["import", "--document"], 1, missingValue("--document")],
    [["nope"], 1, null],
  ],
  "slack-app": [
    [[], 2, null],
    [["--help"], 2, "unknown option or argument"],
    [["--nope"], 2, "unknown option or argument"],
    [["finalize", "--agent"], 2, "an option is missing its value"],
    [["nope"], 2, null],
  ],
  // No argument is a valid run, which would reach the database.
  "slack-inbound-payloads": [
    [["--help"], 2, "unknown argument: --help"],
    [["--nope"], 2, "unknown argument: --nope"],
    [["--batch-size"], 2, "unknown argument: --batch-size"],
    [["nope"], 2, "unknown argument: nope"],
  ],
  "slack-install": [
    [[], 2, null],
    [["--help"], 2, "unknown option or argument"],
    [["--nope"], 2, "unknown option or argument"],
    [["register", "--workspace"], 2, "an option is missing its value"],
    [["nope"], 2, null],
  ],
  "slack-interaction-sign": [
    [
      [],
      2,
      "missing --agent, --action-id, --value, --channel, --message-ts, --user",
    ],
    [["--help"], 2, UNREADABLE],
    [["--nope"], 2, UNREADABLE],
    [["--agent"], 2, UNREADABLE],
    [["nope"], 2, UNREADABLE],
  ],
  "slack-notice": [
    [[], 2, null],
    [["--help"], 2, UNREADABLE],
    [["--nope"], 2, UNREADABLE],
    [["show", "--agent"], 2, UNREADABLE],
    [["nope"], 2, null],
  ],
};

const entryOf = (command: Command): string[] =>
  command === "admin"
    ? ["apps/control-host/src/main.ts", "admin"]
    : [`apps/control-host/src/cli/${command}.ts`];

async function run(entry: readonly string[], argv: readonly string[]) {
  const child = Bun.spawn([process.execPath, "run", ...entry, ...argv], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL: "" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exit, stdout, stderr };
}

describe("a command's refusal of its arguments, as an operator sees it", () => {
  for (const command of Object.keys(CASES) as Command[]) {
    test(command, async () => {
      const cases = CASES[command];
      const seen = await Promise.all(
        cases.map(([argv]) => run(entryOf(command), argv)),
      );
      const name = NAMED.has(command) ? `${command}: ` : "";
      expect(seen).toEqual(
        cases.map(([, exit, line]) => ({
          exit,
          stdout: "",
          stderr: `${name}${line === null ? "" : `${line}\n`}${USAGE[command]}\n`,
        })),
      );
    }, 60_000);
  }

  // Thrown, so the runtime prints its source line and stack around it: only
  // the exit code and the message line hold still.
  test("session-archive", async () => {
    const entry = ["apps/control-host/src/cli/session-archive.ts"];
    const seen = await Promise.all(
      [["--help"], ["nope"], ["restore"]].map((argv) => run(entry, argv)),
    );
    expect(
      seen.map(({ exit, stdout, stderr }) => ({
        exit,
        stdout,
        message: stderr
          .split("\n")
          .includes("error: Usage: session-archive.ts [restore <session id>]"),
      })),
    ).toEqual(
      Array.from({ length: 3 }, () => ({ exit: 1, stdout: "", message: true })),
    );
  }, 60_000);
});
