import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  type RouterHistory,
  redirect,
} from "@tanstack/react-router";
import { isApiError } from "@werft-ai/client";
import { meQuery, viewerQuery } from "./api/queries.ts";
import { Main } from "./components/main.tsx";
import { StatusScreen } from "./components/status-screen.tsx";
import { AccountScreen } from "./routes/account.tsx";
import { AchievementRulesScreen } from "./routes/achievement-rules.tsx";
import { AchievementsScreen } from "./routes/achievements.tsx";
import {
  type AchievementsSearch,
  achievementsSearch,
} from "./routes/achievements-data.ts";
import {
  type AgentSearch,
  agentSearch,
  mcpServerSearch,
  movedTab,
} from "./routes/agent-detail/navigation.ts";
import { slackInstallSearch } from "./routes/agent-detail/slack-install-search.ts";
import { AgentDetailScreen } from "./routes/agent-detail.tsx";
import { AgentsScreen, NewAgentScreen } from "./routes/agents.tsx";
import { agentsSearch } from "./routes/agents-phone.tsx";
import {
  NewAgentKeyScreen,
  NewApiKeyScreen,
  OrgKeysScreen,
} from "./routes/api-keys.tsx";
import {
  AuditLogScreen,
  type AuditLogSearch,
  auditLogSearch,
} from "./routes/audit-log.tsx";
import {
  AuditViewScreen,
  type AuditViewSearch,
  auditViewSearch,
} from "./routes/audit-view.tsx";
import { BootstrapScreen } from "./routes/bootstrap.tsx";
import { ConversationRuntimesScreen } from "./routes/conversation-runtimes.tsx";
import { DmAgentScreen, type DmSearch, dmSearch } from "./routes/dm.tsx";
import { ExecutionLimitsScreen } from "./routes/execution-limits.tsx";
import { GoogleDriveSignInScreen } from "./routes/google-drive-sign-in.tsx";
import { HiddenConversationScreen } from "./routes/hidden-conversation-detail.tsx";
import {
  DeleteConversationScreen,
  type DeleteConversationSearch,
  deleteConversationSearch,
  HiddenConversationsScreen,
} from "./routes/hidden-conversations.tsx";
import { HomeScreen } from "./routes/home.tsx";
import { InboxScreen } from "./routes/inbox.tsx";
import { InviteScreen } from "./routes/invite.tsx";
import { InvitesScreen } from "./routes/invites.tsx";
import { AuthedError, AuthedLayout, RootLayout } from "./routes/layout.tsx";
import {
  GitHubLinkCallbackScreen,
  SlackLinkCallbackScreen,
  type SlackLinkSearch,
  slackLinkSearch,
} from "./routes/link-callback.tsx";
import {
  LoginScreen,
  type LoginSearch,
  loginSearch,
  safeRedirect,
} from "./routes/login.tsx";
import {
  LoginProviderScreen,
  LoginProvidersScreen,
} from "./routes/login-providers.tsx";
import { MemberFrozenScreen } from "./routes/member-frozen.tsx";
import { MemberKeysScreen } from "./routes/member-keys.tsx";
import { MembersLayout, MembersScreen } from "./routes/members.tsx";
import {
  type ModelCallsSearch,
  modelCallsSearch,
} from "./routes/model-calls-search.ts";
import { MonitoringScreen } from "./routes/monitoring.tsx";
import { MoreScreen } from "./routes/more.tsx";
import { MoreSettingsScreen } from "./routes/more-settings.tsx";
import {
  MySessionsScreen,
  type MySessionsSearch,
  mySessionsSearch,
} from "./routes/my-sessions.tsx";
import {
  NetworkAccessScreen,
  networkAccessSearch,
} from "./routes/network-access.tsx";
import {
  type OperationsSearch,
  type OperationsToolsSearch,
  type OperationsUsageSearch,
  operationsSearch,
  operationsToolsSearch,
  operationsUsageSearch,
} from "./routes/operations-search.ts";
import { OwnerlessAgentsScreen } from "./routes/ownerless-agents.tsx";
import {
  PackageBlocksScreen,
  PackageInstallsScreen,
  PackageUpdatesScreen,
} from "./routes/package-security.tsx";
import { PasswordLinkScreen } from "./routes/password-link.tsx";
import { WorkspacePermissionsScreen } from "./routes/permissions/screen.tsx";
import {
  ProviderCallbackScreen,
  type ProviderCallbackSearch,
  providerCallbackSearch,
} from "./routes/provider-callback.tsx";
import { RuntimePackagesScreen } from "./routes/runtime-packages.tsx";
import { SecretsScreen, secretsSearch } from "./routes/secrets.tsx";
import {
  SessionCarryScreen,
  type SessionCarrySearch,
  sessionCarrySearch,
} from "./routes/session-carry.tsx";
import { SessionDetailScreen } from "./routes/session-detail-screen.tsx";
import {
  type SessionSearch,
  type SessionsSearch,
  sessionSearch,
  sessionsSearch,
} from "./routes/sessions.tsx";
import { SessionListScreen } from "./routes/sessions-picked.tsx";
import { ConnectionsScreen } from "./routes/settings-connections.tsx";
import { McpServerScreen } from "./routes/settings-mcp-server.tsx";
import { McpServersScreen } from "./routes/settings-mcp-servers.tsx";
import { SkillDetailScreen } from "./routes/settings-skill-detail.tsx";
import type { SkillsSearch } from "./routes/settings-skill-repositories.tsx";
import { SkillRepositoryScreen } from "./routes/settings-skill-repository.tsx";
import { SkillVersionScreen } from "./routes/settings-skill-review.tsx";
import { SkillsScreen } from "./routes/settings-skills.tsx";
import { SettingsTransferScreen } from "./routes/settings-transfer.tsx";
import {
  SlackAppApprovalsScreen,
  type SlackAppApprovalsSearch,
  slackAppApprovalsSearch,
} from "./routes/slack-app-approvals.tsx";
import {
  TeamDirectoryScreen,
  teamDirectorySearch,
} from "./routes/team-directory.tsx";
import { TeamDetailScreen, TeamsLayout } from "./routes/teams.tsx";
import {
  gitHubSetupSearch,
  WorkspaceGitHubRoute,
} from "./routes/workspace-github.tsx";
import {
  GitHubNewAppRoute,
  gitHubNewAppSearch,
} from "./routes/workspace-github-new-app.tsx";
import { workspaceMcpCallbackSearch } from "./routes/workspace-mcp-callback-search.ts";
import { WorkspaceSettingsScreen } from "./routes/workspace-settings.tsx";
import { WorkspaceSlackRoute } from "./routes/workspace-slack.tsx";
import type { Services } from "./services.tsx";

/*
 * The route tree, assembled here and nowhere else. A screen lives in
 * routes/<name>.tsx and exports a component; adding one is a file there and
 * a createRoute below. Everything behind a login hangs off `authed`.
 */

const root = createRootRouteWithContext<Services>()({
  component: RootLayout,
});

const login = createRoute({
  getParentRoute: () => root,
  path: "/login",
  validateSearch: (search: Record<string, unknown>): LoginSearch =>
    loginSearch(search),
  // A live session skips the form. Fetched, not read from the cache: right
  // after a logout the cache can still hold the old principal.
  beforeLoad: async ({ context, search }) => {
    const viewer = await context.queryClient
      .fetchQuery(viewerQuery(context.client))
      // Anything but a 401 leaves the form, which always works.
      .catch(() => null);
    if (!viewer?.user) return;
    // The root route passes the raw query through, so a value loginSearch
    // dropped can still be here.
    throw redirect({ to: safeRedirect(search.redirect) ?? "/", replace: true });
  },
  component: LoginScreen,
});

const bootstrap = createRoute({
  getParentRoute: () => root,
  path: "/bootstrap",
  component: BootstrapScreen,
});

const passwordLink = createRoute({
  getParentRoute: () => root,
  path: "/password",
  component: PasswordLinkScreen,
});

// Public: a login provider sends the browser back here, to the redirect URI
// registered with it.
const providerCallback = createRoute({
  getParentRoute: () => root,
  path: "/auth/callback/$providerId",
  validateSearch: (search: Record<string, unknown>): ProviderCallbackSearch =>
    providerCallbackSearch(search),
  component: ProviderCallbackScreen,
});

// Public: whoever opens an invite link may not have an account yet.
const invite = createRoute({
  getParentRoute: () => root,
  path: "/invite",
  component: InviteScreen,
});

// No invite link has a path under it: the screen says to ask for a new one,
// and what followed leaves the address.
const inviteUnder = createRoute({
  getParentRoute: () => root,
  path: "/invite/$rest",
  beforeLoad: () => {
    throw redirect({ to: "/invite", replace: true });
  },
});

const authed = createRoute({
  getParentRoute: () => root,
  id: "authed",
  beforeLoad: async ({ context, location }) => {
    try {
      // A cached principal is checked again once stale, so a session that
      // ended elsewhere does not keep the old identity on screen.
      await context.queryClient.ensureQueryData({
        ...meQuery(context.client),
        revalidateIfStale: true,
      });
    } catch (error) {
      if (isApiError(error, "UNAUTHORIZED")) {
        throw redirect({
          to: "/login",
          search: { redirect: location.href },
        });
      }
      throw error;
    }
  },
  component: AuthedLayout,
  errorComponent: AuthedError,
});

const home = createRoute({
  getParentRoute: () => authed,
  path: "/",
  component: HomeScreen,
});

const inbox = createRoute({
  getParentRoute: () => authed,
  path: "/inbox",
  component: InboxScreen,
});

// 멤버 and 초대 are tabs of one page.
const members = createRoute({
  getParentRoute: () => authed,
  path: "/members",
  component: MembersLayout,
});

const memberList = createRoute({
  getParentRoute: () => members,
  path: "/",
  component: MembersScreen,
});

const memberKeys = createRoute({
  getParentRoute: () => members,
  path: "$userId/keys",
  component: MemberKeysScreen,
});

const memberFrozen = createRoute({
  getParentRoute: () => members,
  path: "$userId/frozen",
  component: MemberFrozenScreen,
});

const invites = createRoute({
  getParentRoute: () => members,
  path: "invites",
  component: InvitesScreen,
});

// Every team, read by any member; who may change one does it here too.
const teams = createRoute({
  getParentRoute: () => authed,
  path: "/teams",
  component: TeamsLayout,
});

const teamDirectory = createRoute({
  getParentRoute: () => teams,
  path: "/",
  validateSearch: teamDirectorySearch,
  component: TeamDirectoryScreen,
});

const team = createRoute({
  getParentRoute: () => teams,
  path: "$teamId",
  component: TeamDetailScreen,
});

// Where the teams were while they were a tab of the members page.
const formerTeams = createRoute({
  getParentRoute: () => authed,
  path: "/members/teams",
  beforeLoad: () => {
    throw redirect({ to: "/teams", replace: true });
  },
});

const formerTeam = createRoute({
  getParentRoute: () => authed,
  path: "/members/teams/$teamId",
  beforeLoad: ({ params }) => {
    throw redirect({ to: "/teams/$teamId", params, replace: true });
  },
});

const sessions = createRoute({
  getParentRoute: () => authed,
  path: "/sessions",
  validateSearch: (search: Record<string, unknown>): SessionsSearch =>
    sessionsSearch(search),
  component: SessionListScreen,
});

const session = createRoute({
  getParentRoute: () => authed,
  path: "/sessions/$id",
  validateSearch: (search: Record<string, unknown>): SessionSearch =>
    sessionSearch(search),
  component: SessionDetailScreen,
});

const sessionCarry = createRoute({
  getParentRoute: () => authed,
  path: "/sessions/$id/carry",
  validateSearch: (search: Record<string, unknown>): SessionCarrySearch =>
    sessionCarrySearch(search),
  component: SessionCarryScreen,
});

const mySessions = createRoute({
  getParentRoute: () => authed,
  path: "/my-sessions",
  validateSearch: (search: Record<string, unknown>): MySessionsSearch =>
    mySessionsSearch(search),
  component: MySessionsScreen,
});

// Where the agents to talk to had a list of their own.
const formerRoster = createRoute({
  getParentRoute: () => authed,
  path: "/dm",
  beforeLoad: () => {
    throw redirect({ to: "/agents", replace: true });
  },
});

const dmAgent = createRoute({
  getParentRoute: () => authed,
  path: "/dm/$agentId",
  validateSearch: (search: Record<string, unknown>): DmSearch =>
    dmSearch(search),
  component: DmAgentScreen,
});

// The phone's last tab: the rest of the menu and the account.
const more = createRoute({
  getParentRoute: () => authed,
  path: "/more",
  component: MoreScreen,
});

// The phone's list of the workspace settings pages.
const moreSettings = createRoute({
  getParentRoute: () => authed,
  path: "/more/settings",
  component: MoreSettingsScreen,
});

const account = createRoute({
  getParentRoute: () => authed,
  path: "/account",
  validateSearch: mcpServerSearch,
  component: AccountScreen,
});

const newApiKey = createRoute({
  getParentRoute: () => authed,
  path: "/account/api-keys/new",
  component: NewApiKeyScreen,
});

const newAgentKey = createRoute({
  getParentRoute: () => authed,
  path: "/account/api-keys/agents/new",
  component: NewAgentKeyScreen,
});

const slackInstall = createRoute({
  getParentRoute: () => authed,
  path: "/agents/$id/slack/callback",
  validateSearch: slackInstallSearch,
  component: lazyRouteComponent(
    () => import("./routes/agent-detail/slack-install-callback.tsx"),
    "SlackInstallCallback",
  ),
});

const slackLink = createRoute({
  getParentRoute: () => authed,
  path: "/settings/linked-accounts/slack",
  validateSearch: (search: Record<string, unknown>): SlackLinkSearch =>
    slackLinkSearch(search),
  component: SlackLinkCallbackScreen,
});

// GitHub sends the browser back here (the author App's Callback URL).
const githubLink = createRoute({
  getParentRoute: () => authed,
  path: "/settings/linked-accounts/github",
  validateSearch: (search: Record<string, unknown>): SlackLinkSearch =>
    slackLinkSearch(search),
  component: GitHubLinkCallbackScreen,
});

const workspaceSettings = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace",
  component: WorkspaceSettingsScreen,
});

const achievementRules = createRoute({
  getParentRoute: () => authed,
  path: "/achievements/rules",
  component: AchievementRulesScreen,
});

// There is no route at /settings/workspace/integrations itself: each tab has
// its own address, and the bare one is a 404.
const workspaceSlack = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/integrations/slack",
  component: WorkspaceSlackRoute,
});

// Slack sends the owner back here (`slackSystemInstallRedirectUrl`).
const slackSystemInstall = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/integrations/slack/callback",
  validateSearch: slackInstallSearch,
  component: lazyRouteComponent(
    () => import("./routes/workspace-slack-system-callback.tsx"),
    "SlackSystemCallback",
  ),
});

const workspaceGitHub = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/integrations/github",
  // GitHub's setup URL comes back here with what an install started here carries.
  validateSearch: gitHubSetupSearch,
  component: WorkspaceGitHubRoute,
});

// GitHub sends the browser back here once a manifest's App is created.
const workspaceGitHubNewApp = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/integrations/github/new-app",
  validateSearch: gitHubNewAppSearch,
  component: GitHubNewAppRoute,
});

const workspaceRepository = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/integrations/github/repositories/$repositoryId",
  component: lazyRouteComponent(
    () => import("./routes/repository-environment.tsx"),
    "WorkspaceRepositoryScreen",
  ),
});

const orgKeys = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/api-keys",
  component: OrgKeysScreen,
});

const connections = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/model-connections",
  component: ConnectionsScreen,
});

const mcpServers = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/mcp-servers",
  validateSearch: mcpServerSearch,
  component: McpServersScreen,
});

const mcpServer = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/mcp-servers/$serverId",
  component: McpServerScreen,
});

const googleDriveSignIn = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/mcp-servers/$serverId/sign-in",
  component: GoogleDriveSignInScreen,
});

const networkAccess = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/network-access",
  validateSearch: networkAccessSearch,
  component: NetworkAccessScreen,
});

const secrets = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/secrets",
  validateSearch: secretsSearch,
  component: SecretsScreen,
});

const settingsTransfer = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/transfer",
  component: SettingsTransferScreen,
});

const skills = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/skills",
  // The repository list is this page's second tab.
  validateSearch: (search: Record<string, unknown>): SkillsSearch =>
    search.tab === "repositories" ? { tab: "repositories" } : {},
  component: SkillsScreen,
});

// Two segments under the page, so a skill named "repositories" keeps its own
// address (skills/$name).
const skillRepository = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/skills/repositories/$repositoryId",
  component: SkillRepositoryScreen,
});

const skill = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/skills/$name",
  component: SkillDetailScreen,
});

const skillVersion = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/skills/$name/versions/$versionId",
  component: SkillVersionScreen,
});

// Public: an authorization server sends the browser back here with a code.
// Behind the session guard an expired session would put that code into the
// login page's redirect address; the screen answers the 401 itself.
const workspaceMcpCallback = createRoute({
  getParentRoute: () => root,
  path: "/settings/workspace/mcp-servers/$serverId/callback",
  validateSearch: workspaceMcpCallbackSearch,
  component: lazyRouteComponent(
    () => import("./routes/workspace-mcp-callback.tsx"),
    "WorkspaceMcpCallback",
  ),
});

const loginProviders = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/login",
  component: LoginProvidersScreen,
});

const executionLimits = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/limits",
  component: ExecutionLimitsScreen,
});

const monitoring = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/monitoring",
  component: MonitoringScreen,
});

const conversationRuntimes = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/conversation-runtimes",
  component: ConversationRuntimesScreen,
});

const runtimePackages = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/runtime/packages",
  component: RuntimePackagesScreen,
});

const loginProvider = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/login/$providerId",
  component: LoginProviderScreen,
});

const auditLog = createRoute({
  getParentRoute: () => authed,
  path: "/audit-log",
  validateSearch: (search: Record<string, unknown>): AuditLogSearch =>
    auditLogSearch(search),
  component: AuditLogScreen,
});

const auditView = createRoute({
  getParentRoute: () => authed,
  path: "/audit-log/view",
  validateSearch: (search: Record<string, unknown>): AuditViewSearch =>
    auditViewSearch(search),
  component: AuditViewScreen,
});

const packageUpdates = createRoute({
  getParentRoute: () => authed,
  path: "/package-security",
  component: PackageUpdatesScreen,
});

const packageBlocks = createRoute({
  getParentRoute: () => authed,
  path: "/package-security/blocked",
  component: PackageBlocksScreen,
});

const packageInstalls = createRoute({
  getParentRoute: () => authed,
  path: "/package-security/installed",
  component: PackageInstallsScreen,
});

const workspacePermissions = createRoute({
  getParentRoute: () => authed,
  path: "/settings/workspace/permissions",
  component: WorkspacePermissionsScreen,
});

const agentsWithoutManager = createRoute({
  getParentRoute: () => authed,
  path: "/agents/ownerless",
  component: OwnerlessAgentsScreen,
});

const slackAppApprovals = createRoute({
  getParentRoute: () => authed,
  path: "/agents/slack-approvals",
  validateSearch: (search: Record<string, unknown>): SlackAppApprovalsSearch =>
    slackAppApprovalsSearch(search),
  component: SlackAppApprovalsScreen,
});

const hiddenConversations = createRoute({
  getParentRoute: () => authed,
  path: "/sessions/hidden",
  component: HiddenConversationsScreen,
});

const deleteConversation = createRoute({
  getParentRoute: () => authed,
  path: "/sessions/hidden/new",
  validateSearch: (search: Record<string, unknown>): DeleteConversationSearch =>
    deleteConversationSearch(search),
  component: DeleteConversationScreen,
});

const hiddenConversation = createRoute({
  getParentRoute: () => authed,
  path: "/sessions/hidden/$id",
  component: HiddenConversationScreen,
});

/**
 * A screen's address before it moved. Links kept elsewhere still open it: the
 * query and the hash go along, and the old address leaves no history entry. A
 * screen that became a section of its new page opens at `section`.
 */
function movedRoute(path: string, to: string, section = "") {
  return createRoute({
    getParentRoute: () => authed,
    path,
    // The address as written; the new route validates it.
    beforeLoad: ({ location }) => {
      throw redirect({
        to,
        search: location.search,
        hash: location.hash || section,
        replace: true,
      });
    },
  });
}

// The accounts' callbacks under /settings/linked-accounts are registered with
// Slack and GitHub, so they keep their addresses.
const movedRoutes = [
  movedRoute("/settings", "/account"),
  movedRoute("/settings/preferences", "/account"),
  movedRoute("/settings/linked-accounts", "/account", "linked-accounts"),
  movedRoute("/settings/login-methods", "/account", "login-methods"),
  movedRoute("/settings/login-sessions", "/account", "login-sessions"),
  movedRoute("/settings/api-keys", "/account", "api-keys"),
  movedRoute("/settings/api-keys/new", "/account/api-keys/new"),
  movedRoute("/settings/api-keys/agents", "/account", "agent-keys"),
  movedRoute("/settings/api-keys/agents/new", "/account/api-keys/agents/new"),
  movedRoute("/settings/workspace/achievement-rules", "/achievements/rules"),
  movedRoute("/settings/workspace/audit-log", "/audit-log"),
  movedRoute("/settings/workspace/ownerless-agents", "/agents/ownerless"),
  movedRoute("/settings/workspace/session-cleanups", "/sessions/hidden"),
  movedRoute("/sessions/cleanups", "/sessions/hidden"),
];

const loadOperations = () => import("./routes/operations.tsx");

const operations = createRoute({
  getParentRoute: () => authed,
  path: "/operations",
  validateSearch: (search: Record<string, unknown>): OperationsSearch =>
    operationsSearch(search),
  component: lazyRouteComponent(loadOperations, "OperationsLayout"),
});

const operationsNow = createRoute({
  getParentRoute: () => operations,
  path: "/",
  component: lazyRouteComponent(
    () => import("./routes/operations-now.tsx"),
    "OperationsNowScreen",
  ),
});

const operationsUsage = createRoute({
  getParentRoute: () => operations,
  path: "usage",
  validateSearch: (search: Record<string, unknown>): OperationsUsageSearch =>
    operationsUsageSearch(search),
  component: lazyRouteComponent(loadOperations, "OperationsUsageScreen"),
});

const operationsModelCalls = createRoute({
  getParentRoute: () => operations,
  path: "model-calls",
  validateSearch: (search: Record<string, unknown>): ModelCallsSearch =>
    modelCallsSearch(search),
  component: lazyRouteComponent(
    () => import("./routes/model-calls.tsx"),
    "OperationsModelCallsScreen",
  ),
});

const operationsTools = createRoute({
  getParentRoute: () => operations,
  path: "tools",
  validateSearch: (search: Record<string, unknown>): OperationsToolsSearch =>
    operationsToolsSearch(search),
  component: lazyRouteComponent(loadOperations, "OperationsToolsScreen"),
});

const operationsLimits = createRoute({
  getParentRoute: () => operations,
  path: "limits",
  component: lazyRouteComponent(
    () => import("./routes/agent-budgets.tsx"),
    "AgentBudgetsScreen",
  ),
});

const achievements = createRoute({
  getParentRoute: () => authed,
  path: "/achievements",
  validateSearch: (search: Record<string, unknown>): AchievementsSearch =>
    achievementsSearch(search),
  component: AchievementsScreen,
});

const agents = createRoute({
  getParentRoute: () => authed,
  path: "/agents",
  validateSearch: agentsSearch,
  component: AgentsScreen,
});

const newAgent = createRoute({
  getParentRoute: () => authed,
  path: "/agents/new",
  component: NewAgentScreen,
});

const assistantSettings = createRoute({
  getParentRoute: () => authed,
  path: "/agents/assistant",
  component: lazyRouteComponent(
    () => import("./routes/assistant-settings.tsx"),
    "AssistantSettingsScreen",
  ),
});

const agent = createRoute({
  getParentRoute: () => authed,
  path: "/agents/$id",
  validateSearch: (search: Record<string, unknown>): AgentSearch =>
    agentSearch(search),
  // `location.search` is the address as written; validation drops old pages.
  beforeLoad: ({ location, params, search }) => {
    const moved = movedTab(
      (location.search as { tab?: unknown }).tab,
      location.hash,
    );
    if (moved)
      throw redirect({
        to: "/agents/$id",
        params,
        search: { ...search, tab: moved.tab },
        ...(moved.section ? { hash: moved.section } : {}),
      });
  },
  component: AgentDetailScreen,
});

const agentRoutine = createRoute({
  getParentRoute: () => authed,
  path: "/agents/$id/routines/$routineId",
  component: lazyRouteComponent(
    () => import("./routes/agent-detail/routine-detail.tsx"),
    "RoutineDetailScreen",
  ),
});

const agentRepository = createRoute({
  getParentRoute: () => authed,
  path: "/agents/$id/repositories/$repositoryId",
  component: lazyRouteComponent(
    () => import("./routes/repository-environment.tsx"),
    "AgentRepositoryScreen",
  ),
});

const routeTree = root.addChildren([
  login,
  bootstrap,
  passwordLink,
  providerCallback,
  workspaceMcpCallback,
  invite,
  inviteUnder,
  authed.addChildren([
    home,
    inbox,
    members.addChildren([memberList, memberKeys, memberFrozen, invites]),
    teams.addChildren([teamDirectory, team]),
    formerTeams,
    formerTeam,
    agents,
    newAgent,
    assistantSettings,
    agent,
    agentRoutine,
    agentRepository,
    sessions,
    session,
    sessionCarry,
    mySessions,
    formerRoster,
    dmAgent,
    more,
    moreSettings,
    account,
    newApiKey,
    newAgentKey,
    slackLink,
    githubLink,
    slackInstall,
    workspaceSettings,
    achievementRules,
    workspaceSlack,
    slackSystemInstall,
    workspaceGitHub,
    workspaceGitHubNewApp,
    workspaceRepository,
    orgKeys,
    connections,
    mcpServers,
    mcpServer,
    googleDriveSignIn,
    networkAccess,
    secrets,
    settingsTransfer,
    skills,
    skillRepository,
    skill,
    skillVersion,
    loginProviders,
    loginProvider,
    executionLimits,
    monitoring,
    conversationRuntimes,
    runtimePackages,
    auditLog,
    auditView,
    packageUpdates,
    packageBlocks,
    packageInstalls,
    agentsWithoutManager,
    slackAppApprovals,
    workspacePermissions,
    hiddenConversations,
    deleteConversation,
    hiddenConversation,
    operations.addChildren([
      operationsUsage,
      operationsModelCalls,
      operationsNow,
      operationsTools,
      operationsLimits,
    ]),
    achievements,
    ...movedRoutes,
  ]),
]);

export function createAppRouter(services: Services, history?: RouterHistory) {
  return createRouter({
    routeTree,
    context: services,
    ...(history ? { history } : {}),
    // Only the authed gate's principal check makes a route wait.
    defaultPendingComponent: () => <StatusScreen kind="checking-login" />,
    defaultPendingMs: 150,
    defaultNotFoundComponent: () => (
      <Main className="web-auth">
        <StatusScreen kind="not-found" />
      </Main>
    ),
    // Query owns server state and its freshness; the router only sequences.
    defaultPreloadStaleTime: 0,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
