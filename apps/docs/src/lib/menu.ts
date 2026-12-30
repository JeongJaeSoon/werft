import type { Locale } from "./i18n";

/**
 * The sidebar. Pages are paths under `content/docs` without language; "" is the
 * home page, a folder path stands for the generated reference, and an `url`
 * entry is a sibling site on the same origin. A title exists once per language,
 * so the three sidebars cannot differ in structure.
 */
export type MenuEntry = string | { name: string; url: string } | MenuGroup;

export interface MenuGroup {
  title: Record<Locale, string>;
  pages: MenuEntry[];
}

const selfHosted = (...pages: string[]) =>
  pages.map((page) => `run-server/self-hosting${page && `/${page}`}`);

export const guides: MenuEntry[] = [
  "",
  {
    title: {
      ko: "에이전트 쓰기 (일을 맡기는 멤버)",
      en: "Using agents (members who hand over work)",
      ja: "エージェントを使う（仕事を任せるメンバー）",
    },
    pages: [
      "integrations/slack-use",
      "agents/dm",
      "agents/assistant",
      "agents/what-agents-can-do",
      "sessions/start",
      "sessions/waiting-and-resume",
    ],
  },
  {
    title: {
      ko: "스스로 일하는 에이전트",
      en: "Agents that work on their own",
      ja: "自分で働くエージェント",
    },
    pages: [
      "autonomy/overview",
      "autonomy/routines",
      "autonomy/proposals",
      "autonomy/waiting-and-handoffs",
      "agents/memory",
    ],
  },
  {
    title: {
      ko: "에이전트 만들고 관리하기 (에이전트 관리자)",
      en: "Building and managing agents (agent managers)",
      ja: "エージェントの作成と管理（エージェント管理者）",
    },
    pages: [
      "getting-started/first-agent",
      "agents/create",
      "agents/instructions-and-roles",
      "agents/managers",
      "agents/skills",
      "agents/mcp-servers",
      "agents/permissions",
      "agents/access-by-place",
      "agents/network-access",
      "agents/web-reading",
      "agents/secrets",
    ],
  },
  {
    title: {
      ko: "코드 작업 (코드를 다루지 않으면 건너뜁니다)",
      en: "Code work (skip if you do not work with code)",
      ja: "コードの作業（コードを扱わない場合は飛ばします）",
    },
    pages: [
      "integrations/github",
      "approvals/request",
      "sessions/repository-config",
    ],
  },
  {
    title: {
      ko: "회사 관리 (오너)",
      en: "Company administration (owners)",
      ja: "会社の管理（オーナー）",
    },
    pages: [
      "members",
      "roles-and-permissions",
      "integrations/slack",
      "integrations/slack-data",
      "integrations/google-drive",
      "usage-and-limits",
      "achievements",
      "audit",
    ],
  },
  {
    title: {
      ko: "개발자 (HTTP API)",
      en: "Developers (HTTP API)",
      ja: "開発者（HTTP API）",
    },
    pages: [
      "getting-started/quickstart",
      "run-server/dev-server",
      "reference",
      "reference/api-guide",
      "messages/send",
      "messages/streaming",
      "sessions/lifecycle",
      "sessions/close",
      "api-keys",
      "ui/package",
      "reference/http-api",
      { name: "HTTP API (Scalar)", url: "/api/" },
    ],
  },
];

export const selfHosting: MenuGroup = {
  title: {
    ko: "셀프 호스팅 (설치하고 운영하는 사람)",
    en: "Self-hosting (for those who install and run it)",
    ja: "セルフホスト（設置して運用する人）",
  },
  pages: [
    {
      title: { ko: "시작", en: "Get started", ja: "はじめに" },
      pages: selfHosted("", "first-install", "try-locally"),
    },
    {
      title: { ko: "설치", en: "Install", ja: "設置" },
      pages: selfHosted(
        "prepare-storage",
        "single-server",
        "kubernetes",
        "access",
        "users-and-keys",
        "sso",
        "model-connections",
        "build-images",
        "after-install",
      ),
    },
    {
      title: { ko: "운영", en: "Operations", ja: "運用" },
      pages: selfHosted(
        "upgrade-compose",
        "upgrade-kubernetes",
        "backup-and-restore",
        "capacity",
        "docker-host-maintenance",
        "stop-and-remove",
      ),
    },
    {
      title: {
        ko: "상태 보기와 문제 해결",
        en: "Monitoring and troubleshooting",
        ja: "状態の確認と問題の解決",
      },
      pages: selfHosted(
        "observability",
        "collect-metrics",
        "diagnose-database",
        "recover",
        "incident-response",
      ),
    },
    {
      title: {
        ko: "보안과 데이터",
        en: "Security and data",
        ja: "セキュリティとデータ",
      },
      pages: selfHosted(
        "explanation/isolation",
        "explanation/outbound-traffic",
        "data-locations",
      ),
    },
    {
      title: { ko: "레퍼런스", en: "Reference", ja: "リファレンス" },
      pages: selfHosted(
        "reference/configuration",
        "reference/storage",
        "reference/metrics",
        "reference/database",
        "reference/packages",
        "reference/sso-providers",
      ),
    },
  ],
};
