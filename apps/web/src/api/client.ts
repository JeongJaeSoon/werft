import {
  type ApiClient,
  type ApiClientOptions,
  createApiClient as createContractClient,
  fetchUpload,
} from "@werft-ai/client";
import { contractValidators, warnOncePerIssue } from "@werft-ai/core/schemas";
import { retryingFetch } from "./retry.ts";
import { xhrUpload } from "./upload.ts";

/** As the contract's; what a message calls "today" is this zone's day. */
export const TIME_ZONE_HEADER = "x-time-zone";

export interface WebClientOptions extends ApiClientOptions {
  /** Waits between attempts of a GET or HEAD a gateway failed; tests shorten them. */
  readonly readRetryDelaysMs?: readonly number[];
}

/**
 * A client that holds every answer to the published contract. The mode stays
 * the caller's: off unless `validate` says otherwise.
 */
export function createApiClient(options: WebClientOptions = {}): ApiClient {
  const { readRetryDelaysMs, ...rest } = options;
  // Read at call time: a fetch replaced after the client is made still answers.
  const send =
    options.fetch ?? ((request: Request) => globalThis.fetch(request));
  const fetch = (request: Request) => {
    // Read each time: a tab stays open while its person travels.
    if (request.method === "POST") {
      const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
      if (timeZone) request.headers.set(TIME_ZONE_HEADER, timeZone);
    }
    return send(request);
  };
  return createContractClient({
    validators: contractValidators,
    onContractMismatch: warnOncePerIssue(),
    // A caller's own fetch carries the uploads too.
    upload: options.fetch ? fetchUpload(options.fetch) : xhrUpload,
    ...rest,
    fetch: retryingFetch(fetch, readRetryDelaysMs),
  });
}
