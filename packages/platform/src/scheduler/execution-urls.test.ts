import { expect, test } from "bun:test";
import { parseEgressProxyUrl } from "./execution-urls.ts";

test("a proxy URL that fails to parse is kept out of the error, its cause and its printout", () => {
  let thrown: unknown;
  try {
    parseEgressProxyUrl("FAKE-SECRET-PROXY not a url", "the proxy's host");
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(Error);
  const error = thrown as Error;
  expect(error.message).toBe("EXECUTION_EGRESS_PROXY_URL is not a URL");
  // Bun prints a cause's own fields, and a URL's TypeError keeps its input.
  for (const shown of [Bun.inspect(error.cause), Bun.inspect(error)])
    expect(shown).not.toContain("FAKE-SECRET");
});
