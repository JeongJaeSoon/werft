import type { McpFolder } from "@werft-ai/contracts";

/**
 * What the person said of where a spreadsheet, document or slides go.
 * `folder`: one of their choice, by its name or its link.
 */
export const DOCUMENT_ASKS = ["folder", "google", "file", "not_said"] as const;
export type DocumentAsk = (typeof DOCUMENT_ASKS)[number];

/** Whose account the work would be done with, and who signs it in. */
export type DocumentAccountOwner = "person" | "agent" | "workspace";

export type DocumentAccount =
  /** `makes`: the tool that makes a file is on for it. */
  | { state: "ready"; owner: DocumentAccountOwner; makes: boolean }
  | { state: "sign_in_again"; owner: DocumentAccountOwner }
  | { state: "none" }
  /** None is there yet; `owner` is whose would be used. */
  | { state: "not_connected"; owner: DocumentAccountOwner }
  /**
   * In a channel's thread, the asker's own alone: they are asked for it after
   * the turn, whether or not they have one.
   */
  | { state: "asked_apart" }
  /** Nobody can connect one until an owner finishes setting Drive up. */
  | { state: "not_prepared" }
  /** Connected tools are off where the session answers. */
  | { state: "off_here" };

export type DocumentFileReason =
  | "asked"
  | "nothing_said"
  | "no_uploads"
  | "no_account"
  | "off_here"
  | "tool_off"
  | "folder_closed"
  | "no_folder"
  | "not_prepared"
  | { signInAgain: DocumentAccountOwner }
  | { connect: DocumentAccountOwner };

/** An account's default folder as Google describes it now. */
export type DefaultFolderNow = {
  folder: McpFolder;
  /** Whether someone of another company can open it; null when not known. */
  outside: boolean | null;
};

export type DocumentPlace =
  | { in: "file"; why: DocumentFileReason }
  | ({ in: "folder" } & DefaultFolderNow)
  | { in: "named_folder"; unattended: boolean }
  | { in: "own_drive" }
  | { in: "asked_apart" }
  | { in: "ask_folder" }
  /** What the agent gave as the person's words is in nothing a person wrote. */
  | { in: "not_their_words" };

/**
 * Where a new spreadsheet, document or slides go. What the person says wins
 * wherever they say it, and a folder they name wins over the default one.
 * Unsaid, it goes to Google only where everyone of the company may read the
 * answer and a folder is set for it: a private channel's or a direct message's
 * work never lands in a folder others can open by itself. An account that has
 * to be signed in to again is never exchanged for another one.
 */
export function documentPlaceOf(facts: {
  asked: DocumentAsk;
  /** Every place the answer goes to is a public channel of the company alone. */
  everyoneReads: boolean;
  /** Nobody is there to be asked: a routine's run. */
  unattended: boolean;
  /** Whether a file of the session may go to a server: the assistant's never. */
  uploads: boolean;
  account: DocumentAccount;
  /** The account's default folder; null for none, as a person's always is. */
  folder: DefaultFolderNow | null;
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
  if (!facts.uploads) return file("no_uploads");
  if (account.state === "off_here") return file("off_here");
  if (account.state === "none") return file("no_account");
  if (account.state === "asked_apart") return { in: "asked_apart" };
  if (account.state === "not_prepared") return file("not_prepared");
  if (account.state === "not_connected")
    return file({ connect: account.owner });
  if (account.state === "sign_in_again") {
    return file({ signInAgain: account.owner });
  }
  if (!account.makes) return file("tool_off");
  if (asked === "folder") {
    return { in: "named_folder", unattended: facts.unattended };
  }
  if (account.owner === "person") return { in: "own_drive" };
  if (folder === null) {
    return facts.unattended ? file("no_folder") : { in: "ask_folder" };
  }
  return folder.folder.writable === false
    ? file("folder_closed")
    : { in: "folder", ...folder };
}
