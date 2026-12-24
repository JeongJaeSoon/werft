import {
  createPostgresSlackAppStore,
  createPostgresSlackConfigTokenStore,
} from "@werft-ai/db";
import {
  createAuthorizationPolicy,
  SecretDecryptError,
  type SecretKey,
  SessionServiceError,
  UsageError,
} from "@werft-ai/platform";
import {
  loadSecretKey,
  MASTER_KEY_MISMATCH,
  MasterKeyError,
  masterKeyConfigured,
} from "../api/catalog-config.ts";
import {
  consoleOriginFrom,
  SlackConfigError,
  slackApiUrlFrom,
} from "../api/slack-config.ts";
import {
  createSlackConfigApi,
  createSlackConfigTokens,
  createSlackLinkAppService,
} from "../wiring/chat-slack.ts";
import { readArgs, unreadableByCode, withUsage } from "./cli-args.ts";
import { type DatabaseCommandIo, runIoCommand } from "./database-command.ts";

/** Part of the CLI contract; the numbers left out were other subcommands'. */
export const SLACK_APP_EXIT = {
  created: 0,
  unexpected: 1,
  usage: 2,
  config_token_invalid: 3,
  workspace_not_found: 4,
  app_busy: 6,
  slack_error: 7,
  key_mismatch: 9,
} as const;

const USAGE = `Usage: bun run apps/control-host/src/cli/slack-app.ts create --kind link --workspace <workspace_id> [--replace-uncertain]
  Makes the workspace's account-linking app (Sign in with Slack), which a first
  "Slack 연결" in the console would otherwise make. --replace-uncertain gives up
  on a creation Slack never answered, which the console cannot do.
  An agent's own app, its events address and the bots it answers are on the
  agent's Slack page in the console.
Environment: DATABASE_URL and PLATFORM_SECRET_KEY, or PLATFORM_SECRET_KEY_FILE naming a file that holds it (required),
             CONSOLE_ORIGIN (the console's public origin, for the OAuth redirect)
Test only:   MOCK_SLACK_API_URL (default https://slack.com/api; for the mock Slack stack)
Exit codes: 0 created, or the workspace already had it; 1 unexpected error; 2 usage;
            3 the config token is missing or Slack no longer takes it (paste a new one);
            4 workspace not found;
            6 the app is still being created or is being deleted (after checking
              api.slack.com/apps, --replace-uncertain gives up on a lost creation);
            7 Slack refused or could not be reached;
            9 master_key_mismatch: a stored secret does not open with this key
              (not the key the API runs with), or the two settings hold different keys`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SlackAppCommand = {
  workspaceId: string;
  replaceUncertain: boolean;
};

export function parseSlackAppCommand(argv: string[]): SlackAppCommand {
  const { positionals, values } = readArgs(
    argv,
    {
      kind: { type: "string" },
      workspace: { type: "string" },
      "replace-uncertain": { type: "boolean" },
    },
    (error) => new UsageError(withUsage(USAGE, unreadableByCode(error))),
  );
  if (
    positionals.length !== 1 ||
    positionals[0] !== "create" ||
    values.kind !== "link" ||
    values.workspace === undefined
  ) {
    throw new UsageError(USAGE);
  }
  if (!UUID.test(values.workspace)) {
    throw new UsageError(`--workspace must be a UUID\n${USAGE}`);
  }
  return {
    workspaceId: values.workspace.toLowerCase(),
    replaceUncertain: values["replace-uncertain"] === true,
  };
}

export type SlackAppIo = DatabaseCommandIo & {
  loadKey: (
    env: Record<string, string | undefined>,
  ) => Promise<SecretKey | null>;
};

const EXIT_BY_CODE: Partial<Record<string, number>> = {
  CONFIG_TOKEN_INVALID: SLACK_APP_EXIT.config_token_invalid,
  NOT_FOUND: SLACK_APP_EXIT.workspace_not_found,
  SLACK_APP_CREATING: SLACK_APP_EXIT.app_busy,
  REVISION_CONFLICT: SLACK_APP_EXIT.app_busy,
  BACKEND_UNAVAILABLE: SLACK_APP_EXIT.slack_error,
};

/** Returns the exit code. Nothing it writes carries a secret. */
export async function runSlackApp(
  argv: string[],
  io: SlackAppIo,
): Promise<number> {
  const fail = (code: number, message: string) => {
    io.err(`slack-app: ${message}`);
    return code;
  };
  try {
    const command = parseSlackAppCommand(argv);
    const databaseUrl = io.env.DATABASE_URL;
    if (!databaseUrl) {
      return fail(SLACK_APP_EXIT.usage, "DATABASE_URL is required");
    }
    const consoleOrigin = consoleOriginFrom(io.env);
    if (consoleOrigin === null) {
      return fail(
        SLACK_APP_EXIT.usage,
        "CONSOLE_ORIGIN is required: the app's OAuth redirect is on the console's origin",
      );
    }
    const api = createSlackConfigApi({ apiUrl: slackApiUrlFrom(io.env) });
    const key = await io.loadKey(io.env);
    if (key === null) {
      return fail(
        SLACK_APP_EXIT.usage,
        "master_key_missing: the master key is not set (PLATFORM_SECRET_KEY or PLATFORM_SECRET_KEY_FILE); the app's secrets have nowhere to go",
      );
    }

    const database = await io.openDatabase(databaseUrl);
    try {
      const result = await createSlackLinkAppService({
        authorization: createAuthorizationPolicy({}),
        apps: createPostgresSlackAppStore(database.db, key),
        tokens: createSlackConfigTokens({
          store: createPostgresSlackConfigTokenStore(database.db, key),
          api,
        }),
        api,
        consoleOrigin,
      }).createLinkAppAsOperator(command.workspaceId, {
        replace_uncertain: command.replaceUncertain,
      });
      io.out(
        JSON.stringify({
          outcome: result.created ? "created" : "exists",
          kind: "link",
          slack_app_id: result.slack_app.id,
          app_id: result.slack_app.app_id,
          client_id: result.slack_app.client_id,
          redirect_url: result.slack_app.redirect_url,
          created_by_token_user: result.slack_app.created_by_token_user,
          warnings: result.warnings,
        }),
      );
      return SLACK_APP_EXIT.created;
    } finally {
      await database.close();
    }
  } catch (error) {
    if (error instanceof UsageError || error instanceof SlackConfigError) {
      return fail(SLACK_APP_EXIT.usage, error.message);
    }
    if (error instanceof SessionServiceError) {
      // These carry codes and ids only, never a token or a secret.
      const reason = error.details ? ` ${JSON.stringify(error.details)}` : "";
      return fail(
        EXIT_BY_CODE[error.code] ?? SLACK_APP_EXIT.unexpected,
        `${error.code}: ${error.message}${reason}`,
      );
    }
    if (error instanceof MasterKeyError) {
      return fail(
        error.code === "master_key_mismatch"
          ? SLACK_APP_EXIT.key_mismatch
          : SLACK_APP_EXIT.usage,
        `${error.code}: ${error.message}`,
      );
    }
    if (error instanceof SecretDecryptError) {
      return fail(SLACK_APP_EXIT.key_mismatch, MASTER_KEY_MISMATCH);
    }
    return fail(
      SLACK_APP_EXIT.unexpected,
      `unexpected error: ${error instanceof Error ? error.name : typeof error}`,
    );
  }
}

export async function runCommand(): Promise<void> {
  await runIoCommand("slack-app", runSlackApp, {
    loadKey: async (env: Record<string, string | undefined>) =>
      masterKeyConfigured(env) ? loadSecretKey(env) : null,
  });
}

if (import.meta.main) {
  await runCommand();
}
