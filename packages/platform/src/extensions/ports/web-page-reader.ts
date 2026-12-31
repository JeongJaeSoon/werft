/**
 * Why a page is not read. `no_address`: no web address, or one that names a
 * user. `not_met`: open to read, and one the session has not come upon.
 * `not_allowed`: its person has not allowed this very address.
 * `not_open`: no owner opened it, or one shut it. `no_text`: content that is
 * no text. `redirects`: it kept leading on.
 */
export type WebPageRefusal =
  | "no_address"
  | "not_met"
  | "not_allowed"
  | "not_open"
  | "no_text"
  | "redirects";

/** What reading one web page for the assistant came to. */
export type WebPageRead =
  | { outcome: "read"; address: string; text: string; cut: boolean }
  /** The address answered, and not with a page. */
  | { outcome: "answered"; address: string; status: number }
  | { outcome: "refused"; why: WebPageRefusal }
  /** Only a tool's answer held the address: its person is asked first. */
  | { outcome: "asks"; address: string }
  /** The proxy did not read it, or is not one that can. */
  | { outcome: "unavailable" }
  | { outcome: "stopped" };

export interface WebPageReader {
  /** Whether the session is one of the assistant's, which alone reads so. */
  readsFor(sessionId: string): Promise<boolean>;
  read(
    caller: { sessionId: string; attemptId: string },
    address: string,
    /** Of the tool a person is asked about: what they were shown of the call. */
    allow?: { tool: string; inputHash: string },
  ): Promise<WebPageRead>;
}
