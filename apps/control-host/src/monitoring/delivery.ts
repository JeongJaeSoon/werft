import type { MonitoringFailure, MonitoringSignal } from "@werft-ai/contracts";
import type { OpenMonitoringRecord } from "@werft-ai/db";
import { type OtlpBody, rejectedRecords } from "@werft-ai/observability/otel";
import type { EndpointNetwork } from "@werft-ai/platform";
import { OidcUnavailableError } from "../api/oidc/errors.ts";
import {
  hostPortOf,
  type NetworkPolicy,
  type PinnedRequest,
} from "../api/oidc/provider-http.ts";
import { headersOf, signalUrlOf } from "./destinations.ts";
import { environmentTarget } from "./environment.ts";

const TIMEOUT_MS = 10_000;
const LONGEST_RETRY_AFTER_MS = 60_000;

/** Whether an address is public, on the internal network, or neither. */
export type EndpointNetworkCheck = (
  endpoint: string,
) => Promise<EndpointNetwork>;

/** What of a connection a request is made from. */
export type Receiver = Pick<
  OpenMonitoringRecord,
  "target" | "credential" | "environmentUrl"
>;

/** The environment's collector as this process was started with. */
export type EnvironmentCollector = {
  /** The whole traces address, with what the stored one leaves out. */
  url: string;
  /** The same, without a query: what a carried connection keeps. */
  storedUrl: string;
  /** Sent where the stored ones cannot be: the server has no master key, or another one. */
  headers: Readonly<Record<string, string>>;
  tenantHeaders: (
    workspaceId: string | undefined,
  ) => Readonly<Record<string, string>>;
};

export type Delivery =
  | { ok: true }
  | {
      ok: false;
      failure: MonitoringFailure;
      /** Whether the same data may be sent again. */
      again: boolean;
      /** Whether the receiver took none of it, as far as can be told. */
      untaken: boolean;
      retryAfterMs: number | null;
    };

export type Deliver = (
  receiver: Receiver,
  signal: MonitoringSignal,
  body: OtlpBody,
  /** Whose spans these are, where the environment's collector keeps them apart. */
  workspaceId?: string,
) => Promise<Delivery>;

const failed = (
  reason: MonitoringFailure["reason"],
  options: {
    status?: number;
    again?: boolean;
    untaken?: boolean;
    retryAfterMs?: number | null;
  } = {},
): Delivery => ({
  ok: false,
  failure: { reason, status: options.status ?? null },
  again: options.again ?? false,
  untaken: options.untaken ?? true,
  retryAfterMs: options.retryAfterMs ?? null,
});

/** `Retry-After` in seconds or as a date; null with neither. */
function retryAfterMs(headers: Headers | undefined): number | null {
  const raw = headers?.get("retry-after")?.trim();
  if (!raw) return null;
  const ms = /^\d+$/.test(raw)
    ? Number(raw) * 1000
    : Date.parse(raw) - Date.now();
  if (!Number.isFinite(ms)) return null;
  return Math.min(Math.max(ms, 0), LONGEST_RETRY_AFTER_MS);
}

/** The statuses OTLP has a sender try again after. */
const RETRYABLE: ReadonlySet<number> = new Set([429, 502, 503, 504]);

function failureOfStatus(status: number, headers?: Headers): Delivery {
  const reason = (): MonitoringFailure["reason"] => {
    if (status >= 500) return "receiver_error";
    if (status === 401 || status === 403) return "credential_refused";
    if (status === 404 || status === 405) return "not_found";
    if (status === 413) return "too_large";
    if (status === 429) return "too_many_requests";
    if (status >= 300 && status < 400) return "redirected";
    return "request_refused";
  };
  return failed(reason(), {
    status,
    again: RETRYABLE.has(status),
    retryAfterMs: retryAfterMs(headers),
  });
}

/**
 * Whether a connection is still the environment's own collector, as carried
 * over: the address is in the environment as it was then. Only then may it
 * be one an address typed in the console may not.
 */
export const isEnvironments = (
  receiver: Pick<Receiver, "environmentUrl">,
  environment: EnvironmentCollector | null,
): environment is EnvironmentCollector =>
  receiver.environmentUrl !== null &&
  receiver.environmentUrl === environment?.storedUrl;

/**
 * Whether a connection goes to the address the environment names now, carried
 * over or typed in the console. Only there do the headers that keep
 * workspaces apart go.
 */
export const keepsTenantsApart = (
  { target }: Pick<Receiver, "target">,
  environment: EnvironmentCollector | null,
): environment is EnvironmentCollector =>
  environment !== null &&
  target.destination === "custom" &&
  new URL(target.endpoint).href ===
    new URL(environmentTarget(environment).endpoint).href;

/**
 * One OTLP request, to an address judged as it is sent to.
 *
 * What a person registered is held to what a model connection is: public or
 * on the internal network, never loopback, link-local, a metadata service or
 * one of the installation's own. Past that, `custom` alone may be on the
 * internal network, and there alone be plain http or have no credential.
 *
 * The environment's collector is held to what an address the operator set
 * is: never link-local or a metadata service.
 *
 * No redirect is followed, and nothing the receiver wrote is passed on: it
 * may repeat what it was sent, the credential included.
 */
export function createDeliver(deps: {
  request: PinnedRequest;
  network: EndpointNetworkCheck;
  /** The installation's own hosts as keys; null while they cannot be told. */
  own: () => Promise<ReadonlySet<string> | null>;
  environment: EnvironmentCollector | null;
}): Deliver {
  const policyFor = async (
    receiver: Receiver,
    url: URL,
  ): Promise<NetworkPolicy | MonitoringFailure["reason"]> => {
    const plain = url.protocol !== "https:";
    const { credential, target } = receiver;
    if (target.destination !== "custom") {
      if (plain) return "https_required";
      if (credential === null) return "credential_required";
      return { plainHttp: "refuse", registeredPublic: { own: deps.own } };
    }
    const judged = await deps.network(url.href);
    if ("problem" in judged) {
      return judged.problem === "address_not_allowed" ||
        judged.problem === "unreachable"
        ? judged.problem
        : "addresses_pending";
    }
    if (judged.network === "private")
      return { plainHttp: "refuse", registeredPrivate: { own: deps.own } };
    if (plain) return "https_required";
    if (credential === null) return "credential_required";
    return { plainHttp: "refuse", registeredPublic: { own: deps.own } };
  };

  return async (receiver, signal, body, workspaceId) => {
    const { target } = receiver;
    const { environment } = deps;
    const operators =
      signal === "traces" && isEnvironments(receiver, environment);
    const { credential: stored } = receiver;
    const credential =
      operators && (stored === null || stored === "unreadable")
        ? { headers: environment.headers }
        : stored;
    if (credential === "unreadable") return failed("credential_unreadable");
    const url = new URL(
      operators ? environment.url : signalUrlOf(target, signal),
    );
    const policy = operators
      ? { plainHttp: "refuse" as const, privateHosts: [hostPortOf(url)] }
      : await policyFor(receiver, url);
    if (typeof policy === "string")
      return failed(policy, {
        again: policy === "addresses_pending" || policy === "unreachable",
      });
    try {
      const answer = await deps.request(
        url.href,
        {
          method: "POST",
          headers: {
            ...headersOf(target, signal, credential),
            ...(signal === "traces" && keepsTenantsApart(receiver, environment)
              ? environment.tenantHeaders(workspaceId)
              : {}),
            "content-type": "application/x-protobuf",
            "user-agent": "werft",
          },
          body,
          timeoutMs: TIMEOUT_MS,
        },
        policy,
      );
      if (answer.status < 200 || answer.status >= 300)
        return failureOfStatus(answer.status, answer.headers);
      return rejectedRecords(signal, answer.bytes) > 0
        ? failed("records_refused", { status: answer.status, untaken: false })
        : { ok: true };
    } catch (error) {
      if (!(error instanceof OidcUnavailableError))
        return failed("unreachable", { again: true, untaken: false });
      const { kind, detail } = error;
      if (kind === "answered" && detail.status !== undefined)
        return failureOfStatus(detail.status, detail.headers);
      if (kind === "address_not_allowed") return failed("address_not_allowed");
      if (kind === "installation_hosts_pending")
        return failed("addresses_pending", { again: true });
      // A request that ran out of time, or whose connection broke, may have
      // been taken all the same.
      return failed(detail.timedOut ? "timed_out" : "unreachable", {
        again: true,
        untaken: detail.refused === true,
      });
    }
  };
}
