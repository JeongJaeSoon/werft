import type { SlackUserKind } from "@werft-ai/contracts";

/** A Slack account a person linked, and what is known of it. */
export type LinkedSurfaceAccount = {
  workspaceId: string;
  teamId: string;
  slackUserId: string;
  /** What Slack last said the account is to its team; null when never told. */
  kind: SlackUserKind | null;
  /**
   * The verified installs of the team with a live agent, newest first: whom
   * Slack can be asked through. Empty when the workspace has none left.
   */
  installs: readonly { installationId: string; agentId: string }[];
  /**
   * Nothing is known, or it was told before the account was last linked or
   * the oldest of `installs` verified: Slack is to be asked. Never with no
   * install to ask through.
   */
  ask: boolean;
};

export interface LinkedSurfaceAccountStore {
  /**
   * The person's links that were not taken off, one for each Slack team, and
   * a guest's or another organization's that was: it answers until a later
   * link in its team is told to be a member's.
   */
  accountsOf(
    workspaceId: string,
    userId: string,
  ): Promise<LinkedSurfaceAccount[]>;
  /**
   * The links of every workspace to ask Slack about ahead of anyone's visit:
   * those with `ask`, then those last told a day ago or more, oldest first.
   */
  due(limit: number): Promise<LinkedSurfaceAccount[]>;
}

/**
 * What a person is to the Slack teams they linked. A guest of any is a guest;
 * no link, or no install left to ask through and nothing known, is a member.
 * `external`: one belongs to another organization. `unconfirmed`: Slack
 * cannot tell now. `unreadable`: it refuses the token of every install, which
 * only an admin can put right.
 */
export type LinkedSurfaceKind =
  | "member"
  | "guest"
  | "external"
  | "unconfirmed"
  | "unreadable";

/** `external`: told to be another organization's by any of those teams. */
export type LinkedSurfaceStanding = {
  kind: LinkedSurfaceKind;
  external: boolean;
};

export interface LinkedSurfaceKindCheckable {
  kindOf(input: {
    workspaceId: string;
    userId: string;
  }): Promise<LinkedSurfaceStanding>;
}
