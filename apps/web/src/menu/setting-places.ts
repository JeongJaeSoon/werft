import type { AuthorizationAction } from "@werft-ai/contracts";
import type { ConsoleScreen, SettingId } from "@werft-ai/react";
import { isMessageKey, type MessageKey } from "../i18n/i18n.tsx";
import type { LimitId } from "../routes/execution-limits-data.ts";

/**
 * Where each setting stands: its screen, the section there and its place in
 * it. A row's address is its setting's id (`<screen>#<id>`), which the search
 * and the docs link to. docs/architecture/settings.md says how to add one.
 */
interface Section {
  /** The section's id on the page. */
  readonly id: string;
  readonly title: MessageKey;
  readonly rows: readonly SettingId[];
}

interface Place {
  readonly sections: readonly Section[];
  /** Folded at the page's end. */
  readonly advanced?: readonly Section[];
  /** The tab they are under, where the screen's first one is not it. */
  readonly tab?: string;
}

const section = <const R extends readonly SettingId[]>(
  id: string,
  title: MessageKey,
  rows: R,
) => ({ id, title, rows });

const PLACES = {
  general: [
    {
      sections: [
        section("basics", "workspace.basics", [
          "workspace_name",
          "budget_time_zone",
        ]),
        section("memory", "memoryAccess.ceiling.title", ["memory_ceiling"]),
        section("danger", "workspace.danger", ["kill_switch"]),
      ],
    },
  ],
  slack: [
    {
      sections: [
        section("slack-reading", "workspace.channelReading", [
          "channel_history_days",
        ]),
        section("slack-shared", "sharedChannels.title", [
          "shared_channel_calls",
          "shared_channel_tools",
          "shared_channel_files",
        ]),
        section("slack-features", "connection.features", [
          "channel_search",
          "slack_close_links",
        ]),
      ],
      advanced: [
        section("slack-reading-posts", "workspace.channelReading", [
          "channel_history_posts",
        ]),
        section("slack-events", "workspace.eventsTitle", [
          "slack_events_address",
        ]),
        section("slack-checks", "limits.group.checks", [
          "slack_channel_kind_check_interval_hours",
        ]),
      ],
    },
  ],
  github: [
    {
      sections: [
        section("github-features", "connection.features", [
          "github_ceiling",
          "github_user_link_app",
          "github_oauth_client_secret",
        ]),
      ],
      advanced: [
        section("github-webhook", "github.webhook.title", [
          "github_webhook_address",
        ]),
      ],
    },
  ],
  network: [
    {
      sections: [
        section("packages", "agent.packages.title", [
          "new_agent_packages",
          "packages_min_release_age_days",
          "packages_redirect_hosts",
        ]),
      ],
    },
    {
      tab: "web",
      sections: [
        section("searching", "workspace.webSearch", [
          "web_search",
          "web_search_domains",
        ]),
        section("reading", "networkAccess.web.read", [
          "public_web_read",
          "web_fetch_preflight",
        ]),
      ],
    },
  ],
  limits: [
    {
      sections: [
        section("cost", "limits.section.cost", [
          "pending_request_ttl_sec",
          "session_cost_limit_usd",
          "session_token_limit",
        ]),
        section("keep", "limits.section.keep", [
          "session_cleanup_after_days",
          "output_retention_days",
        ]),
      ],
      advanced: [
        section("retry", "limits.group.retry", [
          "turn_stall_after_sec",
          "provider_max_retries",
        ]),
        section("slots", "limits.group.slots", [
          "worker_idle_sec",
          "queue_owner_share_percent",
          "warm_seats",
          "turn_yield_enabled",
        ]),
        section("workspaces", "limits.group.workspaces", [
          "workspace_stopped_ttl_sec",
          "workspace_paused_ttl_sec",
          "workspace_detached_ttl_sec",
          "workspace_enforce",
          "checkpoint_workspace_limit_bytes",
          "checkpoint_gc_dry_run",
        ]),
        section("records", "limits.group.records", [
          "storage_limit_bytes",
          "session_archiving",
        ]),
        section("server", "limits.group.server", ["reconciler_dry_run"]),
      ],
    },
  ],
  roles: [
    {
      sections: [section("roles", "menu.roles", ["permission_policy"])],
    },
  ],
  login: [
    {
      sections: [
        section("password", "loginProviders.access.title", ["password_login"]),
        section("lifetimes", "credentialLifetimes.title", [
          "web_session_max_days",
          "personal_key_max_days",
          "agent_key_max_days",
        ]),
      ],
    },
  ],
  auditLog: [
    {
      sections: [
        section("keeping", "auditLog.keeping", [
          "audit_retention_days",
          "audit_export_enabled",
        ]),
      ],
    },
  ],
  auditView: [
    {
      sections: [
        section("audit-view", "auditView.settings", [
          "audit_slack_text_hidden",
        ]),
      ],
    },
  ],
  achievementRules: [
    {
      sections: [
        section("achievement-judge", "achievementRules.judge.title", [
          "achievement_judge",
        ]),
      ],
    },
  ],
} as const satisfies Partial<
  Record<ConsoleScreen | "auditView", readonly Place[]>
>;
export type SettingScreen = keyof typeof PLACES;
export const SETTING_PLACES: Readonly<Record<SettingScreen, readonly Place[]>> =
  PLACES;

type Placed = {
  [S in SettingScreen]: (typeof PLACES)[S][number] extends infer P
    ? P extends {
        readonly sections: readonly { rows: readonly (infer R)[] }[];
        readonly advanced?: infer A;
      }
      ? R | (A extends readonly { rows: readonly (infer Q)[] }[] ? Q : never)
      : never
    : never;
}[SettingScreen];

/**
 * Why a setting has no row: nothing reads it, only whoever runs the servers
 * sets it (through the API or a settings file), or a button says it once.
 */
type OffScreen = "unused" | "operator" | "start_step";
export const OFF_SCREEN: Readonly<
  Record<Exclude<SettingId, Placed>, OffScreen>
> = {
  slack_guest_enabled: "unused",
  dispatch_model: "unused",
  daily_cost_limit_usd: "unused",
  idle_pause_minutes: "unused",
  github_repository_ceiling: "operator",
  github_packages_allowlist: "operator",
  github_packages_token: "operator",
  pending_request_park_after_sec: "operator",
  parked_request_ttl_sec: "operator",
  slack_events_global_per_minute: "operator",
  slack_events_agent_per_minute: "operator",
  slack_events_bot_per_minute: "operator",
  task_proposal_open_sec: "operator",
  github_setup_skipped: "start_step",
};

/** A setting of the whole installation; only its owners see the row. */
export const isLimit = (id: string): id is LimitId =>
  isMessageKey(`setting.${id}.refused`);

export interface PlacedSetting {
  readonly id: SettingId;
  readonly screen: SettingScreen;
  readonly section: Section;
  readonly advanced: boolean;
  readonly tab: string | undefined;
}

/** Every setting with a row, in the order the screens show them. */
export const PLACED_SETTINGS: readonly PlacedSetting[] = Object.entries(
  SETTING_PLACES,
).flatMap(([screen, places]) =>
  places.flatMap(({ sections, advanced = [], tab }) =>
    [
      ...sections.map((one) => ({ section: one, advanced: false })),
      ...advanced.map((one) => ({ section: one, advanced: true })),
    ].flatMap((at) =>
      at.section.rows.map((id) => ({
        id,
        screen: screen as SettingScreen,
        tab,
        ...at,
      })),
    ),
  ),
);

/** Placed, but with no row of its own: in another's, or a whole screen is its. */
export const NO_ROW: Partial<Record<SettingId, "screen" | SettingId>> = {
  github_oauth_client_secret: "github_user_link_app",
  permission_policy: "screen",
};

const OWN_PERMISSION: Partial<Record<SettingId, AuthorizationAction>> = {
  audit_retention_days: "audit_retention.manage",
  audit_slack_text_hidden: "audit_slack_text.manage",
  achievement_judge: "achievement_rule.manage",
  kill_switch: "workspace.emergency_stop",
  permission_policy: "member.manage",
  password_login: "login_method.manage",
  session_cleanup_after_days: "session_cleanup.manage",
  output_retention_days: "session_cleanup.manage",
  slack_events_address: "installation.settings.manage",
  github_webhook_address: "installation.settings.manage",
  web_session_max_days: "installation.settings.manage",
  personal_key_max_days: "installation.settings.manage",
  agent_key_max_days: "installation.settings.manage",
};
/** What changing it asks for. The server decides; the search lists by it. */
export const changeOf = (id: SettingId): AuthorizationAction =>
  OWN_PERMISSION[id] ??
  (isLimit(id) ? "installation.settings.manage" : "workspace.manage");

/** The installation's settings of one section, as its screen draws them. */
export function limitsIn(
  screen: SettingScreen,
  sectionId: string,
): readonly LimitId[] {
  return PLACED_SETTINGS.filter(
    (one) => one.screen === screen && one.section.id === sectionId,
  ).flatMap(({ id }) => (isLimit(id) ? [id] : []));
}

/** What a setting was called before, in every language: the search finds it so. */
export const FORMER_SETTING_NAMES: Partial<Record<SettingId, string>> = {
  pending_request_ttl_sec:
    "사람의 답을 기다리는 시간 / Wait for a person's answer / 人の回答を待つ時間",
  turn_stall_after_sec:
    "반응이 없으면 끊는 시간 / Stop when nothing happens for / 反応がないときに打ち切る時間",
  provider_max_retries: "모델 요청 다시 시도 / モデルへの再試行",
  worker_idle_sec:
    "할 일이 없으면 자리를 비우는 시간 / Free the seat when idle after / することがないときに枠を空ける時間",
  session_cost_limit_usd:
    "세션 하나의 비용 최대치 / Most one session may cost / 1セッションの最大コスト",
  session_token_limit:
    "세션 하나의 토큰 최대치 / Most tokens one session may use / 1セッションの最大トークン数",
  budget_time_zone:
    "예산의 한 달을 나누는 시간대 / Time zone for budget months / 予算の月を区切るタイムゾーン",
  queue_owner_share_percent:
    "한 사람·에이전트의 자리 비율 / Share of seats per person or agent / 1人・1エージェントの枠の割合",
  warm_seats: "데운 자리 / Warm seats / ウォームシート",
  turn_yield_enabled:
    "긴 일에 자리 양보 요청 / Ask long work to give way / 長い作業に枠を譲るよう依頼",
  workspace_stopped_ttl_sec:
    "멈춘 세션의 작업 공간 보관 / Keep a stopped session's workspace / 停止したセッションの作業領域の保持",
  workspace_paused_ttl_sec:
    "일시 정지한 세션의 작업 공간 보관 / Keep a paused session's workspace / 一時停止したセッションの作業領域の保持",
  workspace_detached_ttl_sec:
    "쉬는 세션의 작업 공간 보관 / Keep an idle session's workspace / 待機中のセッションの作業領域の保持",
  workspace_enforce:
    "작업 공간이 용량을 넘으면 / When a workspace is over its size / 作業領域が容量を超えたら",
  checkpoint_workspace_limit_bytes:
    "작업 저장본 하나의 최대 크기 / Largest saved copy of a workspace / 作業の保存データの最大サイズ",
  storage_limit_bytes:
    "받은 메시지 보관 용량 / Space for received messages / 受け取ったメッセージの保存容量",
  session_archiving:
    "이만큼 쉰 세션의 기록을 옮김 / 옮기는 작업이 할 일 / Move history of sessions idle for / What the move job does / この期間動きのないセッションの記録を移す / 移動処理の動作",
  audit_export_enabled:
    "감사 기록의 사본을 파일 저장소에 두기 / Keep a copy of the audit log in file storage / 監査記録のコピーをファイル保存先に置く",
  session_cleanup_after_days:
    "안 쓰는 세션 삭제 / 使っていないセッションの削除",
  slack_close_links:
    "끝난 세션의 Slack 스레드 연결 끊기 / Unlink Slack threads of closed sessions / 終了したセッションの Slack スレッドの接続を切る",
  packages_min_release_age_days:
    "새로 나온 패키지 버전을 기다리는 기간 / Wait before using a new package version / 新しいパッケージ版を待つ期間",
  packages_redirect_hosts:
    "패키지 파일을 받아 올 다른 주소 / Extra addresses for package files / パッケージファイルの追加の取得先",
  checkpoint_gc_dry_run:
    "저장본 정리: 삭제하지 않고 세어만 보기 / Saved copy cleanup: count without deleting / 保存データの整理: 削除せず数えるだけ",
  reconciler_dry_run:
    "어긋난 상태: 고치지 않고 기록만 하기 / State repair: log without fixing / 状態の修復: 直さず記録だけする",
  slack_channel_kind_check_interval_hours:
    "다시 확인하는 주기 / Recheck every / 再確認の間隔",
  channel_search:
    "들어가지 않은 공개 채널에서도 찾기 / Search public channels agents haven't joined / 参加していない公開チャンネルも検索",
  web_search:
    "세션에서 웹 검색 쓰기 / Let sessions use web search / セッションで Web 検索を使う",
  web_fetch_preflight:
    "WebFetch 전에 Anthropic에 도메인 확인하기 / Check the domain with Anthropic before WebFetch / WebFetch の前に Anthropic でドメインを確認",
  public_web_read:
    "워크스페이스 전체의 공개 웹 읽기 / Public web reading for the whole workspace / ワークスペース全体の公開 Web の読み取り",
  new_agent_packages:
    "새 에이전트가 공개 레지스트리에서 받기 / New agents fetch from public registries / 新しいエージェントが公開レジストリから取得",
  password_login: "비밀번호 로그인 / Password sign-in / パスワードログイン",
  github_user_link_app:
    "멤버 GitHub 계정 연결 / 계정 연결에 쓸 App / Member GitHub accounts / App for account linking / メンバーの GitHub アカウント連携 / アカウント連携に使う App / Client secret",
};
