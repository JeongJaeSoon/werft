import type { ConsoleScreen } from "@werft-ai/react";
import {
  Activity,
  ArrowLeftRight,
  BookOpen,
  Bot,
  Box,
  Brain,
  Clock,
  Container,
  EyeOff,
  FileText,
  Gauge,
  Globe,
  History,
  IdCard,
  Inbox,
  KeyRound,
  LayoutDashboard,
  Link,
  Lock,
  LogIn,
  MessageSquare,
  Monitor,
  Package,
  Server,
  Shield,
  SlidersHorizontal,
  Trophy,
  User,
  UserRound,
  Users,
} from "lucide-react";
import type { ComponentType } from "react";
import { GitHubTileMark, SlackMark } from "../components/brand-marks.tsx";
import type { MessageKey } from "../i18n/i18n.tsx";
import { KeyIcon, ListIcon, SettingsIcon, TrashIcon } from "./icons.tsx";

export type ScreenIcon = ComponentType<{
  readonly className?: string;
  readonly "aria-hidden"?: "true";
}>;

interface Screen {
  readonly icon: ScreenIcon;
  /** What it was called before, in every language: the search finds it so. */
  readonly former?: string;
  /** The phone's line under a name that does not tell what is there. */
  readonly note?: MessageKey;
  /** The same, where an agent's page of the same name holds something else. */
  readonly agentNote?: MessageKey;
}

/** What the console alone adds to the screens of `CONSOLE_NAMES`. */
export const SCREENS: Readonly<Record<ConsoleScreen, Screen>> = {
  inbox: { icon: Inbox },
  mySessions: { icon: ListIcon },
  teams: {
    icon: Users,
    former: "멤버·팀 / Members & teams / メンバー・チーム",
    note: "shell.more.note.teams",
  },

  home: { icon: LayoutDashboard, note: "shell.more.note.home" },
  agents: { icon: Bot, note: "shell.more.note.agents" },
  sessions: { icon: ListIcon, note: "shell.more.note.sessions" },
  usage: { icon: Gauge, note: "shell.more.note.operations" },
  achievements: { icon: Trophy, note: "shell.more.note.achievements" },
  members: {
    icon: UserRound,
    former: "멤버·팀 / Members & teams / メンバー・チーム",
    note: "shell.more.note.members",
  },
  packageSecurity: { icon: Box, note: "shell.more.note.packageSecurity" },
  workspaceSettings: {
    icon: SettingsIcon,
    note: "shell.more.note.workspaceSettings",
  },

  agentsWithoutManager: {
    icon: User,
    former: "관리자 지정 필요 / Needs a manager / 管理者未設定",
  },
  slackApprovals: { icon: MessageSquare },
  sessionCleanups: {
    icon: TrashIcon,
    former:
      "오래된 세션 정리 / Inactive session cleanup / 古いセッションの整理",
  },
  hiddenConversations: { icon: EyeOff },
  achievementRules: { icon: Trophy },

  general: { icon: IdCard, agentNote: "agent.menu.note.general" },
  settingsTransfer: { icon: ArrowLeftRight },
  models: {
    icon: Bot,
    former: "모델 프로바이더 / Model providers / モデルプロバイダー",
  },
  skills: {
    icon: BookOpen,
    former: "스킬 라이브러리 / Skill library / スキルライブラリ",
  },
  slack: {
    icon: SlackMark,
    former: "앱 연동 / App integrations / アプリ連携",
    agentNote: "agent.menu.note.slack",
  },
  github: {
    icon: GitHubTileMark,
    former: "앱 연동 / App integrations / アプリ連携",
    agentNote: "agent.menu.note.github",
  },
  mcp: { icon: Server },
  secrets: { icon: KeyRound, agentNote: "agent.menu.note.secrets" },
  monitoring: {
    icon: Activity,
    former: "모니터링 연동 / モニタリング連携",
  },
  network: {
    icon: Globe,
    former: "외부 접속 주소 / External addresses / 外部接続先",
    agentNote: "agent.menu.note.network",
  },
  limits: {
    icon: SlidersHorizontal,
    former: "실행 설정 / Execution settings / 実行の設定",
  },
  runtimePackages: {
    icon: Package,
    former: "패키지 / Packages / パッケージ / インストール済みソフト",
  },
  responseServers: {
    icon: MessageSquare,
    former:
      "대화 런타임 / 대화 서버 / Conversation runtime / Conversation servers / 会話ランタイム / 会話サーバー",
  },
  roles: { icon: Shield },
  login: { icon: Lock, former: "Login" },
  apiKeys: {
    icon: KeyIcon,
    former:
      "조직 관리 키 / 조직 API 키 / Organization admin keys / Organization API keys / 組織管理キー / 組織 API キー",
  },
  auditLog: { icon: FileText },

  overview: { icon: LayoutDashboard },
  conversations: {
    icon: MessageSquare,
    agentNote: "agent.menu.note.conversations",
  },
  instructions: { icon: Bot, agentNote: "agent.menu.note.instructions" },
  memory: { icon: Brain },
  routines: { icon: Clock, agentNote: "agent.menu.note.routines" },
  isolation: { icon: Container },
  people: { icon: Users, agentNote: "agent.menu.note.permissions" },
  budget: { icon: Gauge },
  history: { icon: History, agentNote: "agent.menu.note.history" },

  account: {
    icon: User,
    former: "개인 설정 / Personal settings / 個人設定",
  },
  preferences: { icon: Globe },
  linkedAccounts: { icon: Link, former: "내 계정 연결" },
  loginMethods: { icon: LogIn, former: "로그인 수단" },
  loginSessions: {
    icon: Monitor,
    former: "로그인 세션 / Sign-in sessions / ログインセッション",
  },
  personalKeys: { icon: KeyIcon },
};
