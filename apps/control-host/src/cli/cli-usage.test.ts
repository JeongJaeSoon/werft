import { describe, expect, test } from "bun:test";
import { join } from "node:path";

// What an operator sees when a command refuses its arguments: the exit code,
// nothing on stdout, and stderr byte for byte. Each command runs as its own
// process, as an operator or a script runs it. No argv here reaches a database.

const ROOT = join(import.meta.dir, "../../../..");

const USAGE = {
  admin: `usage: bun run apps/control-host/src/main.ts admin bootstrap-owner --email <address> --out <file>
       bun run apps/control-host/src/main.ts admin set-primary-owner --email <address>`,
  grants: `Usage: bun run apps/control-host/src/cli/grants.ts restore <session_id> --reason <text>`,
  "login-recovery": `Usage: bun run apps/control-host/src/cli/login-recovery.ts status
       bun run apps/control-host/src/cli/login-recovery.ts enable-password
       bun run apps/control-host/src/cli/login-recovery.ts disable-provider (--id <provider_id> | --all)
       bun run apps/control-host/src/cli/login-recovery.ts reset-password --email <owner's address>
  status           the providers, whether passwords are open to everyone, and who signs in with one
                   while they are closed
  enable-password  opens password sign-in to everyone again
  disable-provider turns the provider(s) off and ends the sessions made through them; if passwords
                   were closed and no provider is left on, opens them in the same transaction
  reset-password   prints a one-time token for a live owner (60 minutes), to set a password with
                   (POST /v1/auth/password-reset {"token","password"}). While passwords are closed
                   it is for the primary owner alone, who signs in with one: name them first with
                   main.ts admin set-primary-owner --email <address>
Environment: DATABASE_URL (required)
Output: one line of JSON on stdout. reset-password's line carries the token; keep it out of logs.
Exit codes: 0 done (also when nothing had to change); 1 unexpected error; 2 usage;
            3 no such provider, or no live owner with that address;
            4 passwords are closed and that owner is not the primary owner`,
  settings: `Usage: bun run apps/control-host/src/cli/settings.ts seed --document <file|->`,
} as const;

type Command = keyof typeof USAGE;

/** Commands that name themselves before each line they write to stderr. */
const NAMED = new Set<Command>(["login-recovery"]);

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
  ],
  grants: [
    [[], 1, null],
    [["--help"], 1, unknownOption("--help")],
    [["--nope"], 1, unknownOption("--nope")],
    [["restore", "--reason"], 1, missingValue("--reason")],
    [["nope"], 1, null],
  ],
  "login-recovery": [
    [[], 2, null],
    [["--help"], 2, UNREADABLE],
    [["--nope"], 2, UNREADABLE],
    [["reset-password", "--email"], 2, UNREADABLE],
    [["nope"], 2, null],
  ],
  settings: [
    [[], 1, null],
    [["--help"], 1, unknownOption("--help")],
    [["--nope"], 1, unknownOption("--nope")],
    [["seed", "--document"], 1, missingValue("--document")],
    [["export"], 1, null],
    [["import"], 1, null],
    [["nope"], 1, null],
  ],
};

const MAIN_ADMIN = ["apps/control-host/src/main.ts", "admin"];
const cli = (command: string) => `apps/control-host/src/cli/${command}.ts`;
const entryOf = (command: Command): string[] =>
  command === "admin" ? MAIN_ADMIN : [cli(command)];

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

  // A chart, a Compose file or a script of an earlier release may still call
  // one: it must fail, and name what to do instead.
  test.each<[string, string[], string[], number, string]>([
    [
      "admin close-session",
      MAIN_ADMIN,
      ["close-session", "s"],
      2,
      "/terminate",
    ],
    ["grants revoke", [cli("grants")], ["revoke", "s"], 1, "revocation"],
    ["agents-without-budget", [cli("agents-without-budget")], [], 2, "budgets"],
    ["budget-unknown", [cli("budget-unknown")], ["list"], 2, "a day after"],
    [
      "conversation-records",
      [cli("conversation-records")],
      ["delete", "--conversation", "c"],
      2,
      "Nothing was deleted",
    ],
    [
      "conversation-runtime-tokens",
      [cli("conversation-runtime-tokens")],
      ["list"],
      2,
      "/v1/conversation-runtime-tokens",
    ],
    ["conversation-turn", [cli("conversation-turn")], [], 2, "Slack"],
    [
      "private-channel-sessions",
      [cli("private-channel-sessions")],
      ["apply"],
      2,
      "on its own",
    ],
    [
      "slack-app",
      [cli("slack-app")],
      ["create", "--kind", "link", "--replace-uncertain"],
      2,
      "> Slack > Werft app",
    ],
    [
      "slack-inbound-payloads",
      [cli("slack-inbound-payloads")],
      [],
      2,
      "nothing to run instead",
    ],
    ["slack-install", [cli("slack-install")], ["register"], 2, "Slack page"],
    [
      "slack-interaction-sign",
      [cli("slack-interaction-sign")],
      [],
      2,
      "press the button in Slack",
    ],
    ["slack-notice", [cli("slack-notice")], ["show"], 2, "notice/rollout"],
  ])(
    "the removed %s fails and says what to do instead",
    async (_name, entry, argv, exit, instead) => {
      const seen = await run(entry, argv);
      expect({ exit: seen.exit, stdout: seen.stdout }).toEqual({
        exit,
        stdout: "",
      });
      expect(seen.stderr).toStartWith("This server command was removed. ");
      expect(seen.stderr).toContain(instead);
    },
    60_000,
  );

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
