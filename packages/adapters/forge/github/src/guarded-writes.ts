import { unansweredStatus } from "@werft-ai/platform";
import { ANSWER_TOO_LARGE_STATUS } from "./timed-send.ts";

type Send = (url: string, init: RequestInit) => Promise<Response>;
type Parameters = Record<string, unknown> & {
  request?: { fetch?: Send } & Record<string, unknown>;
};

/** Whether a failed write may have been done, from the error it threw. */
export const mayBeDone = (error: unknown): boolean =>
  (error as { unanswered?: unknown } | undefined)?.unanswered === true;

/**
 * `request` for the writes of one grant. A write waits its turn in the
 * client's queue before `fetch` is called, so `beforeWrite` is asked there,
 * with the request next, and again for a retry. What it throws is thrown as
 * it is, and nothing was sent. Once GitHub left one of a write's requests
 * without an answer, the write may have been done, whatever a later one got:
 * refused then, it fails as unanswered instead, and any other failure carries
 * `unanswered` beside its own status.
 */
export function guardedWrites<Request>(
  request: Request,
  beforeWrite: () => Promise<void>,
  send: Send,
): Request {
  const asked = request as (
    route: string,
    parameters: Parameters,
  ) => Promise<unknown>;
  return (async (route: string, parameters: Parameters) => {
    let refused: { by: unknown } | undefined;
    let unanswered: Error | undefined;
    const guarded: Send = async (url, init) => {
      try {
        await beforeWrite();
      } catch (by) {
        refused = { by: unanswered ?? by };
        // An answer the client's plugins do not send again.
        return new Response(null, { status: 403 });
      }
      const before = unanswered;
      unanswered = new Error("GitHub did not answer");
      const answer = await (parameters.request?.fetch ?? send)(url, init);
      unanswered =
        unansweredStatus(answer.status) ||
        answer.status === ANSWER_TOO_LARGE_STATUS
          ? Object.assign(unanswered, { status: answer.status })
          : before;
      return answer;
    };
    try {
      return await asked(route, {
        ...parameters,
        request: { ...parameters.request, fetch: guarded },
      });
    } catch (error) {
      if (refused !== undefined) throw refused.by;
      throw unanswered === undefined
        ? error
        : Object.assign(error as Error, { unanswered: true });
    }
  }) as Request;
}
