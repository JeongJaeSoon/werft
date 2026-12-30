import type { AssistantWebAddresses } from "@werft-ai/platform";
import { z } from "zod";
import { withChargedIds } from "./billing-ref.ts";
import { problem } from "./http.ts";

/**
 * Where the egress proxy tells of the web addresses in an answer whose grant
 * said to (`notes_addresses`), before it hands the answer on. Neither an
 * address nor the body goes to a log.
 */
export const EGRESS_WEB_ADDRESSES_PATH = "/web-addresses";

/** A report may be this large. */
export const MAX_REPORT_BODY_BYTES = 1024 * 1024;

const address = z.string().max(4_096).refine(URL.canParse);

const reportSchema = z.preprocess(
  withChargedIds,
  z
    .object({
      session_id: z.uuid(),
      attempt_id: z.string().min(1).max(256),
      met: z.array(address),
      ask: z.array(address),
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
        met: report.met,
        ask: report.ask,
      });
      return { outcome: "kept" };
    },
    { purpose: "web_addresses" },
  );
}
