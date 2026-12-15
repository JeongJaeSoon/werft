// Lists the conversation runtimes' tokens, or takes one back. Run inside the
// API's container, whose operator socket it reaches:
//
//   bun run apps/control-host/src/cli/conversation-runtime-tokens.ts list
//   bun run apps/control-host/src/cli/conversation-runtime-tokens.ts revoke --id <token_id>
//
// A revoke ends the turns the token holds; its runtime is refused from then
// on, and the same Pod or hostname enrols no more. Nobody is signed in here,
// so the record of a revoke is the API's log, which names the user and host
// that ran this. A token's text is never printed: the server keeps none.
import { hostname } from "node:os";
import { z } from "zod";
import {
  conversationRuntimeConfigFromEnv,
  DEFAULT_CONVERSATION_TURN_SOCKET,
  OPERATOR_RUNTIME_TOKENS_PATH,
} from "../api/conversation-runtime.ts";
import type { OperatorRuntimeTokenAnswer } from "../api/conversation-runtime-tokens-admin.ts";
import { readArgs } from "./cli-args.ts";
import { operatorUser } from "./conversation-turn.ts";

/** Part of the CLI contract: scripts branch on these. */
export const CONVERSATION_RUNTIME_TOKENS_EXIT = {
  done: 0,
  unexpected: 1,
  usage: 2,
  /** No live token has that id. */
  notFound: 3,
  /** The conversation runtime is off for this API, or the API is not running here. */
  off: 4,
} as const;

const USAGE = `usage: conversation-runtime-tokens.ts list
       conversation-runtime-tokens.ts revoke --id <token_id>`;

export async function main(
  args: readonly string[],
  env: Record<string, string | undefined> = process.env,
  out: { log(line: string): void; error(line: string): void } = console,
): Promise<number> {
  let command: string | undefined;
  let id: string | undefined;
  try {
    const parsed = readArgs(
      args,
      { id: { type: "string" } },
      () => new Error(USAGE),
    );
    const [first, ...extra] = parsed.positionals;
    if (extra.length > 0) throw new Error(USAGE);
    command = first;
    id = parsed.values.id;
  } catch {
    out.error(USAGE);
    return CONVERSATION_RUNTIME_TOKENS_EXIT.usage;
  }
  const revoking = command === "revoke";
  if (
    (command !== "list" && !revoking) ||
    (id !== undefined) !== revoking ||
    (revoking && !z.uuid().safeParse(id).success)
  ) {
    out.error(USAGE);
    return CONVERSATION_RUNTIME_TOKENS_EXIT.usage;
  }
  // Said here rather than as a socket error: the API opens the socket only
  // when the conversation runtime is on.
  if (conversationRuntimeConfigFromEnv(env) === null) {
    out.error(
      "The conversation runtime is off for this API: CONVERSATION_RUNTIME_TOKEN is not set",
    );
    return CONVERSATION_RUNTIME_TOKENS_EXIT.off;
  }
  let response: Response;
  try {
    response = await fetch(
      `http://conversation-turns${OPERATOR_RUNTIME_TOKENS_PATH}${revoking ? "/revoke" : ""}`,
      {
        unix: env.CONVERSATION_TURN_SOCKET || DEFAULT_CONVERSATION_TURN_SOCKET,
        method: revoking ? "POST" : "GET",
        headers: { "content-type": "application/json" },
        body: revoking
          ? JSON.stringify({
              id,
              operator: { user: operatorUser(), host: hostname() },
            })
          : undefined,
      } as RequestInit,
    );
  } catch {
    out.error(
      "The API's operator socket does not answer: run this inside the running API's container",
    );
    return CONVERSATION_RUNTIME_TOKENS_EXIT.off;
  }
  const answer = (await response
    .json()
    .catch(() => null)) as OperatorRuntimeTokenAnswer | null;
  if (
    answer !== null &&
    "outcome" in answer &&
    answer.outcome === "not_found"
  ) {
    out.error("No live conversation runtime token has that id");
    return CONVERSATION_RUNTIME_TOKENS_EXIT.notFound;
  }
  if (
    answer === null ||
    !response.ok ||
    ("outcome" in answer && answer.outcome !== "revoked")
  ) {
    out.error("The API could not do it; its log has the reason");
    return CONVERSATION_RUNTIME_TOKENS_EXIT.unexpected;
  }
  out.log(JSON.stringify(answer));
  return CONVERSATION_RUNTIME_TOKENS_EXIT.done;
}

export async function runCommand(): Promise<void> {
  process.exit(await main(process.argv.slice(2)));
}

if (import.meta.main) {
  await runCommand();
}
