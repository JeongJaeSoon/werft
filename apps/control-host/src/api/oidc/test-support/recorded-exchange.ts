import type { upstreamExchange } from "@werft-ai/system";

/**
 * In place of the socket a registered private endpoint is sent to over:
 * what stands for the connection is this call, so what is asked once it
 * stands is asked first, and where the request would then have gone is
 * recorded as a URL at the address dialled.
 */
export function recordedExchange(
  sent: string[],
  answer: () => Response = () => new Response("{}", { status: 200 }),
): typeof upstreamExchange {
  return async (target, call) => {
    await target.beforeRequest?.();
    const host = target.address.includes(":")
      ? `[${target.address}]`
      : target.address;
    sent.push(
      `${target.tls === null ? "http" : "https"}://${host}:${target.port}${call.target}`,
    );
    return answer();
  };
}
