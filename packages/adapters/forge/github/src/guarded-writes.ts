import { unansweredStatus } from "@werft-ai/platform";

type Send = (url: string, init: RequestInit) => Promise<Response>;
type Parameters = Record<string, unknown> & {
  request?: { fetch?: Send } & Record<string, unknown>;
};

/**
 * `request` for the writes of one grant. A write waits its turn in the
 * client's queue before `fetch` is called, so `beforeWrite` is asked there,
 * with the request next, and again for a retry. What it throws is thrown as
 * it is, and nothing was sent. Refused at the retry of one GitHub did not
 * answer, the write fails as unanswered instead: it may have been done.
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
      unanswered = new Error("GitHub did not answer");
      const answer = await (parameters.request?.fetch ?? send)(url, init);
      unanswered = unansweredStatus(answer.status)
        ? Object.assign(unanswered, { status: answer.status })
        : undefined;
      return answer;
    };
    try {
      return await asked(route, {
        ...parameters,
        request: { ...parameters.request, fetch: guarded },
      });
    } catch (error) {
      throw refused === undefined ? error : refused.by;
    }
  }) as Request;
}
