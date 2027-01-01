import {
  createPostgresAuditRetention,
  createPostgresInviteStore,
  createPostgresLoginMethodStore,
  createPostgresLoginSettingsStore,
  createPostgresMemberStore,
  createPostgresProfileStore,
  createPostgresSlackGuestSetting,
  createPostgresWebFetchPreflightSetting,
  createPostgresWorkspaceKeyStore,
  DatabaseIdentityStore,
} from "@werft-ai/db";
import {
  createApiKeyService,
  createInviteService,
  createMemberService,
} from "@werft-ai/platform";
import { wireLoginProviders } from "../../wiring/login-providers.ts";
import { wireSignIn } from "../../wiring/sign-in.ts";
import { wireLinkedAccounts } from "../../wiring/slack-home-tabs.ts";
import { createAccountLinkCookies } from "../account-link-cookie.ts";
import type { ApiRouter } from "../app.ts";
import { registerAuditLogRoutesOn } from "../audit-log-wiring.ts";
import { createGooglePhotoSync } from "../google-photo.ts";
import { generateApiKey, hashApiKey } from "../keys.ts";
import { createLoginSettingsAdmin } from "../login-settings.ts";
import { registerApiKeyRoutes } from "../routes/access-control/api-keys.ts";
import {
  registerAuthRoutes,
  registerPublicAuthRoutes,
} from "../routes/access-control/auth.ts";
import {
  registerInviteRoutes,
  registerPublicInviteRoutes,
} from "../routes/access-control/invites.ts";
import { registerLinkedAccountRoutes } from "../routes/access-control/linked-accounts.ts";
import { registerLoginSettingsRoutes } from "../routes/access-control/login-settings.ts";
import { registerMemberRoutes } from "../routes/access-control/members.ts";
import { registerPermissionRoutes } from "../routes/access-control/permissions.ts";
import { registerTeamRoutes } from "../routes/access-control/teams.ts";
import { registerWorkspaceRoutesOn } from "../workspace-routes-wiring.ts";
import type { Access } from "./access.ts";
import type { Conversations } from "./conversations.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";
import type { GitHubApp } from "./github-app.ts";
import type { Slack } from "./slack.ts";

export type People = Awaited<ReturnType<typeof wirePeople>>;

/** Sign-in, members, teams and API keys. */
export async function wirePeople(
  parts: Environment & Databases & Access & Conversations,
) {
  const {
    authorization,
    db,
    logger,
    secretKey,
    settings,
    outbound,
    conversationConsole,
    access,
  } = parts;
  const members = createMemberService({
    authorization,
    store: createPostgresMemberStore(db),
  });
  const linkedAccounts = wireLinkedAccounts({ authorization, db, logger });
  const apiKeys = createApiKeyService({
    authorization,
    store: createPostgresWorkspaceKeyStore(db),
    mint: () => {
      const secret = generateApiKey();
      return { secret, hash: hashApiKey(secret) };
    },
  });
  const inviteStore = createPostgresInviteStore(db);
  const invites = createInviteService({ authorization, store: inviteStore });
  const identity = new DatabaseIdentityStore(db);
  const { passwords, flowKey, linkKey } = await wireSignIn(
    db,
    secretKey,
    settings.signIn,
    logger,
  );
  const loginProviders = wireLoginProviders(db, secretKey, {
    authorization,
    flowKey,
    outbound: outbound.oidc,
    logger,
  });
  const loginSettingsStore = createPostgresLoginSettingsStore(db);
  const loginSettingsAdmin = createLoginSettingsAdmin({
    authorization,
    store: loginSettingsStore,
  });
  const profiles = createPostgresProfileStore(db);
  const auth = {
    profiles,
    syncPhoto: createGooglePhotoSync({ profiles, logger, ...outbound.oidc }),
    identity,
    ...conversationConsole.deletions,
    authorization,
    ...access.signedIn,
    providers: loginProviders.login,
    directories: loginProviders.directories,
    loginMethods: createPostgresLoginMethodStore(db),
    loginSettings: loginSettingsStore,
    passwords,
    logger,
  };
  return {
    members,
    linkedAccounts,
    apiKeys,
    inviteStore,
    invites,
    identity,
    linkKey,
    loginProviders,
    loginSettingsAdmin,
    profiles,
    auth,
  };
}

export function publicPeopleRoutes(router: ApiRouter, parts: People) {
  const { auth, inviteStore, loginProviders } = parts;
  registerPublicAuthRoutes(router, auth);
  registerPublicInviteRoutes(router, { ...auth, invites: inviteStore });
  loginProviders.registerPublicRoutes(router);
}

export function peopleRoutes(
  router: ApiRouter,
  parts: Environment & Databases & Access & GitHubApp & Slack & People,
) {
  const {
    auth,
    invites,
    consoleOrigin,
    db,
    authorization,
    loginProviders,
    loginSettingsAdmin,
    linkedAccounts,
    linkKey,
    githubOAuth,
    githubCallback,
    outbound,
    slackIssuer,
    slackLinkApps,
    logger,
    members,
    apiKeys,
    access,
    slackLookups,
    slackChannels,
  } = parts;
  registerAuthRoutes(router, auth);
  registerInviteRoutes(router, invites, consoleOrigin);
  registerWorkspaceRoutesOn(db, router, {
    authorization,
    retention: createPostgresAuditRetention(db),
    slackGuests: createPostgresSlackGuestSetting(db),
    webFetchPreflight: createPostgresWebFetchPreflightSetting(db),
  });
  registerAuditLogRoutesOn(db, router, authorization);
  loginProviders.registerRoutes(router);
  registerLoginSettingsRoutes(router, loginSettingsAdmin);
  registerLinkedAccountRoutes(router, {
    service: linkedAccounts,
    linkCookies: createAccountLinkCookies(linkKey),
    github: { oauth: githubOAuth, redirectUri: githubCallback },
    slack:
      consoleOrigin === null
        ? null
        : {
            ...outbound.slackLink(slackIssuer),
            clients: slackLinkApps,
          },
    logger,
  });
  registerMemberRoutes(router, members, invites);
  registerApiKeyRoutes(router, apiKeys);
  registerTeamRoutes(
    router,
    access.teams(slackLookups.startChannels),
    access.agentAdmins,
    access.managingTeams,
    slackChannels,
  );
  registerPermissionRoutes(router, access.permissions);
}
