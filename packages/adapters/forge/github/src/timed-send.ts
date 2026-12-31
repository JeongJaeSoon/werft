export const REQUEST_TIMEOUT_MS = 15_000;

type Fetch = typeof fetch | undefined;

/** One request, given `REQUEST_TIMEOUT_MS` from when it is sent. */
export const sendTimed = (send: Fetch) => (url: string, init: RequestInit) =>
  sendOnce(send)(url, { ...init, redirect: "error" });

/** The same, for a request that may name what it does with a redirect. */
export const sendOnce = (send: Fetch) => (url: string, init: RequestInit) =>
  (send ?? fetch)(url, {
    ...init,
    redirect: init.redirect ?? "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
