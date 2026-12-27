// The operator's one-shot commands in the API image, run through the control
// host's executable:
//
//   bun run apps/control-host/src/main.ts admin bootstrap-owner --email <address> --out <file>
//   bun run apps/control-host/src/main.ts admin set-primary-owner --email <address>
//
// set-primary-owner names a live admin the primary owner, for when the one
// there is cannot hand it on. The previous one stays an admin. While password
// sign-in is closed the primary owner is the one who signs in with one: whoever
// has none is given a one-time token to set it, printed here and nowhere else.
//
// bootstrap-owner issues the one-time link that makes the first owner, for that
// address alone, while the install has no live owner (first install, or every
// owner lost); running it again replaces the earlier link. The link goes into
// --out, created with mode 0600 and never overwritten, and nowhere else: the
// screen shows the file and the expiry, and the audit line names the link by id.

import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import { resolve } from "node:path";
import {
  emailSchema,
  normalizeEmail,
  PASSWORD_RESET_TTL_MINUTES,
} from "@werft-ai/contracts";
import {
  DatabaseIdentityStore,
  type OperatorPrimaryOwnerResult,
  setPrimaryOwnerAsOperator,
} from "@werft-ai/db";
import {
  createLogger,
  type LogRecord,
  type LogSink,
  type StructuredLogger,
  withheldParams,
} from "@werft-ai/observability";
import { type IdentityStore, messageOf } from "@werft-ai/platform";
import {
  generatePasswordResetToken,
  hashWebSessionToken,
  issueSetupToken,
  setupLinkPath,
} from "../api/auth.ts";
import { consoleOriginFrom } from "../api/slack-config.ts";
import { withJobDatabase } from "../job-database.ts";
import { readArgs, withUsage } from "./cli-args.ts";
import { removedCommand } from "./removed-command.ts";

export const ADMIN_USAGE = `usage: bun run apps/control-host/src/main.ts admin bootstrap-owner --email <address> --out <file>
       bun run apps/control-host/src/main.ts admin set-primary-owner --email <address>`;

/** set-primary-owner: no live admin has the address. */
export const NOT_A_LIVE_ADMIN_EXIT = 3;

/** PID 1's stdout: the container's log under Docker and Kubernetes alike. */
export const CONTAINER_LOG_PATH = "/proc/1/fd/1";

export type BootstrapOwnerArgs = { email: string; out: string };

const refusal = (error: unknown) =>
  new Error(withUsage(ADMIN_USAGE, messageOf(error)));

export function parseBootstrapOwnerArgs(argv: string[]): BootstrapOwnerArgs {
  const parsed = readArgs(
    argv,
    { email: { type: "string" }, out: { type: "string" } },
    refusal,
  );
  const [command, ...extra] = parsed.positionals;
  if (command !== "bootstrap-owner" || extra.length > 0) {
    throw new Error(ADMIN_USAGE);
  }
  const { email, out } = parsed.values;
  if (!email || !emailSchema.safeParse(email.trim()).success) {
    throw new Error(`--email must be an email address\n${ADMIN_USAGE}`);
  }
  if (!out) throw new Error(`--out is required\n${ADMIN_USAGE}`);
  return { email: normalizeEmail(email), out };
}

/** What --out holds, in the field names POST /v1/invites answers with. */
export function setupLinkFile(
  token: string,
  expiresAt: Date,
  consoleOrigin: string | null,
): string {
  const acceptPath = setupLinkPath(token);
  return `${JSON.stringify(
    {
      accept_path: acceptPath,
      accept_url:
        consoleOrigin === null
          ? null
          : new URL(acceptPath, consoleOrigin).toString(),
      expires_at: expiresAt.toISOString(),
    },
    null,
    2,
  )}\n`;
}

/**
 * Appends each record to `path` (the container's log); when that cannot be
 * opened or written, the record goes to stderr instead and says why, so the
 * audit line is never lost.
 */
export function containerLogSink(path = CONTAINER_LOG_PATH): LogSink {
  return {
    write(record: LogRecord) {
      try {
        appendFileSync(path, `${JSON.stringify(record)}\n`);
      } catch (error) {
        console.error(
          JSON.stringify({
            ...record,
            audit_sink: "stderr",
            audit_sink_error: `${path}: ${messageOf(error)}`,
          }),
        );
      }
    },
  };
}

/**
 * The audit line's logger. It writes at info whatever LOG_LEVEL the
 * installation runs at: a link that is issued is always on record.
 */
export function auditLogger(path = CONTAINER_LOG_PATH): StructuredLogger {
  return createLogger({ level: "info", sinks: [containerLogSink(path)] });
}

/** The audit line of an issued link. Never the token or the link. */
export function auditSetupLinkIssued(
  logger: StructuredLogger,
  link: { id: string; email: string; expiresAt: Date },
): void {
  logger.info("Setup link issued", {
    event: "setup_link_issued",
    setup_link_id: link.id,
    email: link.email,
    expires_at: link.expiresAt.toISOString(),
  });
}

export type BootstrapOwnerOutcome =
  | { outcome: "issued"; path: string; expiresAt: Date }
  | { outcome: "admin_exists" };

/**
 * The file is created before the link is issued, so a path that cannot be
 * written leaves the earlier link in place; it is removed again when no link
 * is issued or the write fails. The audit line goes out as soon as the link
 * is issued, so a link that is live is on record even when the file write fails.
 */
export async function bootstrapOwner(
  args: BootstrapOwnerArgs,
  deps: {
    store: Pick<IdentityStore, "issueSetupLink">;
    consoleOrigin: string | null;
    audit: StructuredLogger;
  },
): Promise<BootstrapOwnerOutcome> {
  const path = resolve(args.out);
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, "wx", 0o600);
  } catch (error) {
    throw new Error(
      `--out ${path}: ${messageOf(error)} (the file must not exist yet)`,
      { cause: error },
    );
  }
  let issued: Awaited<ReturnType<typeof issueSetupToken>> = null;
  try {
    // open's mode is narrowed by the umask only; this holds it at 0600.
    await handle.chmod(0o600);
    issued = await issueSetupToken(deps.store, args.email);
    if (issued !== null) {
      auditSetupLinkIssued(deps.audit, {
        id: issued.id,
        email: args.email,
        expiresAt: issued.expiresAt,
      });
      await handle.writeFile(
        setupLinkFile(issued.token, issued.expiresAt, deps.consoleOrigin),
      );
      await handle.sync();
    }
  } catch (error) {
    await handle.close();
    await rm(path, { force: true });
    throw error;
  }
  await handle.close();
  if (issued === null) {
    await rm(path, { force: true });
    return { outcome: "admin_exists" };
  }
  return { outcome: "issued", path, expiresAt: issued.expiresAt };
}

export function parseSetPrimaryOwnerArgs(argv: string[]): { email: string } {
  const parsed = readArgs(argv, { email: { type: "string" } }, refusal);
  const [command, ...extra] = parsed.positionals;
  if (command !== "set-primary-owner" || extra.length > 0) {
    throw new Error(ADMIN_USAGE);
  }
  const email = parsed.values.email;
  if (!email || !emailSchema.safeParse(email.trim()).success) {
    throw new Error(`--email must be an email address\n${ADMIN_USAGE}`);
  }
  return { email: normalizeEmail(email) };
}

/** The naming, and its audit line as soon as it is committed. */
export async function setPrimaryOwner(
  args: { email: string },
  deps: {
    set: (email: string) => Promise<OperatorPrimaryOwnerResult>;
    audit: StructuredLogger;
  },
): Promise<OperatorPrimaryOwnerResult> {
  const result = await deps.set(args.email);
  if (result.outcome === "set") {
    deps.audit.info("Primary owner set by the operator", {
      event: "primary_owner_set",
      by: "operator_cli",
      workspace_id: result.workspaceId,
      user_id: result.userId,
      previous_user_id: result.previousUserId,
      email: args.email,
    });
  }
  return result;
}

async function runSetPrimaryOwner(
  argv: string[],
  env: NodeJS.ProcessEnv,
  withDatabase: typeof withJobDatabase,
): Promise<number> {
  let args: { email: string };
  try {
    args = parseSetPrimaryOwnerArgs(argv);
  } catch (error) {
    console.error(messageOf(error));
    return 2;
  }
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL is required");
    return 1;
  }
  const poolLogger = createLogger({
    sinks: [{ write: (record) => console.error(JSON.stringify(record)) }],
  });
  const token = generatePasswordResetToken();
  try {
    const result = await withDatabase(
      "set-primary-owner",
      databaseUrl,
      poolLogger,
      ({ db }) =>
        setPrimaryOwner(args, {
          set: (email) =>
            setPrimaryOwnerAsOperator(db, {
              email,
              receiptId: randomUUID(),
              link: {
                id: randomUUID(),
                tokenHash: hashWebSessionToken(token),
                ttlMs: PASSWORD_RESET_TTL_MINUTES * 60_000,
                receiptId: randomUUID(),
              },
            }),
          audit: auditLogger(),
        }),
    );
    if (result.outcome === "not_found") {
      console.error(
        "No live admin has that address. Make the person an admin first, then run this again.",
      );
      return NOT_A_LIVE_ADMIN_EXIT;
    }
    console.log(
      `${result.outcome} user_id=${result.userId} workspace_id=${result.workspaceId}`,
    );
    if (result.passwordLinkExpiresAt !== null) {
      console.log(
        `Password sign-in is closed and they have no password. Set one with this token before ${result.passwordLinkExpiresAt.toISOString()} (POST /v1/auth/password-reset {"token","password"}):`,
      );
      console.log(token);
    }
    return 0;
  } catch (error) {
    console.error(withheldParams(messageOf(error)));
    return 1;
  }
}

/** `admin ...` from main.ts; the exit code. */
export async function runAdmin(
  argv: string[],
  env: NodeJS.ProcessEnv = process.env,
  withDatabase: typeof withJobDatabase = withJobDatabase,
): Promise<number> {
  if (argv[0] === "close-session") {
    console.error(
      removedCommand(
        "The session goes on. A workspace admin ends it with Admin stop in the console's session list, or POST /v1/workspace/sessions/{session_id}/terminate. One the admin cannot see is stopped with POST /v1/workspace/sessions/{session_id}/execution-revocation.",
      ),
    );
    return 2;
  }
  if (argv[0] === "set-primary-owner") {
    return runSetPrimaryOwner(argv, env, withDatabase);
  }
  let args: BootstrapOwnerArgs;
  let consoleOrigin: string | null;
  try {
    args = parseBootstrapOwnerArgs(argv);
    consoleOrigin = consoleOriginFrom(env);
  } catch (error) {
    console.error(messageOf(error));
    return 2;
  }
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL is required");
    return 1;
  }
  // stdout carries the path and the expiry alone; the pool's own lines go to
  // stderr.
  const poolLogger = createLogger({
    sinks: [{ write: (record) => console.error(JSON.stringify(record)) }],
  });
  try {
    const result = await withDatabase(
      "bootstrap-owner",
      databaseUrl,
      poolLogger,
      ({ db }) =>
        bootstrapOwner(args, {
          store: new DatabaseIdentityStore(db),
          consoleOrigin,
          audit: auditLogger(),
        }),
    );
    if (result.outcome === "admin_exists") {
      console.error(
        "A live owner exists, so no setup link is issued. An owner invites people from the console.",
      );
      return 1;
    }
    console.log(`file: ${result.path}`);
    console.log(`expires_at: ${result.expiresAt.toISOString()}`);
    return 0;
  } catch (error) {
    console.error(withheldParams(messageOf(error)));
    return 1;
  }
}
