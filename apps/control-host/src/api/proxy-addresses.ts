import { isIP } from "node:net";
import { MAX_REPORTED_ADDRESSES } from "@werft-ai/db";
import { z } from "zod";
import { addressKey } from "./oidc/registered-network.ts";

/** Where an egress proxy says its own addresses, on its credential listener. */
export const PROXY_ADDRESSES_PATH = "/own-addresses";

/**
 * How long one proxy is given to say: it reads its interfaces and answers,
 * on the network the API already asks it for session titles over. Every
 * list of the installation's hosts waits on this for each proxy process, so
 * a proxy that is slow to say holds a private registration or grant for
 * this long, and then there is no list.
 */
const TIMEOUT_MS = 2_000;
const MAX_ANSWER_BYTES = 64 * 1024;

const answerSchema = z.object({
  addresses: z
    .array(z.string().refine((address) => isIP(address) !== 0))
    .max(MAX_REPORTED_ADDRESSES),
});

/** The body as text, or null once it passes `limit` bytes. */
async function textWithin(
  response: Response,
  limit: number,
): Promise<string | null> {
  if (response.body === null) return "";
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > limit) return null;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

/** One of what `createInstallationHosts` asks directly. */
type DirectAddresses = (ctx: {
  answersOf: (host: string) => readonly string[];
}) => Promise<readonly string[] | null>;

/**
 * The proxies as one of what `createInstallationHosts` asks directly: each
 * egress proxy process, at every address their name answered this call
 * with. A report is as old as the proxy's watch of its interfaces, and an
 * address it took since is in none; asked itself, it says it. An address
 * given in place of the name is asked itself, without the brackets a URL
 * spells an IPv6 one in. Null from `ask`, one of them did not say, and
 * there is no list.
 *
 * `beside` are the others asked directly, asked here at the same time and
 * given back with what the proxies said: whether a proxy went unasked is
 * told only once all of them have answered, and `createInstallationHosts`
 * weighs an address a name answered with meanwhile only when it is new to
 * the list, which a reported proxy's is not.
 */
export function proxyAddressesDirect(
  proxies: {
    /** The name every egress proxy process answers under. */
    host: string;
    ask: (addresses: readonly string[]) => Promise<readonly string[] | null>;
  },
  beside: readonly DirectAddresses[] = [],
): DirectAddresses {
  const named = proxies.host.replace(/^\[|\]$/g, "");
  const literal = isIP(named) === 0 ? null : addressKey(named);
  return async (ctx) => {
    const at = new Set([
      ...(literal === null ? [] : [literal]),
      ...ctx.answersOf(proxies.host),
    ]);
    const [said, ...others] = await Promise.all([
      proxies.ask([...at]),
      ...beside.map((ask) => ask(ctx)),
    ]);
    // While any of these was awaited the name may have answered a call
    // beside this one with a proxy this one did not ask. Its address may
    // be in a report already, and then nothing else says it was not asked.
    if (ctx.answersOf(proxies.host).some((address) => !at.has(address))) {
      return null;
    }
    if (said === null) return null;
    const all = [...said];
    for (const other of others) {
      if (other === null) return null;
      all.push(...other);
    }
    return all;
  };
}

/**
 * Asks the egress proxy process at each of `addresses` what its own
 * interface addresses are at that moment, under the authorizer's bearer,
 * which the proxies and the API alone hold. Every address any of them says,
 * or null when one of them did not say: no answer, an answer in time that
 * is not one (a proxy from before the question answers 404), or one that
 * does not name the address it was asked at, which is then something else
 * answering in a proxy's place. Nothing is kept between calls: what was
 * said a call ago says nothing of an address taken since.
 *
 * What is answered is only ever held off a private upstream. No address is
 * allowed, dialled or listed because a proxy said it.
 */
export function createProxyAddressReader(deps: {
  port: number;
  token: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** Told once each time the proxies stop saying, with why. */
  unsaid?: (reason: string) => void;
}): (addresses: readonly string[]) => Promise<readonly string[] | null> {
  const fetcher = deps.fetch ?? fetch;
  let told = false;

  /** What the proxy at `address` said, or why it did not, as text. */
  async function one(address: string): Promise<readonly string[] | string> {
    const host = isIP(address) === 6 ? `[${address}]` : address;
    try {
      const response = await fetcher(
        `http://${host}:${deps.port}${PROXY_ADDRESSES_PATH}`,
        {
          headers: { authorization: `Bearer ${deps.token}` },
          redirect: "error",
          signal: AbortSignal.timeout(deps.timeoutMs ?? TIMEOUT_MS),
        },
      );
      if (response.status !== 200) {
        await response.body?.cancel();
        return `status ${response.status}`;
      }
      const text = await textWithin(response, MAX_ANSWER_BYTES);
      if (text === null) return "an answer too large";
      const parsed = answerSchema.safeParse(JSON.parse(text));
      if (!parsed.success) return "not an answer";
      const asked = addressKey(address);
      if (!parsed.data.addresses.some((own) => addressKey(own) === asked)) {
        return "an answer that does not name the address asked";
      }
      return parsed.data.addresses;
    } catch (error) {
      // The name alone: a message may spell out the request, bearer and all.
      return error instanceof Error ? error.name : "error";
    }
  }

  return async (addresses) => {
    const answers = await Promise.all(addresses.map(one));
    const why = answers.find((answer) => typeof answer === "string");
    if (typeof why === "string") {
      if (!told) deps.unsaid?.(why);
      told = true;
      return null;
    }
    told = false;
    return (answers as (readonly string[])[]).flat();
  };
}
