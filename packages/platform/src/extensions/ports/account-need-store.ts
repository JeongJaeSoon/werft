import type { DocumentAccount } from "../mcp/document-place.ts";

/** The call a need is told in: the session and attempt its grant names. */
export type AccountNeedCall = { sessionId: string; attemptId: string };

/**
 * What a turn asked in a channel's thread says it needs of its requester's
 * own accounts. Only recorded here: the person is asked once the turn ends,
 * from what holds then, and the turn is never told how that went.
 */
export type AccountNeedStore = {
  /** Whether the session answers in Slack now: a channel's thread or a DM. */
  inSlack(sessionId: string): Promise<boolean>;
  /** Whether the session answers in a channel's thread now. */
  inChannelThread(sessionId: string): Promise<boolean>;
  /**
   * The MCP servers the agent has on that this channel has no account for
   * and that take one of a person's own, by name. None while the turn was
   * asked by no person of the company, or another organization shares the
   * channel.
   */
  servers(call: AccountNeedCall): Promise<string[]>;
  /**
   * False when `server` is none of `servers`; again in a turn adds nothing.
   * With no other part answered (`answeredRest`), the thread is told whom the
   * work waits for in place of the turn's words. `insideOnly`: all who read
   * the thread are known to be of the company. `slack_unlinked`: nothing is
   * recorded, since a session that answers in a Slack channel too asks no
   * person whose Slack account is not linked.
   */
  note(
    call: AccountNeedCall & { server: string; answeredRest: boolean },
  ): Promise<{ insideOnly: boolean } | "slack_unlinked" | false>;
  /**
   * The MCP servers the agent has on that nobody connected, or whose own
   * account the person has to sign in to again, by name: in a channel's thread
   * those alone that take no account of a person's own (`servers`). None for a
   * turn no person of the company asked in Slack.
   */
  unconnected(
    call: AccountNeedCall,
  ): Promise<{ name: string; connects: Connects }[]>;
  /**
   * The turn stops for want of one of `unconnected`: the person who asked is
   * told. `goesOn`: the work does by itself once it is connected; else they
   * have to ask again then. False when `server` is none of them; again in a
   * turn adds nothing.
   */
  waitFor(
    call: AccountNeedCall & { server: string },
  ): Promise<{ goesOn: boolean; connects: Connects } | false>;
};

/** Why a session has no Google Drive to work with, though its agent has it on. */
export type AbsentDriveReader = {
  /** Whether Google Drive is on for the session's agent, account or none. */
  driveOn(sessionId: string): Promise<boolean>;
  /**
   * What its account lacks in the turn the attempt runs; null where one is
   * there, or Drive is not on. Where someone from outside may read the answer
   * it is `none`, whatever it lacks.
   */
  absentDrive(call: AccountNeedCall): Promise<AbsentDrive | null>;
};

export type AbsentDrive = {
  /** The server's name. */
  server: string;
  ofAssistant: boolean;
  account: DocumentAccount;
};

/** Whose account is missing, by who connects it: the asker theirs, or a manager the agent's. */
export type Connects = "asker" | "manager";
