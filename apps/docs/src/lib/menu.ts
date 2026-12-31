import type { Locale } from "./i18n";

/**
 * The sidebar: five sections, one for each reason to come (the home page's five
 * cards), and in each the groups of what that reader does. Pages are paths
 * under `content/docs` without language; "" is the home page, a folder path
 * stands for the generated reference, and an `url` entry is a sibling site on
 * the same origin. A title exists once per language, so the three sidebars
 * cannot differ in structure.
 */
export type MenuEntry = string | { name: string; url: string };

export interface MenuGroup {
  title: Record<Locale, string>;
  pages: MenuEntry[];
}

export type SectionId = "use" | "build" | "company" | "api" | "host";

export interface MenuSection {
  id: SectionId;
  title: Record<Locale, string>;
  groups: MenuGroup[];
}

const selfHosted = (...pages: string[]) =>
  pages.map((page) => `run-server/self-hosting${page && `/${page}`}`);

const START = { ko: "시작하기", en: "Get started", ja: "はじめに" };
const REFERENCE = { ko: "레퍼런스", en: "Reference", ja: "リファレンス" };

export const sections: MenuSection[] = [
  {
    id: "use",
    title: { ko: "에이전트 쓰기", en: "Use agents", ja: "エージェントを使う" },
    groups: [
      {
        title: START,
        pages: ["agents/what-agents-can-do", "my-account"],
      },
      {
        title: { ko: "대화하기", en: "Chat", ja: "会話する" },
        pages: ["integrations/slack-use", "agents/dm", "agents/assistant"],
      },
      {
        title: { ko: "일 맡기기", en: "Hand over work", ja: "仕事を任せる" },
        pages: [
          "sessions/start",
          "sessions/waiting-and-resume",
          "integrations/github-work",
        ],
      },
      {
        title: {
          ko: "스스로 일하는 에이전트",
          en: "Autonomous agents",
          ja: "自分で働くエージェント",
        },
        pages: [
          "autonomy/overview",
          "autonomy/routines",
          "autonomy/proposals",
          "autonomy/waiting-and-handoffs",
        ],
      },
    ],
  },
  {
    id: "build",
    title: {
      ko: "에이전트 만들고 관리하기",
      en: "Build and manage agents",
      ja: "エージェントの作成と管理",
    },
    groups: [
      { title: START, pages: ["getting-started/first-agent", "agents/create"] },
      {
        title: {
          ko: "지시문과 기억",
          en: "Instructions and memory",
          ja: "指示文とメモリ",
        },
        pages: [
          "agents/instructions-and-roles",
          "agents/skills",
          "agents/memory",
        ],
      },
      {
        title: {
          ko: "도구와 연결",
          en: "Tools and connections",
          ja: "ツールと接続",
        },
        pages: ["agents/mcp-servers", "agents/web-reading", "agents/secrets"],
      },
      {
        title: {
          ko: "권한과 접속",
          en: "Permissions and access",
          ja: "権限とアクセス",
        },
        pages: [
          "agents/managers",
          "agents/permissions",
          "agents/access-by-place",
          "agents/network-access",
        ],
      },
      {
        title: {
          ko: "코드 저장소",
          en: "Code repositories",
          ja: "コードリポジトリ",
        },
        pages: ["integrations/github", "sessions/repository-config"],
      },
    ],
  },
  {
    id: "company",
    title: { ko: "회사 관리", en: "Company administration", ja: "会社の管理" },
    groups: [
      {
        title: {
          ko: "멤버와 역할",
          en: "Members and roles",
          ja: "メンバーとロール",
        },
        pages: ["members", "roles-and-permissions"],
      },
      {
        title: { ko: "서비스 연결", en: "Services", ja: "サービスの接続" },
        pages: [
          "integrations/slack",
          "integrations/slack-data",
          "integrations/google-drive",
        ],
      },
      {
        title: {
          ko: "예산과 성과",
          en: "Budgets and achievements",
          ja: "予算と成果",
        },
        pages: ["usage-and-limits", "achievements"],
      },
      {
        title: {
          ko: "기록과 삭제",
          en: "Records and deletion",
          ja: "記録と削除",
        },
        pages: ["audit", "masking-rules", "hidden-conversations"],
      },
    ],
  },
  {
    id: "api",
    title: { ko: "HTTP API", en: "HTTP API", ja: "HTTP API" },
    groups: [
      {
        title: START,
        pages: [
          "getting-started/quickstart",
          "run-server/dev-server",
          "api-keys",
        ],
      },
      {
        title: { ko: "API 쓰기", en: "Use the API", ja: "API を使う" },
        pages: ["reference/api-guide", "sessions/lifecycle"],
      },
      {
        title: REFERENCE,
        pages: [
          "reference/http-api",
          { name: "HTTP API (Scalar)", url: "/api/" },
        ],
      },
    ],
  },
  {
    id: "host",
    title: { ko: "셀프 호스팅", en: "Self-hosting", ja: "セルフホスト" },
    groups: [
      { title: START, pages: selfHosted("", "first-install", "try-locally") },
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
          en: "Monitor and troubleshoot",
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
        title: REFERENCE,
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
  },
];
