import { afterEach, describe, expect, test } from "bun:test";
import type { ApiErrorCode } from "@werft-ai/contracts";
import { AGENT_WHERE } from "@werft-ai/contracts/agent-error";
import {
  flowEn,
  flowJa,
  flowKo,
  formsEn,
  formsJa,
  formsKo,
  sessionsEn,
  sessionsJa,
  sessionsKo,
  statusKo,
} from "@werft-ai/react";
import {
  ERROR_GUIDANCE,
  ERROR_GUIDANCE_BY_LOCALE,
  RECEIPT_OPERATION_LABEL,
} from "@werft-ai/react/components";
import { OPERATIONS_MESSAGES } from "../../../../packages/react/src/components/operations/messages.ts";
import { OLD_MENU_NAMES } from "../test-support/old-menu-names.ts";
import {
  achievementRulesEn,
  achievementRulesJa,
  achievementRulesKo,
} from "./achievement-rules.ts";
import {
  achievementsEn,
  achievementsJa,
  achievementsKo,
} from "./achievements.ts";
import { agentAccessEn, agentAccessJa, agentAccessKo } from "./agent-access.ts";
import { agentAdminsEn, agentAdminsJa, agentAdminsKo } from "./agent-admins.ts";
import { agentBudgetEn, agentBudgetJa, agentBudgetKo } from "./agent-budget.ts";
import {
  agentBudgetsEn,
  agentBudgetsJa,
  agentBudgetsKo,
} from "./agent-budgets.ts";
import {
  agentConversationsEn,
  agentConversationsJa,
  agentConversationsKo,
} from "./agent-conversations.ts";
import { agentDockerEn, agentDockerJa, agentDockerKo } from "./agent-docker.ts";
import {
  agentEmergencyStopEn,
  agentEmergencyStopJa,
  agentEmergencyStopKo,
} from "./agent-emergency-stop.ts";
import {
  agentFollowUpsEn,
  agentFollowUpsJa,
  agentFollowUpsKo,
} from "./agent-follow-ups.ts";
import { agentGitHubEn, agentGitHubJa, agentGitHubKo } from "./agent-github.ts";
import {
  agentInstructionsEn,
  agentInstructionsJa,
  agentInstructionsKo,
} from "./agent-instructions.ts";
import {
  agentIsolationEn,
  agentIsolationJa,
  agentIsolationKo,
} from "./agent-isolation.ts";
import { agentListEn, agentListJa, agentListKo } from "./agent-list.ts";
import { agentMemoryEn, agentMemoryJa, agentMemoryKo } from "./agent-memory.ts";
import { agentNewEn, agentNewJa, agentNewKo } from "./agent-new.ts";
import {
  agentOverviewEn,
  agentOverviewJa,
  agentOverviewKo,
} from "./agent-overview.ts";
import {
  agentPackagesEn,
  agentPackagesJa,
  agentPackagesKo,
} from "./agent-packages.ts";
import {
  agentProposalsEn,
  agentProposalsJa,
  agentProposalsKo,
} from "./agent-proposals.ts";
import {
  agentRoutinesEn,
  agentRoutinesJa,
  agentRoutinesKo,
} from "./agent-routines.ts";
import {
  agentSettingsEn,
  agentSettingsJa,
  agentSettingsKo,
} from "./agent-settings.ts";
import {
  agentSettingsHistoryEn,
  agentSettingsHistoryJa,
  agentSettingsHistoryKo,
} from "./agent-settings-history.ts";
import { agentSkillsEn, agentSkillsJa, agentSkillsKo } from "./agent-skills.ts";
import { agentSlackEn, agentSlackJa, agentSlackKo } from "./agent-slack.ts";
import { agentUsageEn, agentUsageJa, agentUsageKo } from "./agent-usage.ts";
import { apiKeysEn, apiKeysJa, apiKeysKo } from "./api-keys.ts";
import { auditExportEn, auditExportJa, auditExportKo } from "./audit-export.ts";
import { auditLogEn, auditLogJa, auditLogKo } from "./audit-log.ts";
import { auditViewEn, auditViewJa, auditViewKo } from "./audit-view.ts";
import { authEn, authJa, authKo } from "./auth.ts";
import { budgetZeroEn, budgetZeroJa, budgetZeroKo } from "./budget-zero.ts";
import { characterEn, characterJa, characterKo } from "./character.ts";
import { commonEn, commonJa, commonKo } from "./common.ts";
import {
  conversationRuntimesEn,
  conversationRuntimesJa,
  conversationRuntimesKo,
} from "./conversation-runtimes.ts";
import { dmEn, dmJa, dmKo } from "./dm.ts";
import { en, slackEn } from "./en.ts";
import { errorsEn, errorsJa, errorsKo } from "./errors.ts";
import {
  executionLimitsEn,
  executionLimitsJa,
  executionLimitsKo,
} from "./execution-limits.ts";
import { githubEn, githubJa, githubKo } from "./github.ts";
import {
  githubDeliveriesEn,
  githubDeliveriesJa,
  githubDeliveriesKo,
} from "./github-deliveries.ts";
import {
  githubUserLinkEn,
  githubUserLinkJa,
  githubUserLinkKo,
} from "./github-user-link.ts";
import { googleDriveEn, googleDriveJa, googleDriveKo } from "./google-drive.ts";
import {
  hiddenConversationsEn,
  hiddenConversationsJa,
  hiddenConversationsKo,
} from "./hidden-conversations.ts";
import { homeEn, homeJa, homeKo } from "./home.ts";
import {
  errorKey,
  initialLocale,
  LOCALE_NAMES,
  LOCALE_STORAGE_KEY,
  LOCALES,
  translate,
} from "./i18n.tsx";
import { inboxEn, inboxJa, inboxKo } from "./inbox.ts";
import { ja, slackJa } from "./ja.ts";
import { ko, slackKo } from "./ko.ts";
import { linkedEn, linkedJa, linkedKo } from "./linked.ts";
import {
  loginMethodsEn,
  loginMethodsJa,
  loginMethodsKo,
} from "./login-methods.ts";
import {
  loginProvidersEn,
  loginProvidersJa,
  loginProvidersKo,
} from "./login-providers.ts";
import {
  loginSessionsEn,
  loginSessionsJa,
  loginSessionsKo,
} from "./login-sessions.ts";
import {
  managingTeamChangeEn,
  managingTeamChangeJa,
  managingTeamChangeKo,
} from "./managing-team-change.ts";
import { membersEn, membersJa, membersKo } from "./members.ts";
import {
  memoryAccessEn,
  memoryAccessJa,
  memoryAccessKo,
} from "./memory-access.ts";
import { modelsEn, modelsJa, modelsKo } from "./models.ts";
import { monitoringEn, monitoringJa, monitoringKo } from "./monitoring.ts";
import {
  networkAccessEn,
  networkAccessJa,
  networkAccessKo,
} from "./network-access.ts";
import { outputsEn, outputsJa, outputsKo } from "./outputs.ts";
import { permissionsEn, permissionsJa, permissionsKo } from "./permissions.ts";
import { personalMcpEn, personalMcpJa, personalMcpKo } from "./personal-mcp.ts";
import { preferencesEn, preferencesJa, preferencesKo } from "./preferences.ts";
import { rosterEn, rosterJa, rosterKo } from "./roster.ts";
import {
  runtimePackagesEn,
  runtimePackagesJa,
  runtimePackagesKo,
} from "./runtime-packages.ts";
import { secretsEn, secretsJa, secretsKo } from "./secrets.ts";
import {
  sessionCarryEn,
  sessionCarryJa,
  sessionCarryKo,
} from "./session-carry.ts";
import {
  sessionCleanupsEn,
  sessionCleanupsJa,
  sessionCleanupsKo,
} from "./session-cleanups.ts";
import { sessionListEn, sessionListJa, sessionListKo } from "./session-list.ts";
import { sessionTaskEn, sessionTaskJa, sessionTaskKo } from "./session-task.ts";
import { settingsEn, settingsJa, settingsKo } from "./settings.ts";
import {
  settingsTransferEn,
  settingsTransferJa,
  settingsTransferKo,
} from "./settings-transfer.ts";
import {
  sharedChannelsEn,
  sharedChannelsJa,
  sharedChannelsKo,
} from "./shared-channels.ts";
import { shellEn, shellJa, shellKo } from "./shell.ts";
import {
  skillLibraryEn,
  skillLibraryJa,
  skillLibraryKo,
} from "./skill-library.ts";
import {
  skillRepositoriesEn,
  skillRepositoriesJa,
  skillRepositoriesKo,
} from "./skill-repositories.ts";
import {
  skillRepositoryEn,
  skillRepositoryJa,
  skillRepositoryKo,
} from "./skill-repository.ts";
import {
  skillRepositorySkillsEn,
  skillRepositorySkillsJa,
  skillRepositorySkillsKo,
} from "./skill-repository-skills.ts";
import {
  skillRepositoryWaitEn,
  skillRepositoryWaitJa,
  skillRepositoryWaitKo,
} from "./skill-repository-wait.ts";
import { skillReviewEn, skillReviewJa, skillReviewKo } from "./skill-review.ts";
import {
  slackApprovalsEn,
  slackApprovalsJa,
  slackApprovalsKo,
} from "./slack-approvals.ts";
import { teamsEn, teamsJa, teamsKo } from "./teams.ts";
import { usageEn, usageJa, usageKo } from "./usage.ts";
import { usingAgentsEn, usingAgentsJa, usingAgentsKo } from "./using-agents.ts";
import {
  watchedWaitsEn,
  watchedWaitsJa,
  watchedWaitsKo,
} from "./watched-waits.ts";
import { workspaceEn, workspaceJa, workspaceKo } from "./workspace.ts";
import {
  workspaceGeneralEn,
  workspaceGeneralJa,
  workspaceGeneralKo,
} from "./workspace-general.ts";
import {
  workspaceMcpEn,
  workspaceMcpJa,
  workspaceMcpKo,
} from "./workspace-mcp.ts";
import {
  workspaceSlackSystemEn,
  workspaceSlackSystemJa,
  workspaceSlackSystemKo,
} from "./workspace-slack-system.ts";

const catalogs = { ko, ja, en } as const;
const variables = (text: string): string[] =>
  (text.match(/\{\w+\}/g) ?? []).sort();

describe("i18n", () => {
  test("session states have the same names on every console surface", () => {
    const states = [
      "queued",
      "running",
      "needs_input",
      "idle",
      "failed",
      "stopped",
    ] as const;
    for (const locale of LOCALES) {
      for (const state of states) {
        const label = catalogs[locale][`sessions.status.${state}`];
        expect(OPERATIONS_MESSAGES[locale].sessionCounts.status(state)).toBe(
          label,
        );
      }
    }
  });

  // A danger zone button shows the verb and is named after its row, so the
  // verb has to appear unbroken in the row title (label in name).
  test("every danger zone button's word is inside its row title", () => {
    const rows = [
      ["teams.delete", "workspace.delete"],
      ["agent.delete", "workspace.delete"],
      ["workspace.tokenDelete", "workspace.delete"],
      ["github.apps.removeRow", "github.apps.remove"],
      ["agentGitHub.disableRow", "agentGitHub.disableConfirm"],
      ["slack.deleteTitle", "workspace.delete"],
      ["slack.revokeTitle", "slack.revoke"],
      ["loginProviders.disableRow", "loginProviders.disable"],
      ["loginProviders.deleteRow", "loginProviders.delete"],
      ["skills.repos.remove.row", "skills.repos.remove.action"],
    ] as const;
    for (const locale of LOCALES) {
      for (const [title, button] of rows) {
        const name = catalogs[locale][title].replace("{name}", "werft-review");
        expect(name.toLocaleLowerCase(locale), `${locale} ${title}`).toContain(
          catalogs[locale][button].toLocaleLowerCase(locale),
        );
      }
    }
  });

  test("every model connection credential button's word is inside its accessible name", () => {
    for (const locale of LOCALES) {
      const catalog = catalogs[locale];
      for (const authKind of ["api_key", "bearer"] as const) {
        const kind = catalog[`settings.connections.authKind.${authKind}`];
        const label = catalog["settings.connections.changeCredentialFor"]
          .replace("{id}", "console-key")
          .replace("{kind}", kind);
        expect(label, `${locale} ${authKind}`).toContain(
          catalog["settings.connections.changeCredential"].replace(
            "{kind}",
            kind,
          ),
        );
      }
    }
  });

  // No engine gets the agent's name or description, and there is no setting
  // that turns it back on.
  test("name and description hints say the model does not see them", () => {
    const platformGuidance = {
      ko: "플랫폼 안내",
      ja: "プラットフォーム案内",
      en: "platform guidance",
    } as const;
    const notSeen = {
      ko: "모델에게는 전해지지 않습니다",
      ja: "モデルには渡されません",
      en: "the model does not see",
    } as const;
    for (const locale of LOCALES) {
      const catalog = catalogs[locale];
      for (const key of [
        "agent.card.identityHint",
        "agents.descriptionHint",
      ] as const) {
        expect(catalog[key]).not.toContain(platformGuidance[locale]);
        expect(catalog[key]).toContain(notSeen[locale]);
      }
    }
  });

  // An agent may have no repository, so a sentence that sends someone to a
  // repository file first names the agent's instructions or says "if".
  test("agent guidance names the instructions, and a repository only as a condition", () => {
    const words = {
      ko: {
        instructions: "에이전트 지침",
        ifRepository: /저장소를 (쓰는|연결)/,
      },
      en: {
        instructions: "agent instructions",
        ifRepository: /[Ii]f the agent works in|connect a repository/i,
      },
      ja: {
        instructions: "エージェントへの指示",
        ifRepository: /リポジトリを(使う|接続)/,
      },
    } as const;
    for (const locale of LOCALES) {
      const catalog = catalogs[locale];
      for (const key of [
        "agent.card.identityHint",
        "slack.judgments.knobs",
        "slack.judgments.noRepository",
      ] as const)
        expect(catalog[key].toLowerCase(), `${locale} ${key}`).toContain(
          words[locale].instructions.toLowerCase(),
        );
      for (const key of [
        "agent.instructions.intro",
        "slack.judgments.noRepository",
      ] as const) {
        const [before = "", after] = catalog[key].split("AGENTS.md");
        expect(after, `${locale} ${key}`).toBeDefined();
        expect(before, `${locale} ${key}`).toMatch(words[locale].ifRepository);
      }
    }
  });

  test("files a session made are named as result files, not by their folder", () => {
    for (const locale of LOCALES)
      for (const [key, text] of Object.entries(catalogs[locale]))
        expect(text, `${locale} ${key}`).not.toMatch(
          /out\/ ?(の)?(파일|files?|ファイル)/,
        );
  });

  test("every locale has exactly the Korean keys", () => {
    for (const locale of LOCALES) {
      expect(Object.keys(catalogs[locale]).sort()).toEqual(
        Object.keys(ko).sort(),
      );
    }
  });

  test("the screens an agent sends people to go by the names the console shows", () => {
    const shown = new Set<string>(Object.values(catalogs.en));
    const unknown = Object.values(AGENT_WHERE).flatMap(({ menu }) =>
      menu
        .split(" > ")
        .filter((name) => name !== "this agent" && !shown.has(name)),
    );
    expect(unknown).toEqual([]);
  });

  test("the system settings group and the guidance that names it read the same in each locale", () => {
    // A key-set comparison passes when every locale drops or misspells a
    // value together, so the words themselves are pinned.
    const group = {
      ko: "시스템 설정",
      en: "System",
      ja: "システム設定",
    };
    const row = {
      ko: "AI 모델",
      en: "AI models",
      ja: "AI モデル",
    };
    const guidance = {
      ko: "설정 > 시스템 설정 > AI 모델",
      en: "Settings > System > AI models",
      ja: "設定 > システム設定 > AI モデル",
    };
    for (const locale of LOCALES) {
      const catalog = catalogs[locale];
      expect(catalog["shell.group.system"]).toBe(group[locale]);
      expect(catalog["settings.connections.nav"]).toBe(row[locale]);
      expect(catalog["agentCard.connectionNone"]).toContain(guidance[locale]);
    }
  });

  test("the link-required error sends people to the sign-in methods, never to a password", () => {
    // The existing account may have no password, or password sign-in may be
    // closed to it.
    const password = { ko: /비밀번호/, en: /password/i, ja: /パスワード/ };
    for (const locale of LOCALES) {
      const catalog = catalogs[locale];
      const text = catalog["error.LOGIN_LINK_REQUIRED"];
      expect(text).toContain(
        `${catalog["nav.account"]} > ${catalog["nav.loginMethods"]}`,
      );
      expect([locale, password[locale].test(text)]).toEqual([locale, false]);
      // Someone who cannot sign in any way they had is told whom to ask.
      expect(text.toLowerCase()).toContain(catalog["role.admin"].toLowerCase());
    }
  });

  const ADMIN_ONLY_HINTS = [
    {
      name: "audit retention says the primary owner changes it, in every locale",
      key: "workspace.retentionFoot",
      ko: "30일보다 짧게 할 수 없고, 프라이머리 오너만 바꿀 수 있습니다.",
      en: "At least 30 days. Only the primary owner can change this.",
      ja: "最短 30 日です。変更できるのはプライマリーオーナーのみです。",
    },
    {
      name: "the webhook-failed hint for a member asks an admin, in every locale",
      key: "github.newApp.webhookFailedHintMember",
      ko: "GitHub에는 이 App을 만들 때의 webhook URL이 남아 있습니다. 설치는 이어갈 수 있습니다. 어드민에게 설정 > 연결·도구 > 앱 연동 > GitHub의 'GitHub 알림을 받는 주소'를 비웠다가 다시 저장해 달라고 하세요.",
      en: "GitHub keeps the webhook URL the App was made with. You can still install it. Ask an admin to clear and save again the address that receives GitHub events in Settings > Connections & tools > App integrations > GitHub.",
      ja: "GitHub には App を作成したときの webhook URL が残っています。インストールは続けられます。管理者に 設定 > 連携・ツール > アプリ連携 > GitHub の「GitHub の通知を受け取るアドレス」を空にしてからもう一度保存するよう依頼してください。",
    },
  ] as const;

  test("the admin-only hints are two rows", () => {
    expect(ADMIN_ONLY_HINTS).toHaveLength(2);
  });

  test.each(ADMIN_ONLY_HINTS)("$name", (hint) => {
    expect(ko[hint.key]).toBe(hint.ko);
    expect(en[hint.key]).toBe(hint.en);
    expect(ja[hint.key]).toBe(hint.ja);
  });

  test("ja names the workspace role apart from the agent administrator in one sentence", () => {
    expect(ja["slack.error.eventsUrl"]).not.toMatch(
      /(?<!ワークスペースの)管理者/,
    );
  });

  test("menu paths use one separator, '>', in every locale", () => {
    // The public docs write menu paths with ">"; a "›" here reads as a
    // different menu.
    const withChevron = LOCALES.flatMap((locale) =>
      Object.entries(catalogs[locale])
        .filter(([, value]) => String(value).includes("›"))
        .map(([key]) => `${locale}:${key}`),
    );
    expect(withChevron).toEqual([]);
  });

  // The page and its sidebar row are one name: an h1 that keeps the old word
  // beside a renamed row reads as another page.
  test.each([
    "networkAccess",
    "settings.connections",
    "ownerlessAgents",
    "integrations",
  ] as const)(
    "the %s page is titled with its sidebar row's name, in every locale",
    (page) => {
      for (const locale of LOCALES) {
        const catalog = catalogs[locale];
        expect([locale, catalog[`${page}.title`]]).toEqual([
          locale,
          catalog[`${page}.nav`],
        ]);
      }
    },
  );

  // Old row names that are also plain nouns: a model connection is what a
  // provider holds, and an agent can have no admin. They are old only where
  // they name the row, so the keys below, which use them as nouns, stay.
  const OLD_MENU_WORDS = {
    ko: [/모델 연결/, /관리자 없는 에이전트/],
    en: [],
    ja: [/モデル接続/, /管理者のいないエージェント/],
  } as const;
  const MENU_WORDS_AS_NOUNS = new Set([
    "slack.settingsUnavailable.body",
    "home.checklist.agentHint",
    "agents.flow.jobIntro",
    "agent.created",
    "agentCard.connection",
    "agentCard.connectionNone",
    "agent.settingsHistory.field.connection",
    "agent.settingsHistory.field.providerKind",
    "agent.settingsHistory.field.providerEndpoint",
    "agent.ready.settingsTodo",
    "agent.newSession.blocked.connection",
    "settings.connections.empty",
    "settingsTransfer.in.connections",
    "settingsTransfer.in.asWritten.hint",
    "settingsTransfer.out.secrets.hint",
    "settingsTransfer.kind.connection",
    "home.setup.connection",
    "home.setup.models",
    "home.todo.keyRefused",
    "home.todo.modelsRefused",
    "session.blocked.catalogMismatch",
    "session.settings.unapplied.connectionMissing",
    "session.event.error.modelConnectionRemoved",
    "session.event.modelFailed.refused",
    "dm.notStarted.connection",
    "agent.routines.run.reason.provider_refused",
    "waits.stuck.connection",
    "waits.next.connection",
    "agent.followUps.reason.provider_refused",
    "agent.conversations.detail.providerRefused",
    "workspace.webFetchHint",
    "networkAccess.error.credential_route_host",
    "networkAccess.notice.credentialRoute",
    "decisionModel.add",
    "error.CATALOG_MISMATCH",
    "error.RELEASE_SPEC_UNAVAILABLE",
    "permission.agent.ownerless.manage",
    "ownerlessAgents.empty",
    "error.LAST_AGENT_ADMIN",
  ]);

  test("no message names a settings menu by its old name", () => {
    for (const locale of LOCALES) {
      const stale = Object.entries(catalogs[locale])
        .filter(
          ([key, text]) =>
            OLD_MENU_NAMES[locale].some((old) => old.test(String(text))) ||
            (!MENU_WORDS_AS_NOUNS.has(key) &&
              OLD_MENU_WORDS[locale].some((old) => old.test(String(text)))),
        )
        .map(([key]) => key);
      expect([locale, stale]).toEqual([locale, []]);
    }
  });

  // What the catalog wrote before the rename, one per name in OLD_MENU_NAMES
  // and one per half or row of a name that joins several, so dropping or
  // narrowing one turns this red even when no message says it today.
  test.each([
    ["ko", "설정 > 에이전트 연결 > MCP 서버"],
    ["ko", "연동 > GitHub로"],
    ["ko", "워크스페이스 설정 > 연동"],
    ["ko", "연동"],
    ["ko", "워크스페이스 설정 > 모델 연결"],
    [
      "ko",
      "관리자가 설정의 모델 연결에서 그 모델을 다시 켠 뒤 메시지를 보내세요.",
    ],
    ["ko", "설정의 연동에서 다시 시작하세요"],
    ["ko", "설정의 연동으로 가세요"],
    [
      "ko",
      "이 에이전트가 자격 증명 없이 닿을 수 있는 주소입니다. 워크스페이스 관리자가 설정의 허용 주소에서 바꿉니다.",
    ],
    ["ko", "설정 > 실행 환경 > 패키지"],
    ["ko", "설정 > 실행 환경"],
    ["ko", "실행 환경 > 패키지"],
    ["ko", "본인의 API key는 콘솔의 모델 연결 화면에서 넣는다."],
    ["ko", "모델 연결 화면으로 가세요"],
    ["ko", "설정 > 워크스페이스 > 앱 연동 > GitHub에서 등록한다."],
    ["ko", "설정 > 워크스페이스 > 모델 프로바이더"],
    ["ko", "설정 > 워크스페이스 > MCP 서버"],
    ["ko", "설정 > 워크스페이스 > 외부 접속 주소"],
    ["ko", "설정 > 워크스페이스 > 스킬 라이브러리"],
    ["ko", "설정 > 워크스페이스 > 패키지"],
    ["ko", "설정 > 워크스페이스 > 안 쓰는 세션 정리"],
    ["ko", "워크스페이스 > 안 쓰는 세션 정리에서 끕니다."],
    ["ko", "워크스페이스 > 안 쓰는 세션 정리 화면에서 끕니다."],
    ["ko", "설정 › 워크스페이스 › 실행 설정"],
    ["ko", "설정 > 연결·도구 > 모델 프로바이더"],
    ["ko", "설정 > 연결·도구 > 외부 접속 주소"],
    ["ko", "설정 > 연결·도구 > 패키지"],
    ["ko", "조직 관리 키"],
    ["ko", "개인 설정 > API 키"],
    ["ko", "실효 권한"],
    ["en", "Settings > Agent connections > MCP servers"],
    ["en", "Back to Integrations > GitHub"],
    ["en", "Model connections"],
    ["en", "Agents without admins"],
    [
      "en",
      "The addresses this agent may reach without a credential. Workspace admins change them under Allowed addresses in settings.",
    ],
    ["en", "Settings > Runtime > Packages: what the worker images can run"],
    ["en", "Pick the images under Settings > Runtime."],
    ["en", "Console > Runtime > Packages"],
    ["en", "Settings > Workspace > App integrations > Slack"],
    ["en", "Settings > Workspace > Model providers"],
    ["en", "Settings > Workspace > MCP servers"],
    ["en", "Settings > Workspace > External addresses"],
    ["en", "Settings > Workspace > Skill library"],
    ["en", "Settings > Workspace > Packages"],
    ["en", "Settings > Workspace > Unused session cleanup"],
    ["en", "Workspace > Unused session cleanup turns it off."],
    ["en", "Workspace > Packages lists the worker images."],
    ["en", "Workspace > Packages lists every worker image."],
    ["en", "Settings › Workspace › Execution settings"],
    ["en", "Settings > Connections & tools > Model providers"],
    ["en", "Settings > Connections & tools > External addresses"],
    ["en", "Settings > Connections & tools > Packages"],
    ["en", "Organization admin keys"],
    ["en", "Personal settings > API keys"],
    ["ja", "設定 > エージェント接続 > MCP サーバー"],
    ["ja", "連携 > GitHub に戻る"],
    ["ja", "ワークスペース設定 > 連携"],
    ["ja", "ワークスペース設定 > モデル接続"],
    ["ja", "管理者が設定のモデル接続で、そのモデルをオンにします。"],
    ["ja", "設定のモデル接続でキーを入れます。"],
    ["ja", "設定の「連携」からやり直してください"],
    ["ja", "「連携」を開く"],
    [
      "ja",
      "このエージェントが認証情報なしで接続できるアドレスです。ワークスペースの管理者が設定の「許可するアドレス」で変更します。",
    ],
    ["ja", "設定 > 実行環境 > パッケージ"],
    ["ja", "設定 > 実行環境"],
    ["ja", "実行環境 > パッケージ"],
    ["ja", "コンソールのモデル接続画面でキーを入れます。"],
    ["ja", "モデル接続画面"],
    ["ja", "モデル接続の画面でキーを入れます。"],
    ["ja", "設定 > ワークスペース > アプリ連携 > GitHub"],
    ["ja", "設定 > ワークスペース > モデルプロバイダー"],
    ["ja", "設定 > ワークスペース > MCP サーバー"],
    ["ja", "設定 > ワークスペース > 外部接続先"],
    ["ja", "設定 > ワークスペース > スキルライブラリ"],
    ["ja", "設定 > ワークスペース > パッケージ"],
    ["ja", "設定 > ワークスペース > 使われていないセッションの整理"],
    ["ja", "ワークスペース > 使われていないセッションの整理でオフにします。"],
    [
      "ja",
      "ワークスペース > 使われていないセッションの整理 画面でオフにします。",
    ],
    ["ja", "設定 › ワークスペース › 実行の設定"],
    ["ja", "設定 > 接続・ツール > モデルプロバイダー"],
    ["ja", "組織管理キー"],
    ["ja", "個人設定 > API キー"],
    ["ko", "작업 중"],
    ["en", "Working"],
    ["ja", "作業中"],
    ["ko", "멤버"],
    ["ko", "멤버로 바꾸기"],
    ["ko", "비공개 채널을 끕니다. 워크스페이스 멤버 누구나 봅니다."],
  ] as const)("the old names catch the %s path %p", (locale, old) => {
    const caught = OLD_MENU_NAMES[locale].filter((pattern) =>
      pattern.test(old),
    );
    expect(caught).toHaveLength(1);
  });

  test("the old names skip a sentence about bun workspace members", () => {
    const sentence = "Workspace > Packages lists every bun workspace member.";
    expect(
      OLD_MENU_NAMES.en.filter((pattern) => pattern.test(sentence)),
    ).toEqual([]);
  });

  // The old running name and the old member word are bare words, so each
  // exception and each word boundary has a sentence that must pass and a name
  // that must not.
  test.each([
    ["ko", "작업 중 답글의 판단 기다림"],
    ["en", "Working through earlier requests."],
    ["en", "Working tree changed"],
    ["en", "Working on it"],
    ["en", "isWorking"],
    ["en", "WorkingDir"],
    ["ja", "作業中のターンが途切れました。"],
    ["ja", "作業中の返信の判定待ち"],
    ["ja", "作業中のスレッドへの返信"],
    ["ko", "비공개 채널의 지금 멤버"],
    ["ko", "비활성 멤버십"],
    ["ko", "/users-and-keys#5-멤버-내보내기와-인수"],
  ] as const)("the old names skip the %s sentence %p", (locale, text) => {
    expect(
      OLD_MENU_NAMES[locale].filter((pattern) => pattern.test(text)),
    ).toEqual([]);
  });

  test.each([
    ["ko", "모델 연결"],
    ["ko", "관리자 없는 에이전트"],
    ["ja", "モデル接続"],
    ["ja", "管理者のいないエージェント"],
  ] as const)("the old words catch the %s word %p", (locale, old) => {
    const caught = OLD_MENU_WORDS[locale].filter((pattern) =>
      pattern.test(old),
    );
    expect(caught).toHaveLength(1);
  });

  // The button on the home checklist is the providers page's name; as a bare
  // "모델 연결" it passes the word check above only where a key is allowed.
  test("the home checklist button to the model providers page reads the page's name", () => {
    for (const locale of LOCALES) {
      expect([locale, catalogs[locale]["home.setup.toConnections"]]).toEqual([
        locale,
        catalogs[locale]["settings.connections.nav"],
      ]);
    }
  });

  test("Korean copy spells pause one way, 일시 정지, as the glossary does", () => {
    const korean = [
      ...Object.values(ko),
      ...Object.values(statusKo),
      ...Object.values(RECEIPT_OPERATION_LABEL),
      ...Object.values(ERROR_GUIDANCE),
    ].map(String);
    // 일시중지 and 일시 중지 are other words for the same pause; only one
    // plain space between 일시 and 정지 is the glossary's.
    const otherSpelling = /일시(?! 정지)\s*[정중]지/;
    expect(
      ["일시정지", "일시중지", "일시 중지", "일시  정지", "일시 정지"].filter(
        (text) => !otherSpelling.test(text),
      ),
    ).toEqual([]);
    expect(
      ["일시 정지", "일시 정지됨", "일시적", "정지"].filter((text) =>
        otherSpelling.test(text),
      ),
    ).toEqual([]);
    expect(korean.filter((text) => otherSpelling.test(text))).toEqual([]);
  });

  test("English calls a one-to-one conversation by that name alone", () => {
    const personal = /\bpersonal (conversation|chat)s?\b/i;
    expect(catalogs.en["roster.openChatOff"]).toBe(
      "This agent does not take one-to-one conversations.",
    );
    expect(
      Object.values(catalogs.en).filter((text) => personal.test(String(text))),
    ).toEqual([]);
  });

  test("roles and save points go by one name in Korean and Japanese", () => {
    const old =
      /주 소유자|팀원|(비상|워크스페이스|서버) 관리자|체크포인트|Primary Owner|プライマリオーナー/;
    const said = [
      ko,
      ja,
      statusKo,
      RECEIPT_OPERATION_LABEL,
      ERROR_GUIDANCE,
    ].flatMap((catalog) => Object.values(catalog).map(String));
    expect(said.filter((text) => old.test(text))).toEqual([]);
  });

  test("no message sends people to the Release tab to make or turn on a release", () => {
    // A save makes the release now; the tab only lists them and rolls back.
    const pointsAtTab: Record<(typeof LOCALES)[number], RegExp> = {
      ko: /릴리스 탭에서/,
      en: /(on|in) the Release tab/i,
      ja: /リリースタブ|「リリース」タブ/,
    };
    for (const locale of LOCALES) {
      for (const [key, text] of Object.entries(catalogs[locale])) {
        if (key === "agent.tabs.toHistory") continue;
        expect([locale, key, pointsAtTab[locale].test(text)]).toEqual([
          locale,
          key,
          false,
        ]);
      }
    }
  });

  test("settings changes are written in every locale", () => {
    const keys = [
      "agent.settingsHistory.changesFirst",
      "agent.settingsHistory.changesNone",
      "agent.settingsHistory.changesSummary",
      "agent.settingsHistory.changesTitle",
      "agent.settingsHistory.changesAgainst",
      "agent.settingsHistory.byUnknown",
      ...[
        "repositories",
        "model",
        "instructions",
        "tools",
        "settings",
        "secrets",
      ].map((area) => `agent.settingsHistory.area.${area}`),
      "agent.settingsHistory.absent.workspaceRepositories",
      "agent.settingsHistory.changed",
      "agent.settingsHistory.secretsHidden",
    ];
    for (const locale of LOCALES) {
      const catalog = catalogs[locale] as Record<string, string | undefined>;
      for (const key of keys)
        expect([key, catalog[key]?.trim()]).toEqual([
          key,
          expect.stringMatching(/./),
        ]);
    }
  });

  test("every message is written and keeps the Korean variables", () => {
    // English names the person again, where "them" could be either of two.
    const again: Record<string, string[]> = {
      "en shell.adminsAdded.role_change": ["{by}"],
      "en shell.adminsAdded.you_by_role_change": ["{by}"],
    };
    for (const locale of LOCALES) {
      for (const [key, text] of Object.entries(ko)) {
        const translated = catalogs[locale][key as keyof typeof ko];
        expect(translated.trim()).not.toBe("");
        expect(variables(translated)).toEqual(
          [...variables(text), ...(again[`${locale} ${key}`] ?? [])].sort(),
        );
      }
    }
    expect(
      translate("en", "shell.adminsAdded.you_by_role_change", {
        by: "Park",
        when: "Dec 27",
      }),
    ).toBe(
      "Park made you an admin on Dec 27. If you didn't expect this, ask Park or another admin.",
    );
  });

  test("English sentences are set apart by a space", () => {
    expect(
      Object.values(catalogs.en).filter((text) =>
        /[a-z)}]\.[A-Z][a-z]* /.test(text),
      ),
    ).toEqual([]);
  });

  test("MCP refusals keep the http exception and every url_invalid cause in every locale", () => {
    const expected = {
      ko: {
        all: workspaceMcpKo,
        http: "(http는 사설 주소로만 풀리는 서버만 됩니다)",
        insecure: "사설 주소로만 풀리는 호스트",
        invalid:
          "URL이 올바르지 않습니다. URL 형식이어야 하고, 계정 정보(user@)나 #이 없어야 하며, https 주소는 IP 주소가 아닌 호스트 이름이어야 합니다.",
      },
      en: {
        all: workspaceMcpEn,
        http: "(http works only for a server that resolves to private addresses alone)",
        insecure: "a host that resolves to private addresses alone",
        invalid:
          "That is not a valid URL. It must be a URL with no credentials (user@) and no #, and an https address must use a host name, not an IP address.",
      },
      ja: {
        all: workspaceMcpJa,
        http: "（http はプライベートアドレスにだけ解決されるサーバーに限られます）",
        insecure: "プライベートアドレスにだけ解決されるホスト",
        invalid:
          "URL が正しくありません。URL の形式で、認証情報（user@）や # を含まず、https のアドレスは IP アドレスではなくホスト名である必要があります。",
      },
    };
    for (const { all, http, insecure, invalid } of Object.values(expected)) {
      const text = (reason: string) =>
        all[`workspaceMcp.error.${reason}` as keyof typeof all];
      expect(text("endpoint_not_allowed")).toContain(http);
      expect(text("url_insecure")).toContain(insecure);
      expect(text("url_invalid")).toBe(invalid);
    }
  });

  test("each language is named in its own words", () => {
    expect(LOCALE_NAMES).toEqual({ ko: "한국어", ja: "日本語", en: "English" });
  });

  // A key in two area files would silently win by spread order.
  test("no key is defined in two area files", () => {
    const count = (areas: object[]) =>
      areas.reduce((sum, area) => sum + Object.keys(area).length, 0);
    const areas = {
      ko: [
        slackKo,
        characterKo,
        commonKo,
        conversationRuntimesKo,
        shellKo,
        authKo,
        homeKo,
        hiddenConversationsKo,
        inboxKo,
        managingTeamChangeKo,
        membersKo,
        monitoringKo,
        teamsKo,
        agentListKo,
        agentNewKo,
        agentSettingsKo,
        agentSettingsHistoryKo,
        agentPackagesKo,
        settingsTransferKo,
        agentDockerKo,
        agentIsolationKo,
        agentOverviewKo,
        agentAdminsKo,
        agentBudgetKo,
        agentBudgetsKo,
        budgetZeroKo,
        permissionsKo,
        agentUsageKo,
        modelsKo,
        sessionsKo,
        sessionCarryKo,
        sessionListKo,
        flowKo,
        linkedKo,
        personalMcpKo,
        loginMethodsKo,
        loginProvidersKo,
        loginSessionsKo,
        dmKo,
        rosterKo,
        executionLimitsKo,
        slackApprovalsKo,
        auditExportKo,
        auditLogKo,
        auditViewKo,
        outputsKo,
        sessionTaskKo,
        agentEmergencyStopKo,
        sessionCleanupsKo,
        runtimePackagesKo,
        apiKeysKo,
        workspaceKo,
        workspaceSlackSystemKo,
        workspaceGeneralKo,
        workspaceMcpKo,
        networkAccessKo,
        skillLibraryKo,
        skillRepositoriesKo,
        skillRepositoryKo,
        skillRepositorySkillsKo,
        skillReviewKo,
        agentSkillsKo,
        agentSlackKo,
        sharedChannelsKo,
        skillRepositoryWaitKo,
        githubKo,
        githubDeliveriesKo,
        githubUserLinkKo,
        googleDriveKo,
        agentGitHubKo,
        agentInstructionsKo,
        agentAccessKo,
        agentConversationsKo,
        agentFollowUpsKo,
        watchedWaitsKo,
        agentProposalsKo,
        agentRoutinesKo,
        agentMemoryKo,
        memoryAccessKo,
        usageKo,
        usingAgentsKo,
        achievementsKo,
        achievementRulesKo,
        preferencesKo,
        errorsKo,
        formsKo,
        secretsKo,
        settingsKo,
      ],
      ja: [
        slackJa,
        characterJa,
        commonJa,
        conversationRuntimesJa,
        shellJa,
        authJa,
        homeJa,
        hiddenConversationsJa,
        inboxJa,
        managingTeamChangeJa,
        membersJa,
        monitoringJa,
        teamsJa,
        agentListJa,
        agentNewJa,
        agentSettingsJa,
        agentSettingsHistoryJa,
        agentPackagesJa,
        settingsTransferJa,
        agentDockerJa,
        agentIsolationJa,
        agentOverviewJa,
        agentAdminsJa,
        agentBudgetJa,
        agentBudgetsJa,
        budgetZeroJa,
        permissionsJa,
        agentUsageJa,
        modelsJa,
        sessionsJa,
        sessionCarryJa,
        sessionListJa,
        flowJa,
        linkedJa,
        personalMcpJa,
        loginMethodsJa,
        loginProvidersJa,
        loginSessionsJa,
        dmJa,
        rosterJa,
        executionLimitsJa,
        slackApprovalsJa,
        auditExportJa,
        auditLogJa,
        auditViewJa,
        outputsJa,
        sessionTaskJa,
        agentEmergencyStopJa,
        sessionCleanupsJa,
        runtimePackagesJa,
        apiKeysJa,
        workspaceJa,
        workspaceSlackSystemJa,
        workspaceGeneralJa,
        workspaceMcpJa,
        networkAccessJa,
        skillLibraryJa,
        skillRepositoriesJa,
        skillRepositoryJa,
        skillRepositorySkillsJa,
        skillReviewJa,
        agentSkillsJa,
        agentSlackJa,
        sharedChannelsJa,
        skillRepositoryWaitJa,
        githubJa,
        githubDeliveriesJa,
        githubUserLinkJa,
        googleDriveJa,
        agentGitHubJa,
        agentInstructionsJa,
        agentAccessJa,
        agentConversationsJa,
        agentFollowUpsJa,
        watchedWaitsJa,
        agentProposalsJa,
        agentRoutinesJa,
        agentMemoryJa,
        memoryAccessJa,
        usageJa,
        usingAgentsJa,
        achievementsJa,
        achievementRulesJa,
        preferencesJa,
        errorsJa,
        formsJa,
        secretsJa,
        settingsJa,
      ],
      en: [
        slackEn,
        characterEn,
        commonEn,
        conversationRuntimesEn,
        shellEn,
        authEn,
        homeEn,
        hiddenConversationsEn,
        inboxEn,
        managingTeamChangeEn,
        membersEn,
        monitoringEn,
        teamsEn,
        agentListEn,
        agentNewEn,
        agentSettingsEn,
        agentSettingsHistoryEn,
        agentPackagesEn,
        settingsTransferEn,
        agentDockerEn,
        agentIsolationEn,
        agentOverviewEn,
        agentAdminsEn,
        agentBudgetEn,
        agentBudgetsEn,
        budgetZeroEn,
        permissionsEn,
        agentUsageEn,
        modelsEn,
        sessionsEn,
        sessionCarryEn,
        sessionListEn,
        flowEn,
        linkedEn,
        personalMcpEn,
        loginMethodsEn,
        loginProvidersEn,
        loginSessionsEn,
        dmEn,
        rosterEn,
        executionLimitsEn,
        slackApprovalsEn,
        auditExportEn,
        auditLogEn,
        auditViewEn,
        outputsEn,
        sessionTaskEn,
        agentEmergencyStopEn,
        sessionCleanupsEn,
        runtimePackagesEn,
        apiKeysEn,
        workspaceEn,
        workspaceSlackSystemEn,
        workspaceGeneralEn,
        workspaceMcpEn,
        networkAccessEn,
        skillLibraryEn,
        skillRepositoriesEn,
        skillRepositoryEn,
        skillRepositorySkillsEn,
        skillReviewEn,
        agentSkillsEn,
        agentSlackEn,
        sharedChannelsEn,
        skillRepositoryWaitEn,
        githubEn,
        githubDeliveriesEn,
        githubUserLinkEn,
        googleDriveEn,
        agentGitHubEn,
        agentInstructionsEn,
        agentAccessEn,
        agentConversationsEn,
        agentFollowUpsEn,
        watchedWaitsEn,
        agentProposalsEn,
        agentRoutinesEn,
        agentMemoryEn,
        memoryAccessEn,
        usageEn,
        usingAgentsEn,
        achievementsEn,
        achievementRulesEn,
        preferencesEn,
        errorsEn,
        formsEn,
        secretsEn,
        settingsEn,
      ],
    };
    for (const locale of LOCALES) {
      expect(count(areas[locale])).toBe(Object.keys(catalogs[locale]).length);
    }
  });

  test("keys follow <area>.<element>", () => {
    for (const key of Object.keys(ko)) {
      // Ends in a package's own name, which holds digits, dots and hyphens.
      if (key.startsWith("runtimePackages.use.")) continue;
      // Ends in the contract's reason code, and one holds a digit.
      if (key.startsWith("isolationChecks.gate.")) continue;
      expect(key).toMatch(/^[a-z][A-Za-z]*(\.[a-zA-Z_][A-Za-z_]*)+$/);
    }
  });

  test("variables are filled; an unknown one is left as written", () => {
    expect(translate("ko", "bootstrap.passwordHint", { min: 12 })).toBe(
      "12자 이상",
    );
    expect(translate("ja", "bootstrap.passwordHint", { min: 12 })).toBe(
      "12文字以上",
    );
    expect(translate("en", "bootstrap.passwordHint")).toBe(
      "At least {min} characters",
    );
  });

  test("an error code without its own words falls back to the neutral one", () => {
    expect(errorKey("RATE_LIMITED")).toBe("error.RATE_LIMITED");
    expect(errorKey("NOT_A_SERVER_CODE")).toBe("error.UNKNOWN");
    expect(errorKey("__proto__")).toBe("error.UNKNOWN");
  });

  test("every API error code reads as the guidance table says, in every locale", () => {
    for (const locale of LOCALES) {
      const guidance = ERROR_GUIDANCE_BY_LOCALE[locale];
      for (const code of Object.keys(guidance) as ApiErrorCode[]) {
        expect([locale, translate(locale, errorKey(code))]).toEqual([
          locale,
          guidance[code],
        ]);
      }
    }
  });

  describe("initial locale", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const storage = new Map<string, string>();
    const setEnvironment = (
      languages: readonly string[],
      stored?: string,
      storageThrows = false,
    ) => {
      storage.clear();
      if (stored) storage.set(LOCALE_STORAGE_KEY, stored);
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: { language: languages[0] ?? "", languages },
      });
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          getItem: (key: string) => {
            if (storageThrows) throw new Error("SecurityError");
            return storage.get(key) ?? null;
          },
        },
      });
    };
    afterEach(() => {
      if (original) Object.defineProperty(globalThis, "navigator", original);
      Reflect.deleteProperty(globalThis, "localStorage");
    });

    test("the first browser language the console speaks", () => {
      setEnvironment(["ko-KR"]);
      expect(initialLocale()).toBe("ko");
      setEnvironment(["ja-JP"]);
      expect(initialLocale()).toBe("ja");
      setEnvironment(["en-US"]);
      expect(initialLocale()).toBe("en");
      setEnvironment(["fr-FR", "ja", "en-US"]);
      expect(initialLocale()).toBe("ja");
    });

    test("English when no browser language is spoken here", () => {
      setEnvironment(["fr-FR", "de"]);
      expect(initialLocale()).toBe("en");
      setEnvironment([]);
      expect(initialLocale()).toBe("en");
    });

    test("a stored choice wins over the browser", () => {
      setEnvironment(["en-US"], "ja");
      expect(initialLocale()).toBe("ja");
      setEnvironment(["ko-KR"], "fr");
      expect(initialLocale()).toBe("ko");
    });

    test("blocked storage still falls back to the browser", () => {
      setEnvironment(["ja-JP"], "ko", true);
      expect(initialLocale()).toBe("ja");
    });
  });
});

describe("no profile in copy", () => {
  // No screen names a profile.
  const PROFILE = /프로필|profile|プロファイル/i;
  test.each(LOCALES.map((locale) => [locale] as const))(
    "%s copy never names a profile",
    (locale) => {
      const hits = Object.entries(catalogs[locale]).filter(([, text]) =>
        PROFILE.test(String(text)),
      );
      expect(hits.map(([key]) => key)).toEqual([]);
    },
  );

  // Merging starts off on the agent and the workspace caps it; the hint must
  // say where the cap is and must not claim there is no merge at all.
  test.each([
    ["ko", agentGitHubKo, /앱 연동 > GitHub/, /병합.*꺼진 채로 시작하고/],
    ["en", agentGitHubEn, /App integrations > GitHub/, /Merging.*start off/],
    ["ja", agentGitHubJa, /アプリ連携 > GitHub/, /マージ.*オフで始まり/],
  ] as const)(
    "%s agent GitHub hint says merging starts off and where the workspace allows it",
    (_locale, table, where, allowed) => {
      const hint = table["agentGitHub.permissionsHint"];
      expect(hint).toMatch(where);
      expect(hint).toMatch(allowed);
      expect(hint).not.toMatch(
        /merge 권한은 없습니다|no merge permission|merge の権限はありません/i,
      );
    },
  );

  // The three hints name the workspace menu at one depth in every locale; en
  // once ran the full path while ko and ja ran the short one.
  test.each([
    ["ko", agentGitHubKo, "앱 연동 > GitHub", "설정 >"],
    ["en", agentGitHubEn, "App integrations > GitHub", "Settings >"],
    ["ja", agentGitHubJa, "アプリ連携 > GitHub", "設定 >"],
  ] as const)(
    "%s agent GitHub hints name the workspace menu at the same depth",
    (_locale, table, where, fullPathStart) => {
      for (const key of [
        "agentGitHub.permissionsHint",
        "agentGitHub.featureReason.over_workspace_ceiling",
        "agentGitHub.ceilingNote",
      ] as const) {
        expect(table[key]).toContain(where);
        expect(table[key]).not.toContain(fullPathStart);
      }
    },
  );

  // The send and approve buttons say what the personal chat says after ten
  // seconds in line, minus its promise to answer, which a button has not made.
  test.each([
    ["ko", sessionsKo, dmKo],
    ["en", sessionsEn, dmEn],
    ["ja", sessionsJa, dmJa],
  ] as const)(
    "%s button wait line is the first sentence of the chat's queued line",
    (_locale, sessions, dm) => {
      expect(
        dm["dm.wait.queued"].startsWith(sessions["session.wait.queued"]),
      ).toBe(true);
    },
  );
});
