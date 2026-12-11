import { parseArgs } from "node:util";
import { slackIdSchema } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSlackConfigTokenStore,
  createPostgresSlackSettingsStore,
  type Database,
} from "@werft-ai/db";
import { createEnforcedPool, JOB_POOL_TIMEOUTS } from "@werft-ai/db/pool";
import { createLogger } from "@werft-ai/observability";
import {
  createAuthorizationPolicy,
  SecretDecryptError,
  type SecretKey,
  SessionServiceError,
  type SurfaceAppStore,
} from "@werft-ai/platform";
import { drizzle } from "drizzle-orm/node-postgres";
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
  importSlackEventsPublicUrl,
  slackEventsBaseOf,
} from "../api/slack-settings.ts";
import { slackEventsUrl } from "../wiring/chat-slack.ts";
import {
  type SlackCliDeps,
  wireSlackCliApi,
  wireSlackCliAppService,
  wireSlackCliDeps,
  wireSlackCliEventsFinalize,
  wireSlackCliLinkAppService,
} from "../wiring/slack-config-cli.ts";

/** Part of the CLI contract: scripts and the verify skill branch on these. */
export const SLACK_APP_EXIT = {
  created: 0,
  unexpected: 1,
  usage: 2,
  config_token_invalid: 3,
  agent_not_found: 4,
  agent_not_active: 5,
  app_busy: 6,
  slack_error: 7,
  events_url_unset: 8,
  key_mismatch: 9,
  bot_refused: 10,
  slack_not_installed: 11,
} as const;

const USAGE = `Usage: bun run apps/control-host/src/cli/slack-app.ts create --workspace <workspace_id> --agent <agent_id> [--replace-uncertain]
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
             unless an owner saved one in Settings > Integrations > Slack)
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
            11 the agent's Slack app is not installed, so its bots cannot be read`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class SlackAppUsageError extends Error {}

export type SlackAppCommand =
  | ({
      command: "create";
      workspaceId: string;
      replaceUncertain: boolean;
    } & ({ kind: "agent"; agentId: string } | { kind: "link" }))
  | { command: "finalize"; agentId: string }
  | { command: "list-bots"; agentId: string }
  | { command: "allow-bot"; agentId: string; botUserId: string }
  | { command: "disallow-bot"; agentId: string; botUserId: string };

export function parseSlackAppCommand(argv: string[]): SlackAppCommand {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    // parseArgs quotes the offending option; only its code is turned into words.
    const code = (error as { code?: unknown }).code;
    throw new SlackAppUsageError(
      `${code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE" ? "an option is missing its value" : "unknown option or argument"}\n${USAGE}`,
    );
  }
  const { workspace, agent } = parsed.values;
  const [verb] = parsed.positionals;
  if (verb === "list-bots" || verb === "allow-bot" || verb === "disallow-bot") {
    const { bot } = parsed.values;
    if (
      parsed.positionals.length !== 1 ||
      agent === undefined ||
      workspace !== undefined ||
      parsed.values.kind !== undefined ||
      parsed.values["replace-uncertain"] !== undefined ||
      (verb === "list-bots") !== (bot === undefined)
    ) {
      throw new SlackAppUsageError(USAGE);
    }
    if (!UUID.test(agent)) {
      throw new SlackAppUsageError(`--agent must be a UUID\n${USAGE}`);
    }
    const agentId = agent.toLowerCase();
    if (bot === undefined) return { command: "list-bots", agentId };
    if (!slackIdSchema.safeParse(bot).success) {
      throw new SlackAppUsageError(
        `--bot must be a Slack user id such as U0123ABC\n${USAGE}`,
      );
    }
    return verb === "allow-bot"
      ? { command: verb, agentId, botUserId: bot }
      : { command: verb, agentId, botUserId: bot };
  }
  if (parsed.positionals[0] === "finalize") {
    if (
      parsed.positionals.length !== 1 ||
      agent === undefined ||
      workspace !== undefined ||
      parsed.values.kind !== undefined ||
      parsed.values.bot !== undefined ||
      parsed.values["replace-uncertain"] !== undefined
    ) {
      throw new SlackAppUsageError(USAGE);
    }
    if (!UUID.test(agent)) {
      throw new SlackAppUsageError(`--agent must be a UUID\n${USAGE}`);
    }
    return { command: "finalize", agentId: agent.toLowerCase() };
  }
  const kind = parsed.values.kind ?? "agent";
  if (
    parsed.positionals.length !== 1 ||
    parsed.positionals[0] !== "create" ||
    workspace === undefined ||
    parsed.values.bot !== undefined ||
    (kind !== "agent" && kind !== "link") ||
    (kind === "agent") !== (agent !== undefined)
  ) {
    throw new SlackAppUsageError(USAGE);
  }
  for (const [name, value] of [
    ["--workspace", workspace],
    ["--agent", agent],
  ] as const) {
    if (value !== undefined && !UUID.test(value)) {
      throw new SlackAppUsageError(`${name} must be a UUID\n${USAGE}`);
    }
  }
  const common = {
    command: "create" as const,
    workspaceId: workspace.toLowerCase(),
    replaceUncertain: parsed.values["replace-uncertain"] === true,
  };
  return agent === undefined
    ? { ...common, kind: "link" }
    : { ...common, kind: "agent", agentId: agent.toLowerCase() };
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    options: {
      kind: { type: "string" },
      workspace: { type: "string" },
      agent: { type: "string" },
      bot: { type: "string" },
      "replace-uncertain": { type: "boolean" },
    },
    allowPositionals: true,
    strict: true,
  });
}

export type SlackAppIo = {
  env: Record<string, string | undefined>;
  out: (line: string) => void;
  err: (line: string) => void;
  fetch?: typeof fetch;
  loadKey: (
    env: Record<string, string | undefined>,
  ) => Promise<SecretKey | null>;
  openDatabase: (
    databaseUrl: string,
  ) => Promise<{ db: Database; close(): Promise<void> }>;
};

const EXIT_BY_CODE: Partial<Record<string, number>> = {
  CONFIG_TOKEN_INVALID: SLACK_APP_EXIT.config_token_invalid,
  NOT_FOUND: SLACK_APP_EXIT.agent_not_found,
  AGENT_NOT_ACTIVE: SLACK_APP_EXIT.agent_not_active,
  SLACK_APP_CREATING: SLACK_APP_EXIT.app_busy,
  REVISION_CONFLICT: SLACK_APP_EXIT.app_busy,
  BACKEND_UNAVAILABLE: SLACK_APP_EXIT.slack_error,
  BAD_REQUEST: SLACK_APP_EXIT.bot_refused,
  SLACK_NOT_INSTALLED: SLACK_APP_EXIT.slack_not_installed,
};

async function botCommand(
  command: Extract<
    SlackAppCommand,
    { command: "list-bots" | "allow-bot" | "disallow-bot" }
  >,
  deps: SlackCliDeps & { apps: SurfaceAppStore },
  io: SlackAppIo,
): Promise<number> {
  // The workspace is found from the agent's app, as finalize finds it.
  const app = await deps.apps.findAgentApp(command.agentId);
  if (app === null) {
    io.err("slack-app: NOT_FOUND: the agent has no created Slack app");
    return SLACK_APP_EXIT.agent_not_found;
  }
  const service = wireSlackCliAppService(deps);
  if (command.command === "list-bots") {
    const result = await service.listAgentAppBotsAsOperator(
      app.workspaceId,
      command.agentId,
    );
    io.out(JSON.stringify({ agent_id: command.agentId, ...result }));
    return SLACK_APP_EXIT.created;
  }
  const result = await service.changeAgentAppBotAsOperator(
    app.workspaceId,
    command.agentId,
    {
      action: command.command === "allow-bot" ? "allow" : "disallow",
      botUserId: command.botUserId,
    },
  );
  io.out(
    JSON.stringify({
      outcome: result.changed ? "changed" : "unchanged",
      agent_id: command.agentId,
      bot_user_id: command.botUserId,
      added: result.added,
      removed: result.removed,
      allowed_user_ids: result.allowed_user_ids,
    }),
  );
  return SLACK_APP_EXIT.created;
}

async function finalize(
  agentId: string,
  deps: SlackCliDeps & { apps: SurfaceAppStore },
  eventsBase: () => Promise<string | null>,
  io: SlackAppIo,
): Promise<number> {
  const app = await deps.apps.findAgentApp(agentId);
  if (app === null) {
    io.err("slack-app: NOT_FOUND: the agent has no created Slack app");
    return SLACK_APP_EXIT.agent_not_found;
  }
  const publicUrl = await eventsBase();
  const result = await wireSlackCliEventsFinalize({
    apps: wireSlackCliAppService(deps),
    agents: deps.apps,
    publicUrl: async () => publicUrl,
  })({ workspaceId: app.workspaceId, agentId, slackAppId: app.id });
  const warnings = result.warnings.map((warning) => warning.code);
  if (!result.finalized) {
    io.err(
      `slack-app: ${warnings.join(",")}: set CONSOLE_ORIGIN to the https console origin (or the events address in Settings > Integrations > Slack when events enter apart from it); nothing was sent`,
    );
    return SLACK_APP_EXIT.events_url_unset;
  }
  io.out(
    JSON.stringify({
      outcome: "finalized",
      slack_app_id: app.id,
      app_id: app.appId,
      agent_id: agentId,
      request_url:
        publicUrl === null ? null : slackEventsUrl(publicUrl, agentId),
      warnings,
    }),
  );
  return SLACK_APP_EXIT.created;
}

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
    if (consoleOrigin === null && command.command === "create") {
      return fail(
        SLACK_APP_EXIT.usage,
        "CONSOLE_ORIGIN is required: the app's OAuth redirect is on the console's origin",
      );
    }
    const api = wireSlackCliApi({
      apiUrl: slackApiUrlFrom(io.env),
      ...(io.fetch ? { fetch: io.fetch } : {}),
    });
    const key = await io.loadKey(io.env);
    if (key === null) {
      return fail(
        SLACK_APP_EXIT.usage,
        "master_key_missing: the master key is not set (PLATFORM_SECRET_KEY or PLATFORM_SECRET_KEY_FILE); the app's secrets have nowhere to go",
      );
    }

    const database = await io.openDatabase(databaseUrl);
    try {
      const deps = wireSlackCliDeps({
        authorization: createAuthorizationPolicy({}),
        apps: createPostgresSlackAppStore(database.db, key),
        tokenStore: createPostgresSlackConfigTokenStore(database.db, key),
        api,
        consoleOrigin,
        bots: {
          secrets: createPostgresSecretStore(database.db, key),
          apiUrl: slackApiUrlFrom(io.env),
        },
      });
      if (
        command.command === "list-bots" ||
        command.command === "allow-bot" ||
        command.command === "disallow-bot"
      ) {
        return await botCommand(command, deps, io);
      }
      if (command.command === "finalize") {
        const settings = createPostgresSlackSettingsStore(database.db);
        // Run before the server has carried the env in, it does so itself:
        // Slack keeps whatever address it is sent.
        for (const warning of await importSlackEventsPublicUrl(
          io.env,
          settings,
        )) {
          io.err(`slack-app: ${warning}`);
        }
        return await finalize(
          command.agentId,
          deps,
          slackEventsBaseOf(settings, consoleOrigin),
          io,
        );
      }
      if (command.kind === "link") {
        const result = await wireSlackCliLinkAppService(
          deps,
        ).createLinkAppAsOperator(command.workspaceId, {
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
      }
      const service = wireSlackCliAppService(deps);
      const result = await service.createAgentAppAsOperator(
        command.workspaceId,
        command.agentId,
        { replace_uncertain: command.replaceUncertain },
      );
      io.out(
        JSON.stringify({
          outcome: result.created ? "created" : "exists",
          slack_app_id: result.slack_app.id,
          app_id: result.slack_app.app_id,
          agent_id: result.slack_app.agent_id,
          created_by_token_user: result.slack_app.created_by_token_user,
          warnings: result.warnings,
          next: `Install it from the agent's page in the console, or with a signed-in console session: POST /v1/agents/${result.slack_app.agent_id}/slack/install/start`,
        }),
      );
      return SLACK_APP_EXIT.created;
    } finally {
      await database.close();
    }
  } catch (error) {
    if (error instanceof SlackAppUsageError) {
      return fail(SLACK_APP_EXIT.usage, error.message);
    }
    if (error instanceof SlackConfigError) {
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
  process.exitCode = await runSlackApp(Bun.argv.slice(2), {
    env: process.env,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    loadKey: async (env) =>
      masterKeyConfigured(env) ? loadSecretKey(env) : null,
    async openDatabase(databaseUrl) {
      const pool = createEnforcedPool(
        databaseUrl,
        createLogger(),
        "slack-app",
        JOB_POOL_TIMEOUTS,
      );
      return { db: drizzle(pool, { schema }), close: () => pool.end() };
    },
  });
}

if (import.meta.main) {
  await runCommand();
}
