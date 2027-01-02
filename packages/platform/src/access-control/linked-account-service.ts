import {
  GITHUB_LINK_TENANT,
  LINK_MESSAGES,
  LINKED_ACCOUNT_LIST_LIMIT,
  type LinkedAccount,
  type ListLinkedAccountsResponse,
  type SlackLinkCallbackResponse,
  type UnlinkAccountResponse,
} from "@werft-ai/contracts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import type {
  LinkedAccountRecord,
  LinkedAccountStore,
} from "./ports/linked-account-store.ts";
import { requirePermitted } from "./require-permitted.ts";
import { ACTOR_INACTIVE, SessionServiceError } from "./service-errors.ts";

// What each refusal a link answers becomes; a GitHub link words some its own way.
const REFUSALS = {
  not_installed: () =>
    new SessionServiceError("SLACK_NOT_INSTALLED", LINK_MESSAGES.notInstalled),
  team_mismatch: (result: { workspaceName: string }) =>
    new SessionServiceError(
      "LINK_TEAM_MISMATCH",
      LINK_MESSAGES.teamMismatch(result.workspaceName),
      undefined,
      { workspace_name: result.workspaceName },
    ),
  taken: () => new SessionServiceError("LINK_TAKEN", LINK_MESSAGES.taken),
  exists: () => new SessionServiceError("LINK_EXISTS", LINK_MESSAGES.exists),
  actor_inactive: ACTOR_INACTIVE,
};
type Refusal = keyof typeof REFUSALS;

/** Throws a refusal's error; any other outcome comes back, narrowed. */
function accepted<R extends { outcome: string }>(
  result: R,
  own: Partial<Record<Refusal, () => SessionServiceError>> = {},
): Exclude<R, { outcome: Refusal }> {
  if (Object.hasOwn(REFUSALS, result.outcome)) {
    const outcome = result.outcome as Refusal;
    throw (own[outcome] ?? REFUSALS[outcome])(result as never);
  }
  return result as Exclude<R, { outcome: Refusal }>;
}

function linkedAccountView(record: LinkedAccountRecord): LinkedAccount {
  return {
    id: record.id,
    user_id: record.userId,
    provider: record.provider,
    external_tenant: record.externalTenant,
    external_user_id: record.externalUserId,
    external_tenant_name: record.externalTenantName,
    external_user_name: record.externalUserName,
    status: record.status,
    verified_at: record.verifiedAt.toISOString(),
    revision: record.revision,
    // Neither Slack nor GitHub keeps a token.
    expires_at: null,
  };
}

/**
 * A person linking their own accounts. Every call goes through `account.link`,
 * which only a person's web session holds: an API key, even a personal one,
 * cannot link or unlink on its holder's behalf.
 */
export function createLinkedAccountService(deps: {
  authorization: AuthorizationPolicy;
  store: LinkedAccountStore;
  /** Told once a person's accounts changed; it does not throw. */
  changed?: (workspaceId: string, userId: string) => Promise<void>;
}) {
  const { authorization, store } = deps;

  async function permittedPerson(caller: Caller): Promise<string> {
    await requirePermitted(authorization, caller, "account.link", {
      kind: "workspace",
      id: caller.ownerId,
    });
    const userId = caller.actor?.userId;
    if (!userId) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "This principal does not hold account.link",
      );
    }
    return userId;
  }

  return {
    /** The person a link would belong to; refuses anyone else. */
    personFor: permittedPerson,

    /**
     * Who is linking and the teams the account may come from; refuses
     * before Slack is ever shown.
     */
    async beginSlackLink(
      caller: Caller,
    ): Promise<{ userId: string; teams: string[] }> {
      const userId = await permittedPerson(caller);
      const teams = await store.installedSlackTeams(caller.ownerId);
      if (teams.length === 0) {
        throw new SessionServiceError(
          "SLACK_NOT_INSTALLED",
          LINK_MESSAGES.notInstalled,
        );
      }
      return { userId, teams };
    },

    /** Every field comes from an id_token the caller verified. */
    async linkSlackAccount(
      caller: Caller,
      verified: {
        teamId: string;
        userId: string;
        teamName: string | null;
        userName: string | null;
      },
    ): Promise<SlackLinkCallbackResponse> {
      const userId = await permittedPerson(caller);
      const result = accepted(
        await store.link({
          principal: caller,
          workspaceId: caller.ownerId,
          userId,
          account: {
            provider: "slack",
            externalTenant: verified.teamId,
            externalUserId: verified.userId,
          },
          names: {
            externalTenantName: verified.teamName,
            externalUserName: verified.userName,
          },
        }),
      );
      // An outcome the store does not name is taken as a lost membership.
      if (result.outcome !== "linked") throw ACTOR_INACTIVE();
      await deps.changed?.(caller.ownerId, userId);
      return {
        linked_account: linkedAccountView(result.account),
        receipt_id: result.receiptId,
      };
    },

    /** Every field comes from GitHub's answer to the caller's own code. */
    async linkGitHubAccount(
      caller: Caller,
      verified: { id: string; login: string },
    ): Promise<SlackLinkCallbackResponse> {
      const userId = await permittedPerson(caller);
      const result = accepted(
        await store.link({
          principal: caller,
          workspaceId: caller.ownerId,
          userId,
          account: {
            provider: "github",
            externalTenant: GITHUB_LINK_TENANT,
            externalUserId: verified.id,
          },
          names: {
            externalTenantName: "GitHub",
            externalUserName: verified.login,
          },
        }),
        {
          // A GitHub link speaks of no Slack install.
          not_installed: ACTOR_INACTIVE,
          team_mismatch: ACTOR_INACTIVE,
          taken: () =>
            new SessionServiceError("LINK_TAKEN", LINK_MESSAGES.githubTaken),
          exists: () =>
            new SessionServiceError("LINK_EXISTS", LINK_MESSAGES.githubExists),
        },
      );
      // An outcome the store does not name is taken as a lost membership.
      if (result.outcome !== "linked") throw ACTOR_INACTIVE();
      await deps.changed?.(caller.ownerId, userId);
      return {
        linked_account: linkedAccountView(result.account),
        receipt_id: result.receiptId,
      };
    },

    /** The caller's links, and whether Slack is installed to link with. */
    async listLinkedAccounts(caller: Caller): Promise<
      Pick<ListLinkedAccountsResponse, "items" | "notice_team"> & {
        slackInstalled: boolean;
      }
    > {
      const userId = await permittedPerson(caller);
      const [rows, teams, noticeTeam] = await Promise.all([
        store.list(caller.ownerId, userId, LINKED_ACCOUNT_LIST_LIMIT),
        store.installedSlackTeams(caller.ownerId),
        store.noticeSlackTeam(caller.ownerId),
      ]);
      return {
        items: rows.map(linkedAccountView),
        slackInstalled: teams.length > 0,
        ...(noticeTeam === null ? {} : { notice_team: noticeTeam }),
      };
    },

    async unlinkAccount(
      caller: Caller,
      linkedAccountId: string,
    ): Promise<UnlinkAccountResponse> {
      const userId = await permittedPerson(caller);
      const result = await store.unlink({
        principal: caller,
        workspaceId: caller.ownerId,
        userId,
        linkedAccountId,
      });
      if (result.outcome === "not_found") {
        throw new SessionServiceError("NOT_FOUND", "Resource not found");
      }
      await deps.changed?.(caller.ownerId, userId);
      return { receipt_id: result.receiptId, receipt_status: "succeeded" };
    },
  };
}

export type LinkedAccountService = ReturnType<
  typeof createLinkedAccountService
>;
