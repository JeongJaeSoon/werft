// A network of monitoring tools for tests: names, the addresses they resolve
// to, and one receiver behind all of them. What decides where a request may
// go is the code under test, down to the address it is pinned to.
import { isIP } from "node:net";
import type { upstreamExchange } from "@werft-ai/system";
import { connectionNetworkCheck } from "../api/installation/connection-network.ts";
import { createProviderRequest } from "../api/oidc/provider-http.ts";
import {
  createDeliver,
  type EnvironmentCollector,
} from "../monitoring/delivery.ts";

export type ReceivedRequest = {
  /** As it was asked for, by name. */
  url: string;
  /** Where the connection went. */
  address: string;
  /** By lower-case name. */
  headers: Record<string, string>;
  body: Uint8Array;
};

type Answer = (request: ReceivedRequest) => Response | Promise<Response>;

export const PUBLIC_ADDRESS = "93.184.216.34";
export const PRIVATE_ADDRESS = "10.20.0.7";

const bare = (hostname: string) => hostname.replace(/^\[|\]$/g, "");

export function fakeReceivers(names: Record<string, string[]> = {}) {
  const net = {
    /** What each name resolves to now; an address is itself. */
    names: new Map(Object.entries(names)),
    /** The installation's own hosts; null while they cannot be told. */
    own: [] as string[] | null,
    received: [] as ReceivedRequest[],
    answer: (() => new Response(null, { status: 200 })) as Answer,
    /** How long a request may take. */
    timeoutMs: 10_000,
  };

  const lookup = async (host: string) =>
    (net.names.get(host) ?? (isIP(host) ? [host] : [])).map((address) => ({
      address,
      family: isIP(address),
    }));

  const take = async (request: ReceivedRequest, signal: AbortSignal) => {
    net.received.push(request);
    return Promise.race([
      net.answer(request),
      new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
    ]);
  };

  const pinnedFetch = (async (input: URL, init: RequestInit) => {
    const headers = Object.fromEntries(new Headers(init.headers));
    const { host = input.host, ...rest } = headers;
    return take(
      {
        url: `${input.protocol}//${host}${input.pathname}${input.search}`,
        address: bare(input.hostname),
        headers: rest,
        body: init.body as Uint8Array,
      },
      init.signal as AbortSignal,
    );
  }) as unknown as typeof fetch;

  const exchange: typeof upstreamExchange = async (target, call) => {
    await target.beforeRequest?.();
    const { host = "", ...headers } = Object.fromEntries(
      new Headers(call.headers),
    );
    return take(
      {
        url: `${target.tls === null ? "http" : "https"}://${host}${call.target}`,
        address: target.address,
        headers,
        body: call.body as Uint8Array,
      },
      call.signal,
    );
  };

  const network = connectionNetworkCheck(async () => net.own, lookup);

  return Object.assign(net, {
    network,
    deliverFrom: (environment: EnvironmentCollector | null = null) =>
      createDeliver({
        request: createProviderRequest({
          lookup,
          fetch: pinnedFetch,
          exchange,
          deadline: () => AbortSignal.timeout(net.timeoutMs),
        }),
        network,
        own: async () => (net.own === null ? null : new Set(net.own)),
        environment,
      }),
  });
}

/** An OTLP answer that says `rejected` records were not taken, and why. */
export function partialSuccess(rejected: number, why: string): Response {
  const message = new TextEncoder().encode(why);
  const partial = [0x08, rejected, 0x12, message.length, ...message];
  return new Response(new Uint8Array([0x0a, partial.length, ...partial]), {
    status: 200,
    headers: { "content-type": "application/x-protobuf" },
  });
}
