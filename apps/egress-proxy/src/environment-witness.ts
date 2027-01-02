import { addressKey } from "./host-key.ts";
import type { ProxyLogger } from "./logger.ts";
import { unawaited } from "./unawaited.ts";

/**
 * What this proxy refused, by who asked, for the one question the API has of
 * it: whether a repository was prepared without being refused anything. A
 * command may pass without the file it was refused, so what it made is kept
 * only on every proxy's word. A reported refusal may be dropped on its way;
 * here one that was lost is known to be.
 */
export type RefusalJournal = {
  note(client: string, refusal: Refusal): void;
  /** What `client` was refused from `forMs` ago until `endedMs` ago. */
  of(client: string, forMs: number, endedMs: number): Witness;
};

/**
 * `address` is a host the forward port refused, `other` a request of a
 * credential route, and `unanswered` one this proxy could not judge or carry.
 */
export type Refusal =
  | { kind: "address"; host: string }
  | { kind: "other" }
  | { kind: "unanswered" };

export type Witness = {
  /** False where some of it is not known. */
  complete: boolean;
  hosts: string[];
  refused: boolean;
};

const KEPT = 10_000;
/** More hosts than these say nothing more. */
const HOSTS_TOLD = 20;

export function createRefusalJournal(
  now: () => number = () => performance.now(),
): RefusalJournal {
  const kept: { at: number; client: string; refusal: Refusal }[] = [];
  // Everything since then is in `kept`.
  let wholeSince = now();
  const keyOf = (client: string) => addressKey(client) ?? client;
  return {
    note(client, refusal) {
      kept.push({ at: now(), client: keyOf(client), refusal });
      if (kept.length > KEPT) wholeSince = kept.shift()?.at ?? now();
    },
    of(client, forMs, endedMs) {
      const since = now() - forMs;
      const until = now() - endedMs;
      const key = keyOf(client);
      const theirs = kept
        .filter(
          (one) => one.client === key && one.at >= since && one.at <= until,
        )
        .map(({ refusal }) => refusal);
      const hosts = theirs.flatMap((one) =>
        one.kind === "address" ? [one.host] : [],
      );
      return {
        complete:
          wholeSince < since &&
          !theirs.some(({ kind }) => kind === "unanswered"),
        hosts: [...new Set(hosts)].slice(0, HOSTS_TOLD),
        refused: theirs.some(({ kind }) => kind === "other"),
      };
    },
  };
}

/**
 * A credential route's answer that kept a file from its caller, the
 * registry's own among them. That a registry holds no such thing is not one:
 * package managers ask for what may not be there. Nor is that it has no time
 * for it now, which another try may find it has.
 */
export const refusalIn = (status: number): Refusal | null =>
  status < 400 || [404, 405, 410, 416].includes(status)
    ? null
    : {
        kind:
          status >= 500 || [408, 425, 429].includes(status)
            ? "unanswered"
            : "other",
      };

export const ENVIRONMENT_WITNESSES_PATH = "/environment-witnesses";

const TIMEOUT_MS = 5_000;

/**
 * Answers the API's question, which comes with its answer to an address
 * report, under the id of that report. One that does not land is asked again
 * at the next.
 */
export function createEnvironmentWitness(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  journal: RefusalJournal;
  /** Whether every package given in the last `forMs` was told to the API. */
  installsTold(forMs: number): Promise<boolean>;
}): (body: unknown, instance: string) => void {
  const url = new URL(ENVIRONMENT_WITNESSES_PATH, options.authorizerUrl);
  let answering = false;
  return (body, instance) => {
    const { id, client, for_ms, ended_ms } =
      (body as { environment?: Record<string, unknown> } | null)?.environment ??
      {};
    if (
      answering ||
      typeof id !== "string" ||
      typeof client !== "string" ||
      typeof for_ms !== "number" ||
      typeof ended_ms !== "number"
    ) {
      return;
    }
    answering = true;
    unawaited(options.logger, "environment witness", async () => {
      try {
        const told = await options.installsTold(for_ms);
        const { complete, ...said } = options.journal.of(
          client,
          for_ms,
          ended_ms,
        );
        const response = await fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            id,
            instance,
            complete: complete && told,
            ...said,
          }),
          redirect: "error",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        await response.body?.cancel();
        if (!response.ok) {
          options.logger.warn("Environment witness not taken", {
            status: response.status,
          });
        }
      } finally {
        answering = false;
      }
    });
  };
}
