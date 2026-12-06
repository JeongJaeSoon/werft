/**
 * What a provider answered an error with, for the report that follows it to
 * the API: its status and its retry-after as sent. Headers, because the
 * reports' bodies are strict and an API from before ignores a header it does
 * not know. The API decides what counts; the proxy only passes them on.
 */
export function providerStatusHeaders(
  provider: Response | undefined,
): Record<string, string> {
  if (provider === undefined) return {};
  const retryAfter = provider.headers.get("retry-after");
  return {
    "x-werft-provider-status": String(provider.status),
    ...(retryAfter === null
      ? {}
      : { "x-werft-provider-retry-after": retryAfter }),
  };
}
