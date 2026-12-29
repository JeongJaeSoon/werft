/** The call a need is told in: the session and attempt its grant names. */
export type AccountNeedCall = { sessionId: string; attemptId: string };

/**
 * What a turn asked in a channel's thread says it needs of its requester's
 * own accounts. Only recorded here: the person is asked once the turn ends,
 * from what holds then, and the turn is never told how that went.
 */
export type AccountNeedStore = {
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
   * The MCP servers a session with the assistant is without until its person
   * connects an account of their own there, by name. None in any other.
   */
  toConnect(call: AccountNeedCall): Promise<string[]>;
  /**
   * False when `server` is none of `servers`; again in a turn adds nothing.
   * With no other part answered (`answeredRest`), the thread is told whom the
   * work waits for in place of the turn's words.
   */
  note(
    call: AccountNeedCall & { server: string; answeredRest: boolean },
  ): Promise<boolean>;
};
