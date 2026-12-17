import { generateKeyPairSync, X509Certificate } from "node:crypto";
import type { ProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";

/**
 * The certificates this proxy ends TLS with on an address whose entries
 * name methods or paths: one per host, signed by the API for the public key
 * of the one key pair this process makes for itself. The authority's key
 * never comes here; this process's own never leaves it, and is written
 * nowhere.
 */

export type Leaf = {
  /** The certificate, PEM. */
  cert: string;
  /** When it ends, in epoch milliseconds, read off the certificate. */
  notAfter: number;
};

export type LeafCerts = {
  /** The private half every leaf is for, PEM: handed to the TLS server only. */
  readonly key: string;
  /**
   * The host's leaf, asked for when none is held or the held one is past
   * two thirds of its life. `refused`: the API signs none for this host.
   * Null: none could be had now, and nothing may be ended with one.
   */
  get(host: string): Promise<Leaf | "refused" | null>;
};

const ASK_TIMEOUT_MS = 5_000;
/** Hosts whose leaf is held; the one unused longest goes first. */
const LEAVES_KEPT = 1024;
/** A leaf this near its end is not presented: the client's clock may be ahead. */
const END_MARGIN_MS = 60_000;

const pemOf = (der: Uint8Array): string =>
  `-----BEGIN CERTIFICATE-----\n${Buffer.from(der)
    .toString("base64")
    .replace(/(.{64})/g, "$1\n")
    .trimEnd()}\n-----END CERTIFICATE-----\n`;

type Held = { leaf: Leaf; refreshAt: number };

export function createLeafCerts(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  askTimeoutMs?: number;
  kept?: number;
  /** Epoch milliseconds: a certificate's end is a wall clock time. */
  now?: () => number;
}): LeafCerts {
  const { logger } = options;
  const url = new URL("/leaf", options.authorizerUrl);
  const askMs = options.askTimeoutMs ?? ASK_TIMEOUT_MS;
  const kept = options.kept ?? LEAVES_KEPT;
  const now = options.now ?? Date.now;
  const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const spki = pair.publicKey.export({ format: "der", type: "spki" });
  const publicKey = spki.toString("base64");
  const key = pair.privateKey.export({ format: "pem", type: "pkcs8" });
  const held = new Map<string, Held>();
  const asking = new Map<string, Promise<Leaf | "refused" | null>>();

  /** The answer's certificate, only if it is for this host and this key. */
  function leafOf(host: string, body: unknown): Leaf | null {
    const text = (body as { certificate?: unknown } | null)?.certificate;
    if (typeof text !== "string") return null;
    try {
      const der = Buffer.from(text, "base64");
      const certificate = new X509Certificate(der);
      const subject = certificate.publicKey.export({
        format: "der",
        type: "spki",
      });
      if (!subject.equals(spki)) return null;
      if (certificate.checkHost(host) === undefined) return null;
      const notAfter = Date.parse(certificate.validTo);
      return Number.isFinite(notAfter) ? { cert: pemOf(der), notAfter } : null;
    } catch {
      return null;
    }
  }

  async function ask(host: string): Promise<Leaf | "refused" | null> {
    const started = performance.now();
    let status: number | null = null;
    let answer: Leaf | "refused" | null = null;
    let error: string | undefined;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ host, public_key: publicKey }),
        redirect: "error",
        signal: AbortSignal.timeout(askMs),
      });
      status = response.status;
      if (status === 200) {
        answer = leafOf(host, await response.json().catch(() => null));
      } else {
        await response.body?.cancel();
        if (status === 400) answer = "refused";
      }
    } catch (caught) {
      error = messageOf(caught);
    }
    const fields = {
      host,
      outcome:
        answer === null
          ? "unread"
          : answer === "refused"
            ? "refused"
            : "signed",
      status,
      ask_ms: Math.round(performance.now() - started),
      ...(error === undefined ? {} : { error }),
    };
    if (answer === null) logger.warn("Leaf certificate not had", fields);
    else logger.info("Leaf certificate asked", fields);
    return answer;
  }

  function keep(host: string, leaf: Leaf, at: number): void {
    held.delete(host);
    held.set(host, {
      leaf,
      refreshAt: at + ((leaf.notAfter - at) * 2) / 3,
    });
    for (const oldest of held.keys()) {
      if (held.size <= kept) break;
      held.delete(oldest);
    }
  }

  return {
    key,
    async get(host) {
      const at = now();
      const have = held.get(host);
      const usable =
        have !== undefined && at < have.leaf.notAfter - END_MARGIN_MS
          ? have
          : undefined;
      if (usable !== undefined) {
        // Used now: the last to go.
        held.delete(host);
        held.set(host, usable);
        if (at < usable.refreshAt) return usable.leaf;
      }
      let flying = asking.get(host);
      if (flying === undefined) {
        flying = ask(host).finally(() => asking.delete(host));
        asking.set(host, flying);
      }
      const answer = await flying;
      if (answer !== null && answer !== "refused") {
        keep(host, answer, now());
        return answer;
      }
      // A leaf not yet ended stands while a new one cannot be had.
      return usable?.leaf ?? answer;
    },
  };
}
