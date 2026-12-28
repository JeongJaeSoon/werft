import { errorFromResponse, networkError } from "./errors.ts";
import type { operations } from "./schema.gen.ts";

type Upload = operations["uploadFile"];

/** Carries the file's name, percent-encoded. */
const NAME_HEADER: keyof Upload["parameters"]["header"] = "x-file-name";

/** A file the server keeps for a message to take by its `id`. */
export type UploadedFile =
  Upload["responses"][201]["content"]["application/json"];

export interface UploadOptions {
  /** The part of the file sent so far, 0 to 1. */
  readonly onProgress?: ((part: number) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Carries one upload to its answer; rejects when there is none. `request` has
 * no body: `file` is it.
 */
export type UploadTransport = (
  request: Request,
  file: Blob,
  options: UploadOptions,
) => Promise<Response>;

/** What a client is made with that its uploads need. */
export interface Uploads {
  readonly request: () => Request;
  readonly send: UploadTransport;
}

/** By `fetch`, which says nothing of its progress. */
export const fetchUpload =
  (fetch: (input: Request) => Promise<Response>): UploadTransport =>
  (request, file, { signal }) =>
    fetch(
      new Request(request, {
        body: file,
        ...(signal === undefined ? {} : { signal }),
      }),
    );

export async function sendUpload(
  uploads: Uploads,
  file: Blob,
  name: string,
  options: UploadOptions,
): Promise<UploadedFile> {
  const request = uploads.request();
  request.headers.set(NAME_HEADER, encodeURIComponent(name));
  request.headers.set("content-type", "application/octet-stream");
  let response: Response;
  let body: unknown;
  try {
    response = await uploads.send(request, file, options);
    body = await response.json().catch(() => null);
  } catch (cause) {
    throw networkError(cause);
  }
  if (!response.ok || body === null) throw errorFromResponse(response, body);
  return body as UploadedFile;
}
