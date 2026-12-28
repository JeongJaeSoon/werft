import {
  ALLOWED_BY_PUBLIC_WEB_READ,
  type EgressDenialReason,
} from "@werft-ai/contracts";
import { mint } from "@werft-ai/system";
import { judgeEntryRequest } from "@werft-ai/system/entry-rules";
import { webAddressesIn, webAddressOf } from "@werft-ai/system/web-addresses";
import type { WebPageRead } from "../extensions/ports/web-page-reader.ts";
import { hashToken } from "../token-hash.ts";
import {
  type EgressForwardServiceDeps,
  forwardHostOf,
  openedAddress,
} from "./egress-forward-service.ts";
import type { WebReadCaller, WebReadStore } from "./ports/web-read.ts";
import { webPageText } from "./web-page-text.ts";

/** What the egress proxy handed back of one address's answer. */
export type WebReadAnswer = {
  status: number;
  type: string;
  encoding: string | null;
  location: string | null;
  body: Uint8Array;
};

export type WebReadServiceDeps = {
  store: WebReadStore;
  /** Has the egress proxy read the page a token stands for; null for no answer. */
  ask(token: string): Promise<WebReadAnswer | null>;
  /** Puts a refusal on the session's list. */
  refused(refusal: {
    caller: WebReadCaller;
    turnId: number | null;
    host: string;
    port: number;
    reason: EgressDenialReason;
    credentialRoute: boolean;
  }): Promise<unknown>;
} & Pick<
  EgressForwardServiceDeps,
  | "credentialRoute"
  | "modelEndpoint"
  | "installationHosts"
  | "mark"
  | "recordAccess"
  | "recordFailed"
>;

/** Redirects followed from one address, each judged as an address of its own. */
const FOLLOWED_REDIRECTS = 5;

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

type Judged =
  | { outcome: "asked"; answer: WebReadAnswer | null; met: boolean }
  | Exclude<WebPageRead, { outcome: "read" | "answered" }>;

/**
 * The assistant's web reads. Every address, a redirect's too, is judged here
 * by what `/forward` judges a session's own connection by, and then read by
 * the egress proxy under a token that stands for that one address. One no
 * admin allowed is open to the assistant only once its session came upon it.
 */
export function createWebReadService(deps: WebReadServiceDeps) {
  async function readOne(
    caller: WebReadCaller,
    address: string,
  ): Promise<Judged> {
    const url = new URL(address);
    const host = forwardHostOf(url.hostname.replace(/^\[|\]$/g, ""));
    if (host === null) return { outcome: "refused", why: "no_address" };
    const port = url.port === "" ? 443 : Number(url.port);
    const found = await deps.store.find(caller, { address, host, port });
    if (found.outcome === "stopped") return found;
    const refuse = async (
      reason: EgressDenialReason,
      credentialRoute = false,
    ): Promise<Judged> => {
      try {
        await deps.refused({
          caller,
          turnId: found.turnId,
          host,
          port,
          reason,
          credentialRoute,
        });
      } catch (error) {
        deps.recordFailed(error);
      }
      return { outcome: "refused", why: "not_open" };
    };
    if (found.address.outcome === "unlisted") {
      return refuse(found.address.blocked ? "blocked" : "not_listed");
    }
    const opened = await openedAddress(deps, found.address, host, port);
    if (opened === null) return refuse("not_listed", true);
    if (opened.rules !== undefined) {
      const verdict = judgeEntryRequest(opened.rules, {
        methods: ["GET"],
        path: url.pathname,
        rawPath: url.pathname,
      });
      if (!verdict.pass) return refuse(verdict.reason);
    }
    if (opened.allowedBy === ALLOWED_BY_PUBLIC_WEB_READ && !found.met) {
      return { outcome: "refused", why: "not_met" };
    }
    // Untold, no address can be held off the installation's own.
    if ((await deps.installationHosts()) === null) {
      return { outcome: "unavailable" };
    }
    // As for a session's own connection: each is written before anything
    // leaves, and one that cannot be throws.
    if ((await deps.mark.mark(caller)) === "stale") {
      return { outcome: "stopped" };
    }
    await deps.recordAccess({
      attemptId: caller.attemptId,
      host,
      port,
      network: opened.network,
      ...(opened.allowedBy === undefined
        ? {}
        : { allowedBy: opened.allowedBy }),
    });
    const token = mint("webReadToken");
    await deps.store.issue(
      hashToken(token),
      { ...caller, address, network: opened.network },
      { unmet: !found.met },
    );
    const answer = await deps.ask(token);
    // One no proxy asked about would keep its address.
    if (answer === null) await deps.store.spend(hashToken(token));
    return { outcome: "asked", answer, met: found.met };
  }

  return {
    async read(caller: WebReadCaller, asked: string): Promise<WebPageRead> {
      let address = webAddressOf(asked.trim());
      // The assistant made an address on the way here itself.
      let made = false;
      for (let followed = 0; followed <= FOLLOWED_REDIRECTS; followed++) {
        if (address === null) return { outcome: "refused", why: "no_address" };
        const one = await readOne(caller, address);
        if (one.outcome !== "asked") return one;
        const { answer } = one;
        if (answer === null) return { outcome: "unavailable" };
        made ||= !one.met;
        if (REDIRECTS.has(answer.status)) {
          const to = answer.location;
          address =
            to === null
              ? null
              : webAddressOf(URL.parse(to, address)?.href ?? "");
          if (address !== null) {
            await deps.store.keepLinks(caller, [address], { asked: made });
          }
          continue;
        }
        if (answer.status < 200 || answer.status > 299) {
          return { outcome: "answered", address, status: answer.status };
        }
        const page =
          answer.encoding === null || answer.encoding === "identity"
            ? webPageText({ address, type: answer.type, body: answer.body })
            : null;
        if (page === null) return { outcome: "refused", why: "no_text" };
        // Only what the model is shown: an address it cannot name is none.
        await deps.store.keepLinks(caller, [...webAddressesIn(page.text)], {
          asked: made,
        });
        return { outcome: "read", address, ...page };
      }
      return { outcome: "refused", why: "redirects" };
    },
  };
}

export type WebReadService = ReturnType<typeof createWebReadService>;
