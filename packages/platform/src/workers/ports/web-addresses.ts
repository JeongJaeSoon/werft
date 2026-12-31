/**
 * What the egress proxy tells of the web addresses in an assistant's session.
 * They are logged and shown nowhere, and kept as digests alone. Of any other
 * session nothing is kept.
 */
export interface AssistantWebAddresses {
  /**
   * What a web search found (`met`), and what a connected tool answered with
   * or a search may have given back of its own question (`ask`).
   */
  keepFound(input: {
    sessionId: string;
    met: readonly string[];
    ask: readonly string[];
  }): Promise<void>;
}
