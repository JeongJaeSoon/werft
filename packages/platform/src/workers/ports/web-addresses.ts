import type {
  GivenDigests,
  WebAddressDigests,
} from "@werft-ai/system/web-addresses";

/**
 * What the egress proxy tells of the web addresses in an assistant's session:
 * digests alone, which are logged and shown nowhere. Of any other session
 * nothing is kept.
 */
export interface AssistantWebAddresses {
  /** What the assistant puts into a tool, kept before the tool runs. */
  keepGiven(input: { sessionId: string; given: GivenDigests }): Promise<void>;
  /**
   * What a web search or a connected tool that only reads answered with;
   * `given`: what the search was asked, kept first.
   */
  keepFound(input: {
    sessionId: string;
    source: "search" | "tool";
    given?: GivenDigests | undefined;
    found: readonly WebAddressDigests[];
  }): Promise<void>;
}
