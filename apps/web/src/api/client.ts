import {
  type ApiClient,
  type ApiClientOptions,
  createApiClient as createContractClient,
  fetchUpload,
} from "@werft-ai/client";
import { contractValidators, warnOncePerIssue } from "@werft-ai/core/schemas";
import { readsFormerNames } from "./renamed-fields.ts";
import { retryingFetch } from "./retry.ts";
import { xhrUpload } from "./upload.ts";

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
  const fetch =
    options.fetch ?? ((request: Request) => globalThis.fetch(request));
  const client = createContractClient({
    validators: contractValidators,
    onContractMismatch: warnOncePerIssue(),
    // A caller's own fetch carries the uploads too.
    upload: options.fetch ? fetchUpload(options.fetch) : xhrUpload,
    ...rest,
    fetch: retryingFetch(fetch, readRetryDelaysMs),
  });
  // The last added sees an answer first, so the contract check reads it filled.
  client.use(readsFormerNames);
  return client;
}
