import type { AssistantWebAddresses } from "@werft-ai/platform";
import { z } from "zod";
import { withChargedIds } from "./billing-ref.ts";
import { problem } from "./http.ts";

/**
 * Where the egress proxy tells of the web addresses in an answer whose grant
 * said to (`notes_addresses`), before it hands the answer on. Digests alone:
 * neither they nor the body goes to a log.
 */
export const EGRESS_WEB_ADDRESSES_PATH = "/web-addresses";

/** A question with what goes into a tool, or a report, may be this large. */
export const MAX_DIGESTS_BODY_BYTES = 1024 * 1024;

const digest = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const address = { exact: digest, loose: digest, host: digest };

/** What goes into a tool, as `givenDigests` of `@werft-ai/system` makes it. */
export const givenSchema = z
  .object({
    addresses: z.array(z.object(address).strict()),
    values: z.array(digest),
  })
  .strict();

const reportSchema = z.preprocess(
  withChargedIds,
  z
    .object({
      session_id: z.uuid(),
      attempt_id: z.string().min(1).max(256),
      source: z.enum(["search", "tool"]),
      given: givenSchema.optional(),
      found: z.array(
        z.object({ ...address, values: z.array(digest) }).strict(),
      ),
    })
    .strict(),
);

export function answerWebAddresses(
  keeps: Pick<AssistantWebAddresses, "keepFound">,
  text: string,
  answerWithin: (
    work: () => Promise<unknown>,
    fields: Record<string, string | undefined>,
  ) => Promise<Response>,
): Promise<Response> | Response {
  let report: z.infer<typeof reportSchema>;
  try {
    report = reportSchema.parse(JSON.parse(text));
  } catch {
    return problem(400, "BAD_REQUEST", "Not a report of web addresses");
  }
  return answerWithin(
    async () => {
      await keeps.keepFound({
        sessionId: report.session_id,
        source: report.source,
        given: report.given,
        found: report.found,
      });
      return { outcome: "kept" };
    },
    { purpose: "web_addresses" },
  );
}
