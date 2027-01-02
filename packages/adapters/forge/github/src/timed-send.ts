export const REQUEST_TIMEOUT_MS = 15_000;

/**
 * The longest answer read from GitHub, decoded. Its own largest are a tree of
 * 7 MB and a GraphQL page of skill files, 4 MiB before JSON's escapes.
 */
export const ANSWER_MAX_BYTES = 32 * 1024 * 1024;

/** The status a longer answer is refused with: never sent again. */
export const ANSWER_TOO_LARGE_STATUS = 413;

type Fetch = typeof fetch | undefined;

const tooLarge = () =>
  Response.json(
    { message: "answer_too_large" },
    { status: ANSWER_TOO_LARGE_STATUS },
  );

/**
 * `answer` with its body read, here because Octokit takes a body that broke
 * off for an empty one.
 */
async function readWhole(answer: Response): Promise<Response> {
  if (answer.body === null) return answer;
  if (Number(answer.headers.get("content-length")) > ANSWER_MAX_BYTES) {
    await answer.body.cancel();
    return tooLarge();
  }
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  // Leaving the loop early cancels the body.
  for await (const chunk of answer.body) {
    size += chunk.byteLength;
    if (size > ANSWER_MAX_BYTES) return tooLarge();
    chunks.push(chunk);
  }
  return new Response(size === 0 ? null : new Blob(chunks), {
    status: answer.status,
    statusText: answer.statusText,
    headers: answer.headers,
  });
}

/** One request, given `REQUEST_TIMEOUT_MS` from when it is sent. */
export const sendTimed = (send: Fetch) => (url: string, init: RequestInit) =>
  sendOnce(send)(url, { ...init, redirect: "error" });

/** The same, for a request that may name what it does with a redirect. */
export const sendOnce =
  (send: Fetch) => async (url: string, init: RequestInit) => {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    return await readWhole(
      await (send ?? fetch)(url, {
        ...init,
        redirect: init.redirect ?? "error",
        signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
      }),
    );
  };
