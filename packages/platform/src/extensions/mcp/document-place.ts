import type { McpFolder } from "@werft-ai/contracts";

/** What the person said of where a spreadsheet, document or slides go. */
export const DOCUMENT_ASKS = ["google", "file", "not_said"] as const;
export type DocumentAsk = (typeof DOCUMENT_ASKS)[number];

/** Whose account the work would be done with, and who signs it in. */
export type DocumentAccountOwner = "person" | "agent" | "workspace";

export type DocumentAccount =
  /** `makes`: the tool that makes a file is on for it. */
  | { state: "ready"; owner: DocumentAccountOwner; makes: boolean }
  | { state: "sign_in_again"; owner: DocumentAccountOwner }
  | { state: "none" }
  /** Connected tools are off where the session answers. */
  | { state: "off_here" };

export type DocumentFileReason =
  | "asked"
  | "nothing_said"
  | "no_account"
  | "off_here"
  | "tool_off"
  | "folder_closed"
  | "no_folder"
  | { signInAgain: DocumentAccountOwner };

export type DocumentPlace =
  | { in: "file"; why: DocumentFileReason }
  | { in: "folder"; folder: McpFolder }
  | { in: "own_drive" }
  | { in: "ask_folder" };

/**
 * Where a new spreadsheet, document or slides go. What the person says wins
 * wherever they say it. Unsaid, it goes to Google only where everyone of the
 * company may read the answer and a folder is set for it: a private channel's
 * or a direct message's work never lands in a folder others can open by
 * itself. An account that has to be signed in to again is never exchanged for
 * another one.
 */
export function documentPlaceOf(facts: {
  asked: DocumentAsk;
  /** Every place the answer goes to is a public channel of the company alone. */
  everyoneReads: boolean;
  /** Nobody is there to be asked: a routine's run. */
  unattended: boolean;
  account: DocumentAccount;
  /** The account's default folder; null for none, as a person's always is. */
  folder: McpFolder | null;
}): DocumentPlace {
  const { asked, account, folder } = facts;
  const file = (why: DocumentFileReason): DocumentPlace => ({
    in: "file",
    why,
  });
  if (asked === "file") return file("asked");
  if (asked === "not_said" && (!facts.everyoneReads || folder === null)) {
    return file("nothing_said");
  }
  if (account.state === "off_here") return file("off_here");
  if (account.state === "none") return file("no_account");
  if (account.state === "sign_in_again") {
    return file({ signInAgain: account.owner });
  }
  if (!account.makes) return file("tool_off");
  if (account.owner === "person") return { in: "own_drive" };
  if (folder === null) {
    return facts.unattended ? file("no_folder") : { in: "ask_folder" };
  }
  return folder.writable === false
    ? file("folder_closed")
    : { in: "folder", folder };
}
