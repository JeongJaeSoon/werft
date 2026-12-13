import { readAtMost } from "./credential-bodies.ts";
import { etagOf, MAX_PACKUMENT_BYTES } from "./package-age.ts";

/** The route PyPI's files are read through, under this proxy. */
export const PYPI_FILES_PATH = "/packages/pypi-files/";

// Only a link's whole value (an HTML href, a JSON "url"): the same text
// inside another host's address (a query, a path) is that host's, and stays.
const FILES_ADDRESS =
  /(\bhref\s*=\s*["']|"url"\s*:\s*")https:\/\/files\.pythonhosted\.org\//gi;

/**
 * PyPI's answer with its file addresses on this proxy's own host. The
 * address is a path, so pip resolves it against the index URL and sends the
 * index's userinfo there and nowhere else.
 */
export function filesThroughRoute(text: string): string {
  return text.replace(FILES_ADDRESS, `$1${PYPI_FILES_PATH}`);
}

/**
 * A PyPI answer read whole and rewritten, its validator the rewritten
 * body's own; null for one too large or not a whole answer.
 */
export async function pypiAnswerForWorker(
  response: Response,
  headers: Headers,
  request: Request,
): Promise<Response | null> {
  // A part of an answer may split an address; it cannot be rewritten.
  if (response.status !== 200) {
    await response.body?.cancel();
    return null;
  }
  headers.delete("last-modified");
  if (request.method === "HEAD") {
    await response.body?.cancel();
    headers.delete("etag");
    return new Response(null, { status: 200, headers });
  }
  const body = await readAtMost(response, MAX_PACKUMENT_BYTES);
  if (body === null) return null;
  const out = new TextEncoder().encode(
    filesThroughRoute(new TextDecoder().decode(body)),
  );
  const etag = etagOf(out);
  headers.set("etag", etag);
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(out, { status: 200, headers });
}
