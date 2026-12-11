import { parseArgs } from "node:util";
import {
  SESSION_SCOPE_VALUES,
  type SessionScope,
  sessionScopeSchema,
} from "@werft-ai/contracts";
import { findLiveRole, findWorkspace } from "@werft-ai/db";
import { createLogger } from "@werft-ai/observability";
import { messageOf } from "@werft-ai/platform";
import { DatabaseApiKeyStore, issueApiKey } from "../api/keys.ts";
import { withJobDatabase } from "../job-database.ts";

/**
 * `--scopes` is required: a key that silently got every scope, recovery
 * included, is what scoped keys exist to stop. Order and duplicates do not
 * matter; the stored list is the vocabulary's order.
 */
function parseScopes(value: string): SessionScope[] {
  const words = value
    .split(",")
    .map((word) => word.trim())
    .filter((word) => word.length > 0);
  if (words.length === 0) {
    throw new Error("--scopes must name at least one scope");
  }
  const unknown = words.filter(
    (word) => !sessionScopeSchema.safeParse(word).success,
  );
  if (unknown.length > 0) {
    throw new Error(
      `Unknown scope ${unknown.join(", ")}; expected ${SESSION_SCOPE_VALUES.join(", ")}`,
    );
  }
  return SESSION_SCOPE_VALUES.filter((scope) => words.includes(scope));
}

const USAGE = `Usage: bun run apps/control-host/src/cli/keys.ts create <owner_id> --scopes <scope>[,<scope>...]
       bun run apps/control-host/src/cli/keys.ts create --workspace <workspace_id> --personal <user_id> --scopes <scope>[,<scope>...]
       bun run apps/control-host/src/cli/keys.ts revoke <key_id>
Scopes: ${SESSION_SCOPE_VALUES.join(", ")}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type KeysCommand =
  | ({ command: "create" } & (
      | { ownerId: string; scopes: SessionScope[] }
      | { workspaceId: string; scopes: SessionScope[]; personalFor: string }
    ))
  | { command: "revoke"; keyId: string };

function parseStrict(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      options: {
        scopes: { type: "string" },
        workspace: { type: "string" },
        personal: { type: "string" },
      },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    throw new Error(`${messageOf(error)}\n${USAGE}`);
  }
}

function scopesOption(value: string): SessionScope[] {
  try {
    return parseScopes(value);
  } catch (error) {
    throw new Error(`${messageOf(error)}\n${USAGE}`);
  }
}

function uuidOption(value: string, name: string): string {
  if (!UUID.test(value)) throw new Error(`${name} must be a UUID\n${USAGE}`);
  return value.toLowerCase();
}

export function parseKeysCommand(argv: string[]): KeysCommand {
  const parsed = parseStrict(argv);
  const [command, target, ...extra] = parsed.positionals;
  const { workspace, personal } = parsed.values;
  if (command === "create" && workspace !== undefined) {
    if (target !== undefined) throw new Error(USAGE);
    if (parsed.values.scopes === undefined) {
      throw new Error(`--scopes is required\n${USAGE}`);
    }
    const workspaceId = uuidOption(workspace, "--workspace");
    if (personal === undefined) {
      throw new Error(
        `--workspace needs --personal: a key in a workspace is a member's own\n${USAGE}`,
      );
    }
    return {
      command: "create",
      workspaceId,
      scopes: scopesOption(parsed.values.scopes),
      personalFor: uuidOption(personal, "--personal"),
    };
  }
  if (personal !== undefined) {
    throw new Error(`--personal needs --workspace\n${USAGE}`);
  }
  // An empty target is still an argument: it gets the reason below.
  if (target === undefined || extra.length > 0) {
    throw new Error(USAGE);
  }
  if (command === "revoke") {
    if (parsed.values.scopes !== undefined || workspace !== undefined) {
      throw new Error(USAGE);
    }
    // Checked here: a malformed id would reach the uuid column as a 22P02.
    if (!UUID.test(target)) {
      throw new Error(`key_id must be a UUID\n${USAGE}`);
    }
    return { command: "revoke", keyId: target.toLowerCase() };
  }
  if (command !== "create") {
    throw new Error(USAGE);
  }
  if (parsed.values.scopes === undefined) {
    throw new Error(`--scopes is required\n${USAGE}`);
  }
  const ownerId = target.trim();
  if (!ownerId) {
    throw new Error(`owner_id must not be empty\n${USAGE}`);
  }
  return {
    command: "create",
    ownerId,
    scopes: scopesOption(parsed.values.scopes),
  };
}

export async function runCommand(): Promise<void> {
  let command: ReturnType<typeof parseKeysCommand>;
  try {
    command = parseKeysCommand(Bun.argv.slice(2));
  } catch (error) {
    // An operator's typo, not a crash: the message and usage, no stack.
    console.error(messageOf(error));
    process.exitCode = 1;
    return;
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL is required");
    process.exitCode = 1;
    return;
  }

  await withJobDatabase("keys", databaseUrl, createLogger(), async ({ db }) => {
    const store = new DatabaseApiKeyStore(db);
    if (command.command === "revoke") {
      const result = await store.revoke(command.keyId);
      if (result.outcome === "not_found") {
        console.error(`API key ${command.keyId} not found`);
        process.exitCode = 1;
        return;
      }
      console.log(
        `${result.outcome} ${command.keyId} owner=${result.ownerId} revoked_at=${result.revokedAt.toISOString()}`,
      );
      return;
    }
    if ("workspaceId" in command) {
      if (!(await findWorkspace(db, command.workspaceId))) {
        console.error(`Workspace ${command.workspaceId} not found`);
        process.exitCode = 1;
        return;
      }
      if (
        (await findLiveRole(db, command.personalFor, command.workspaceId)) ===
        null
      ) {
        console.error(
          `User ${command.personalFor} is not a live member of workspace ${command.workspaceId}`,
        );
        process.exitCode = 1;
        return;
      }
    }
    const issued = await issueApiKey(store, command);
    // stdout carries the plaintext alone so scripts can capture it; the id,
    // which `revoke` takes, goes to stderr.
    console.error(`key_id ${issued.keyId}`);
    console.log(issued.plaintext);
  });
}

if (import.meta.main) {
  await runCommand();
}
