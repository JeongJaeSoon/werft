import type { AgentError } from "@werft-ai/contracts/agent-error";
import type { StatusStopped } from "../ports/status-store.ts";

/** What stopped a connection or a request to an address. */
export const NETWORK_CODE =
  /^(address|request|connection|local_certificate|graphql|answer_held)_/;
/** Of those, what no one refused: the connection itself did not come about. */
export const UNREACHED_CODES: readonly string[] = [
  "address_certificate_unverified",
  "address_not_connected",
  "address_not_resolved",
  "address_unreached",
];
const NAMES_ADDRESS = new RegExp(`${NETWORK_CODE.source}|^package_host_`);

const HIDDEN = "an address not named here";

/** The address an error's message names, of what the error is about. */
export function namedAddressOf(
  { code, message }: AgentError,
  [host]: readonly string[],
): StatusStopped["names"] {
  if (host === undefined || host === "" || !NAMES_ADDRESS.test(code)) {
    return undefined;
  }
  const inMessage = message.toLowerCase();
  const name = [`[${host}]`, host]
    .map((each) => each.toLowerCase())
    .find((each) => inMessage.includes(each));
  if (name === undefined) return undefined;
  const at = inMessage.indexOf(name);
  const port = /^:\d+/.exec(message.slice(at + name.length))?.[0];
  return {
    // The message leaves out the port a site is usually at.
    addresses: (port === undefined ? [":443", ":80"] : [port]).map(
      (each) => `${host.toLowerCase()}${each}`,
    ),
    text: message.slice(at, at + name.length + (port?.length ?? 0)),
  };
}

/**
 * What was stopped, its address named only where it is one of `told`, and then
 * with that one's sources.
 */
export function asTold(
  stopped: StatusStopped,
  told: ReadonlyMap<string, unknown>,
): { stopped: StatusStopped; sources: unknown[] } {
  const { names, request, error } = stopped;
  if (names === undefined && request === undefined) {
    return { stopped, sources: [] };
  }
  const address = names?.addresses.find((each) => told.has(each));
  if (address !== undefined) {
    return { stopped, sources: [told.get(address)] };
  }
  const { outside_text: _, ...rest } = error;
  return {
    stopped: {
      ...stopped,
      error: {
        ...rest,
        message:
          names === undefined
            ? error.message
            : error.message.replaceAll(names.text, () => HIDDEN),
      },
      ...(request && { request: { ...request, address: null } }),
    },
    sources: [],
  };
}
