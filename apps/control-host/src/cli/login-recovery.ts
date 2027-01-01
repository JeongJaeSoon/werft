import { randomUUID } from "node:crypto";
import {
  emailSchema,
  normalizeEmail,
  PASSWORD_RESET_TTL_MINUTES,
} from "@werft-ai/contracts";
import {
  createPostgresLoginSettingsStore,
  type Database,
  disableLoginProvidersAsOperator,
  enablePasswordLoginAsOperator,
  issueOperatorPasswordReset,
  loginProviders,
  notDeleted,
} from "@werft-ai/db";
import { UsageError } from "@werft-ai/platform";
import { asc } from "drizzle-orm";
import {
  generatePasswordResetToken,
  hashWebSessionToken,
  passwordResetLink,
} from "../api/auth.ts";
import { consoleOriginFrom } from "../api/slack-config.ts";
import { readArgs, UNREADABLE_ARGS, withUsage } from "./cli-args.ts";
import {
  type DatabaseCommandIo,
  runDatabaseCommand,
  runIoCommand,
} from "./database-command.ts";

// The way back in when sign-in is broken: for whoever can run a command in the
// API container, which is whoever holds the database.

export const LOGIN_RECOVERY_EXIT = {
  ok: 0,
  unexpected: 1,
  usage: 2,
  not_found: 3,
  blocked: 4,
} as const;

const USAGE = `Usage: bun run apps/control-host/src/cli/login-recovery.ts status
       bun run apps/control-host/src/cli/login-recovery.ts enable-password
       bun run apps/control-host/src/cli/login-recovery.ts disable-provider (--id <provider_id> | --all)
       bun run apps/control-host/src/cli/login-recovery.ts reset-password --email <owner's address>
  status           the providers, whether passwords are open to everyone, and who signs in with one
                   while they are closed. ready: whether the primary owner signs in with a password
                   now; login_blocked: whether their login is blocked
  enable-password  opens password sign-in to everyone again
  disable-provider turns the provider(s) off and ends the sessions made through them; if passwords
                   were closed and no provider is left on, opens them in the same transaction
  reset-password   prints a one-time link (60 minutes) that a live owner opens to create a password;
                   a new link voids the one before. Check some other way that the owner asked for
                   it. While passwords are closed, an owner who is not the primary owner confirms
                   it is them with this password and does not sign in with it
Environment: DATABASE_URL (required); CONSOLE_ORIGIN (without it, the link is a path alone)
Output: one line of JSON on stdout. reset-password's line carries the link; keep it out of logs.
Exit codes: 0 done (also when nothing had to change); 1 unexpected error; 2 usage;
            3 no such provider, or no live owner with that address;
            4 passwords are closed and that owner is blocked: another owner unblocks them first`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type LoginRecoveryCommand =
  | { command: "status" | "enable-password" }
  | { command: "disable-provider"; target: { id: string } | "all" }
  | { command: "reset-password"; email: string };

export function parseLoginRecoveryCommand(
  argv: string[],
): LoginRecoveryCommand {
  const usage = (message?: string) => new UsageError(withUsage(USAGE, message));
  const parsed = readArgs(
    argv,
    {
      id: { type: "string" },
      all: { type: "boolean" },
      email: { type: "string" },
    },
    () => usage(UNREADABLE_ARGS),
  );
  const [command, ...extra] = parsed.positionals;
  const { id, all, email } = parsed.values;
  if (extra.length > 0) throw usage();
  const none = id === undefined && all === undefined && email === undefined;
  switch (command) {
    case "status":
    case "enable-password":
      if (!none) throw usage();
      return { command };
    case "disable-provider":
      if (email !== undefined || (id === undefined) === (all === undefined)) {
        throw usage("give one of --id and --all");
      }
      if (id === undefined) return { command, target: "all" };
      // Checked here: a malformed id would reach the uuid column as a 22P02.
      if (!UUID.test(id)) throw usage("--id must be a UUID");
      return { command, target: { id: id.toLowerCase() } };
    case "reset-password": {
      if (id !== undefined || all !== undefined || email === undefined) {
        throw usage("--email is required");
      }
      const address = emailSchema.safeParse(email);
      if (!address.success) throw usage("--email must be an email address");
      return { command, email: normalizeEmail(address.data) };
    }
    default:
      throw usage();
  }
}

export type LoginRecoveryIo = DatabaseCommandIo;

async function run(
  command: LoginRecoveryCommand,
  db: Database,
  env: LoginRecoveryIo["env"],
): Promise<{ exit: number; line: Record<string, unknown> }> {
  const { ok, not_found, blocked } = LOGIN_RECOVERY_EXIT;
  switch (command.command) {
    case "status": {
      const settings = await createPostgresLoginSettingsStore(db).read();
      const providers = await db
        .select({
          id: loginProviders.id,
          display_name: loginProviders.displayName,
          issuer: loginProviders.issuer,
          enabled: loginProviders.enabled,
        })
        .from(loginProviders)
        .where(notDeleted(loginProviders))
        .orderBy(asc(loginProviders.displayName), asc(loginProviders.id));
      return {
        exit: ok,
        line: {
          outcome: "ok",
          password_login: settings.passwordLogin,
          emergency_login: {
            email: settings.emergencyLogin.email,
            // False: the primary owner does not sign in with a password now.
            ready: settings.emergencyLogin.ready,
            login_blocked: settings.emergencyLogin.blocked,
          },
          providers,
        },
      };
    }
    case "enable-password": {
      const { outcome } = await enablePasswordLoginAsOperator(db);
      return { exit: ok, line: { outcome, password_login: "on" } };
    }
    case "disable-provider": {
      const result = await disableLoginProvidersAsOperator(db, command.target);
      if (result.outcome === "not_found") {
        return { exit: not_found, line: { outcome: "not_found" } };
      }
      return {
        exit: ok,
        line: {
          outcome: "disabled",
          providers: result.providers.map((provider) => ({
            id: provider.id,
            display_name: provider.displayName,
            sessions_revoked: provider.sessionsRevoked,
          })),
          password_login_opened: result.passwordLoginOpened,
        },
      };
    }
    case "reset-password": {
      const token = generatePasswordResetToken();
      const link = passwordResetLink(token, consoleOriginFrom(env));
      const issued = await issueOperatorPasswordReset(db, {
        id: randomUUID(),
        email: command.email,
        tokenHash: hashWebSessionToken(token),
        ttlMs: PASSWORD_RESET_TTL_MINUTES * 60_000,
        receiptId: randomUUID(),
      });
      if (issued.outcome === "not_found") {
        return { exit: not_found, line: { outcome: "not_found" } };
      }
      if (issued.outcome === "blocked") {
        return {
          exit: blocked,
          line: {
            outcome: "blocked",
            next: "Another owner has to unblock them on the console's Members screen first. Then run this again.",
          },
        };
      }
      return {
        exit: ok,
        line: {
          outcome: "issued",
          user_id: issued.userId,
          link,
          token,
          expires_at: issued.expiresAt.toISOString(),
        },
      };
    }
  }
}

/** Returns the exit code. Only reset-password's line carries a secret. */
export async function runLoginRecovery(
  argv: string[],
  io: LoginRecoveryIo,
): Promise<number> {
  return runDatabaseCommand(argv, io, {
    name: "login-recovery",
    exit: LOGIN_RECOVERY_EXIT,
    parse: parseLoginRecoveryCommand,
    run: (command, db) => run(command, db, io.env),
  });
}

export async function runCommand(): Promise<void> {
  await runIoCommand("login-recovery", runLoginRecovery);
}

if (import.meta.main) {
  await runCommand();
}
