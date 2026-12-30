import { refusalKindOf } from "./authorizer-refusals.ts";
import { readAtMost, s3Error } from "./credential-bodies.ts";
import { MAX_ERROR_BODY_BYTES } from "./credential-constants.ts";
import type { Reply } from "./credential-replies.ts";
import { unusableSaid } from "./credential-told.ts";
import type { ProxyLogger } from "./logger.ts";
import type { EgressPurpose } from "./purposes.ts";

/**
 * An error body is small and read whole, so it can be checked before the
 * worker sees it: an upstream that echoes the credential it was sent
 * (in a 401 explaining which key failed, say) would otherwise hand it to
 * the very process it was kept from.
 */
export async function withheldIfLeaking(
  { logger, reply }: { logger: ProxyLogger; reply: Reply },
  response: Response,
  headers: Headers,
  secrets: readonly string[],
  purpose: EgressPurpose,
  fields: Readonly<Record<string, unknown>>,
): Promise<Response> {
  const encoding = response.headers.get("content-encoding");
  const encoded = encoding !== null && encoding.toLowerCase() !== "identity";
  // Null for a body over the cap and for one that failed mid-read alike.
  const body = await readAtMost(response, MAX_ERROR_BODY_BYTES);
  const text = body === null ? null : new TextDecoder().decode(body);
  const unsafe =
    encoded || text === null || secrets.some((secret) => text.includes(secret));
  // The worker's engine reports any 401/403 as a failed login; the kind
  // is what tells a bad key from, say, a local server refusing the Host
  // header.
  if (
    purpose === "provider" &&
    (response.status === 401 || response.status === 403)
  ) {
    logger.warn("Provider upstream refused the credential route", {
      ...fields,
      status: response.status,
      upstream_error_kind: refusalKindOf(
        encoded ? null : text,
        response.status,
      ),
    });
  }
  if (unsafe) {
    if (purpose === "object_store") {
      const withheld = s3Error(
        response.status,
        "the upstream error was withheld by the egress proxy",
      );
      return new Response(withheld.body, {
        status: response.status,
        headers: withheld.headers,
      });
    }
    if (purpose === "mcp") {
      const words = "the upstream error was withheld by the egress proxy";
      return reply(response.status, unusableSaid(purpose, words), purpose);
    }
    headers.delete("content-encoding");
    headers.set("content-type", "application/json");
    return new Response(
      JSON.stringify({
        type: "error",
        error: {
          type: "api_error",
          message: "The upstream error was withheld by the egress proxy",
        },
      }),
      { status: response.status, headers },
    );
  }
  return new Response(body, { status: response.status, headers });
}
