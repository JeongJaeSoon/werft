import type { SlackSystemApp } from "@werft-ai/contracts";
import type { MemberNoticeClaim } from "./member-notice-store.ts";
import type { SurfaceAppActor } from "./surface-app-store.ts";

/** Why a store that read the app and the caller's right again wrote nothing. */
export type SurfaceSystemAppRefusal =
  | "not_created"
  | "actor_inactive"
  | "outranked";

/** The live install of a workspace's own app. */
export type SurfaceSystemInstall = {
  installationId: string;
  workspaceId: string;
  /** The app's row id, which its bot token is kept under. */
  slackAppId: string;
  teamId: string;
  /** The store's clock when this was read. */
  readAt: Date;
};

/** An install link's state for the workspace's own app, which no agent has. */
export type SurfaceSystemInstallState = {
  workspaceId: string;
  slackAppId: string;
  actorUserId: string;
  teamId: string;
  redirectUrl: string;
  expiresAt: Date;
};

/**
 * The install of the app a workspace's members link their accounts with, by
 * which it sends them notices. Making and deleting the app itself is
 * `SurfaceAppStore`'s; none of this touches a linked account.
 */
export interface SurfaceSystemAppStore {
  /** What the settings screen shows, `userId` being who reads it. */
  describe(
    workspaceId: string,
    userId: string,
  ): Promise<Omit<SlackSystemApp, "config_token">>;
  /** The live install; every workspace's without `workspaceId`. */
  installs(workspaceId?: string): Promise<SurfaceSystemInstall[]>;
  /** The workspace's name and address, which name the app; null when gone. */
  naming(workspaceId: string): Promise<{ name: string; slug: string } | null>;
  issueState(
    stateHash: Uint8Array,
    state: SurfaceSystemInstallState,
    now: Date,
  ): Promise<void>;
  /** Spends the state; null for none, or for one of an agent's app. */
  consumeState(
    stateHash: Uint8Array,
  ): Promise<SurfaceSystemInstallState | null>;
  /**
   * In one transaction: seals the bot token under the app, marks its install
   * in the team verified and writes the receipt.
   */
  install(input: {
    workspaceId: string;
    slackAppId: string;
    actor: SurfaceAppActor;
    teamId: string;
    botUserId: string;
    botToken: string;
    scopes: readonly string[];
  }): Promise<
    | { outcome: "installed"; receiptId: string }
    | { outcome: SurfaceSystemAppRefusal | "workspace_conflict" }
  >;
  /**
   * In one transaction: ends the install, drops the bot token and writes the
   * receipt. Answers the token, null when it did not open, for the revoke
   * after commit, and before that for the app's last notice: to the primary
   * owner, when another person did this and they can be reached.
   * `not_created`: nothing is installed.
   */
  disconnect(input: { workspaceId: string; actor: SurfaceAppActor }): Promise<
    | {
        outcome: "disconnected";
        receiptId: string;
        botToken: string | null;
        lastNotice: MemberNoticeClaim | null;
      }
    | { outcome: SurfaceSystemAppRefusal }
  >;
  /**
   * Slack takes the install's token no longer: it ends, with a receipt no
   * person is named in. One verified again since it was read stays.
   */
  lost(
    install: Pick<SurfaceSystemInstall, "installationId" | "readAt">,
  ): Promise<void>;
}
