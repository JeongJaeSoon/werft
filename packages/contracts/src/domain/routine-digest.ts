import { z } from "zod";
import type { UserLocale } from "../access-control/auth.ts";
import { NAMES_ONE, namesOne } from "../shared/setting-change.ts";

const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/**
 * An agent's overnight digest of its routines: whether it is posted, and the
 * hours it covers on the clocks of `time_zone`. `ends_at` is also when it goes
 * up. `time_zone` is null only while nobody has saved one.
 */
export const agentRoutineDigestSchema = z
  .object({
    enabled: z.boolean(),
    starts_at: localTime,
    ends_at: localTime,
    time_zone: z.string().min(1).max(64).nullable(),
  })
  .strict();
export type AgentRoutineDigest = z.infer<typeof agentRoutineDigestSchema>;

/** The values sent change; the rest stay as they are. */
export const agentRoutineDigestRequestSchema = agentRoutineDigestSchema
  .extend({ time_zone: z.string().min(1).max(64) })
  .partial()
  .refine(namesOne, NAMES_ONE)
  .refine(
    ({ starts_at, ends_at }) =>
      starts_at === undefined || starts_at !== ends_at,
    {
      path: ["ends_at"],
      message: "ends_at must differ from starts_at",
    },
  );
export type AgentRoutineDigestRequest = z.infer<
  typeof agentRoutineDigestRequestSchema
>;

export const AGENT_ROUTINE_DIGEST_DEFAULT = {
  enabled: false,
  starts_at: "20:00",
  ends_at: "09:00",
  time_zone: null,
} as const satisfies AgentRoutineDigest;

/** Why a routine of the digest did not do its work, or stopped. */
export type RoutineDigestReason =
  | "previous_run_open"
  | "server_down"
  | "failed"
  | "agent_stopped"
  | "no_agent_admin"
  | "place_unreachable"
  | "thread_work_stopped"
  | "budget_refused"
  | "budget_zero"
  | "provider_refused"
  | "membership_unconfirmed"
  | "guest_instructions"
  | "writer_unconfirmed"
  | "channel_shared"
  | "sharing_unconfirmed"
  | "channel_guests"
  | "source_unreadable"
  | "packages_unread"
  | "awaited_input"
  | "source_deleted"
  | "paused.managing_team_changed"
  | "paused.channel_shared"
  | "paused.misses"
  | "paused.ignored";

type RoutineDigestMessages = {
  label: string;
  /** Every routine finished. */
  allDone: (routines: number) => string;
  /** Nothing to check, and some still at work. */
  someRunning: (routines: number, running: number) => string;
  needsCheck: (routines: number, check: number) => string;
  /** In place of the mention of someone Werft has no name for. */
  someone: string;
  state: Record<"not_done" | "failed" | "skipped" | "stopped", string>;
  /** As the console's run list says each. */
  reason: Record<RoutineDigestReason, string>;
  moreToCheck: (routines: number) => string;
  results: string;
  costs: string;
  routine: string;
  result: string;
  cadence: string;
  time: string;
  tokens: string;
  dollars: string;
  running: string;
  finished: string;
  foundNothing: string;
  proposals: (count: number) => string;
  openProposals: string;
  notRun: (count: number) => string;
  leftOut: (routines: number) => string;
  unknownAmount: string;
  total: (tokens: string, dollars: string | null, unknown: number) => string;
  once: string;
  daily: string;
  weekdays: string;
  weekly: string;
  monthly: string;
  everyHours: (hours: number) => string;
  duration: (hours: number, minutes: number) => string;
  runs: (count: number, duration: string) => string;
  today: (time: string) => string;
  yesterday: (time: string) => string;
  runList: string;
  /** Under the agent's answer, over the button. */
  notDone: (work: string) => string;
  continue: string;
  continued: (mention: string) => string;
  /** What the presser alone is told when nothing was started. */
  notContinued: Record<
    "unlinked" | "refused" | "unavailable" | "over" | "moved",
    string
  >;
  /** All that the agent is asked in the presser's own name. */
  request: string;
};

const ko: RoutineDigestMessages = {
  label: "루틴 · 밤사이 모음",
  allDone: (routines) => `밤사이 루틴 ${routines}개 모두 완료`,
  someRunning: (routines, running) =>
    `밤사이 루틴 ${routines}개 중 ${running}개 실행 중`,
  needsCheck: (routines, check) =>
    `밤사이 루틴 ${routines}개 중 ${check}개 확인 필요`,
  someone: "멤버",
  state: {
    not_done: "승인 필요",
    failed: "실패",
    skipped: "건너뜀",
    stopped: "멈춤",
  },
  reason: {
    previous_run_open: "앞 회차가 아직 열려 있었습니다",
    server_down: "서버가 쉬고 있었습니다",
    failed: "회차가 실패했습니다",
    agent_stopped: "에이전트가 정지되어 있었습니다",
    no_agent_admin: "에이전트에 관리자가 없었습니다",
    place_unreachable: "채널이나 스레드에 닿지 못했습니다",
    thread_work_stopped: "스레드의 세션이 멈춰 있었습니다",
    budget_refused: "에이전트 예산이 모자랐습니다",
    budget_zero: "에이전트에 월 예산이 없어 건너뛰었습니다",
    provider_refused:
      "모델 연결에 문제가 있어 건너뛰었습니다. 워크스페이스 오너에게 알려 주세요.",
    membership_unconfirmed: "채널에 누가 있는지 확인하지 못했습니다",
    guest_instructions:
      "게스트가 만든 루틴이라 멈췄습니다. 멤버가 확인하고 저장하면 다시 돕니다.",
    writer_unconfirmed:
      "만든 사람이 멤버인지 확인할 수 없어 멈췄습니다. 멤버가 확인하고 저장하면 다시 돕니다.",
    channel_shared: "다른 조직에 공유했거나 초대 중인 채널이었습니다",
    sharing_unconfirmed: "채널이 다른 조직과 공유됐는지 확인하지 못했습니다",
    channel_guests:
      "채널에 게스트나 다른 조직 사람이 있거나, 있는지 확인하지 못했습니다",
    source_unreadable: "에이전트가 읽을 수 없는 볼 곳이 있었습니다",
    packages_unread: "저장소의 패키지를 확인하지 못했습니다",
    awaited_input: "회차가 승인이나 답을 기다려 닫았습니다",
    source_deleted: "근거가 된 글이 지워져 닫았습니다",
    "paused.managing_team_changed":
      "담당 팀이 바뀌어 멈췄습니다. 내용과 보내는 곳을 확인하고 켜세요.",
    "paused.channel_shared":
      "보내는 채널에 다른 조직이 들어왔거나 초대받아 멈췄습니다.",
    "paused.misses": "회차가 이어서 돌지 못해 스스로 멈췄습니다.",
    "paused.ignored":
      "제안을 낸 회차가 세 번 이어서 시작되지 않아 스스로 멈췄습니다.",
  },
  moreToCheck: (routines) =>
    `확인할 루틴이 ${routines}개 더 있습니다. 실행 기록에서 볼 수 있습니다.`,
  results: "결과",
  costs: "비용",
  routine: "루틴",
  result: "결과",
  cadence: "주기",
  time: "시간",
  tokens: "토큰",
  dollars: "달러",
  running: "실행 중",
  finished: "완료",
  foundNothing: "찾은 것이 없습니다.",
  proposals: (count) => `제안 ${count}건을 올렸습니다.`,
  openProposals: "제안 보기",
  notRun: (count) => `${count}번은 실행하지 못함`,
  leftOut: (routines) =>
    `완료된 루틴 ${routines}개는 표에 넣지 않았습니다. 합계에는 들어 있습니다.`,
  unknownAmount: "금액 미상",
  total: (tokens, dollars, unknown) =>
    `총 ${tokens} 토큰, ${[
      ...(dollars === null ? [] : [dollars]),
      ...(unknown === 0 ? [] : [`금액 미상 ${unknown}건`]),
    ].join(" + ")}`,
  once: "한 번",
  daily: "매일",
  weekdays: "평일",
  weekly: "매주",
  monthly: "매월",
  everyHours: (hours) => (hours === 1 ? "매시간" : `${hours}시간마다`),
  duration: (hours, minutes) =>
    [
      ...(hours === 0 ? [] : [`${hours}시간`]),
      ...(minutes === 0 && hours > 0 ? [] : [`${minutes}분`]),
    ].join(" "),
  runs: (count, duration) => `${count}회, ${duration}`,
  today: (time) => `오늘 ${time}`,
  yesterday: (time) => `어제 ${time}`,
  runList: "실행 기록",
  notDone: (work) => `실행하지 않은 작업: ${work}`,
  continue: "이어서 시키기",
  continued: (mention) => `${mention} 님이 이어서 시킴`,
  notContinued: {
    unlinked:
      "Slack 계정이 Werft와 연결되어 있지 않아 이어서 시키지 못했습니다. 계정을 연결한 뒤 다시 눌러 주세요.",
    refused: "이 에이전트에게 일을 시킬 권한이 없어 이어서 시키지 못했습니다.",
    unavailable: "이어서 시키지 못했습니다. 잠시 뒤에 다시 눌러 주세요.",
    over: "세션이 끝나 이어서 시킬 수 없습니다. 새 스레드에서 시켜 주세요.",
    moved:
      "이 작업은 코드 채널로 옮겨서 여기서 이어서 시키지 못했습니다. 코드 채널에 직접 써 주세요.",
  },
  request: "루틴이 실행하지 않고 남긴 작업을 이어서 해 주세요.",
};

const en: RoutineDigestMessages = {
  label: "Routines · Overnight digest",
  allDone: (routines) =>
    routines === 1
      ? "The overnight routine is done"
      : `All ${routines} overnight routines are done`,
  someRunning: (routines, running) =>
    `${running} of ${routines} overnight routines ${running === 1 ? "is" : "are"} still running`,
  someone: "someone",
  needsCheck: (routines, check) =>
    `${check} of ${routines} overnight routines ${check === 1 ? "needs" : "need"} a check`,
  state: {
    not_done: "Needs approval",
    failed: "Failed",
    skipped: "Skipped",
    stopped: "Paused",
  },
  reason: {
    previous_run_open: "The previous run was still open",
    server_down: "The server was down",
    failed: "The run failed",
    agent_stopped: "The agent was stopped",
    no_agent_admin: "The agent had no manager",
    place_unreachable: "The channel or thread could not be reached",
    thread_work_stopped: "The thread's session was stopped",
    budget_refused: "The agent's budget ran short",
    budget_zero: "Skipped because the agent has no monthly budget",
    provider_refused:
      "Skipped because of a problem with the model connection. Please let a workspace owner know.",
    membership_unconfirmed: "Could not check who is in the channel",
    guest_instructions:
      "Stopped because a guest made this routine. It runs again once a member checks and saves it.",
    writer_unconfirmed:
      "Stopped because it can't be confirmed that a member made this routine. It runs again once a member checks and saves it.",
    channel_shared:
      "The channel was shared with another organization, or an invitation was pending",
    sharing_unconfirmed:
      "Could not check whether another organization shares the channel",
    channel_guests:
      "A guest or someone from another organization was in the channel, or we couldn't check",
    source_unreadable: "The agent could not read a place it watches",
    packages_unread: "Could not check the repository's packages",
    awaited_input: "Closed: the run waited for an approval or an answer",
    source_deleted: "Closed: a message the run was based on was deleted",
    "paused.managing_team_changed":
      "Paused because the responsible team changed. Check what it does and where it reports, then turn it on.",
    "paused.channel_shared":
      "Paused because another organization joined the channel it posts in, or was invited to it.",
    "paused.misses": "Paused itself after runs in a row could not run.",
    "paused.ignored":
      "Paused itself after three runs in a row proposed work no one started.",
  },
  moreToCheck: (routines) =>
    `${routines} more to check. See them in the run history.`,
  results: "Results",
  costs: "Costs",
  routine: "Routine",
  result: "Result",
  cadence: "Schedule",
  time: "Time",
  tokens: "Tokens",
  dollars: "Dollars",
  running: "Running",
  finished: "Done",
  foundNothing: "Found nothing.",
  proposals: (count) =>
    count === 1 ? "Posted 1 proposal." : `Posted ${count} proposals.`,
  openProposals: "View proposals",
  notRun: (count) => `${count} could not run`,
  leftOut: (routines) =>
    `${routines} finished ${routines === 1 ? "routine is" : "routines are"} not in the tables. The total includes ${routines === 1 ? "it" : "them"}.`,
  unknownAmount: "Unknown",
  total: (tokens, dollars, unknown) =>
    `Total ${tokens} tokens, ${[
      ...(dollars === null ? [] : [dollars]),
      ...(unknown === 0 ? [] : [`${unknown} of unknown amount`]),
    ].join(" + ")}`,
  once: "Once",
  daily: "Daily",
  weekdays: "Weekdays",
  weekly: "Weekly",
  monthly: "Monthly",
  everyHours: (hours) => (hours === 1 ? "Hourly" : `Every ${hours} hours`),
  duration: (hours, minutes) =>
    [
      ...(hours === 0 ? [] : [`${hours} hr`]),
      ...(minutes === 0 && hours > 0 ? [] : [`${minutes} min`]),
    ].join(" "),
  runs: (count, duration) => `${count} runs, ${duration}`,
  today: (time) => `Today ${time}`,
  yesterday: (time) => `Yesterday ${time}`,
  runList: "Run history",
  notDone: (work) => `Not done: ${work}`,
  continue: "Ask to continue",
  continued: (mention) => `${mention} asked to continue`,
  notContinued: {
    unlinked:
      "Nothing was started: your Slack account is not linked to Werft. Link it, then press again.",
    refused:
      "Nothing was started: you don't have permission to give this agent work.",
    unavailable: "Nothing was started. Please press again in a moment.",
    over: "Nothing was started: the session is over. Ask in a new thread.",
    moved:
      "Nothing was started: this work has moved to a code channel. Please write it in the code channel.",
  },
  request: "Please go on with the work the routine left undone.",
};

const ja: RoutineDigestMessages = {
  label: "ルーティン · 夜間のまとめ",
  allDone: (routines) => `夜間のルーティン${routines}件がすべて完了`,
  someRunning: (routines, running) =>
    `夜間のルーティン${routines}件中${running}件は実行中`,
  needsCheck: (routines, check) =>
    `夜間のルーティン${routines}件中${check}件は確認が必要`,
  someone: "メンバー",
  state: {
    not_done: "承認が必要",
    failed: "失敗",
    skipped: "スキップ",
    stopped: "停止",
  },
  reason: {
    previous_run_open: "前の回がまだ開いていました",
    server_down: "サーバーが停止していました",
    failed: "実行に失敗しました",
    agent_stopped: "エージェントが停止していました",
    no_agent_admin: "エージェントに管理者がいませんでした",
    place_unreachable: "チャンネルかスレッドに届きませんでした",
    thread_work_stopped: "スレッドのセッションが止まっていました",
    budget_refused: "エージェントの予算が足りませんでした",
    budget_zero: "エージェントに月間予算がないためスキップしました",
    provider_refused:
      "モデル接続に問題があるためスキップしました。ワークスペースオーナーに知らせてください。",
    membership_unconfirmed: "チャンネルに誰がいるか確認できませんでした",
    guest_instructions:
      "ゲストが作ったルーティンのため停止しました。メンバーが確認して保存すると、再び動きます。",
    writer_unconfirmed:
      "作った人がメンバーか確認できないため停止しました。メンバーが確認して保存すると、再び動きます。",
    channel_shared: "他の組織と共有中、または招待中のチャンネルでした",
    sharing_unconfirmed:
      "チャンネルが他の組織と共有されているか確認できませんでした",
    channel_guests:
      "チャンネルにゲストや他の組織の人がいるか、いるかどうかを確認できませんでした",
    source_unreadable: "エージェントが読めない見る場所がありました",
    packages_unread: "リポジトリのパッケージを確認できませんでした",
    awaited_input: "承認か回答を待ったため閉じました",
    source_deleted: "根拠になったメッセージが削除されたため閉じました",
    "paused.managing_team_changed":
      "担当チームが変わったため停止しました。内容と報告先を確認してからオンにしてください。",
    "paused.channel_shared":
      "投稿先のチャンネルに他の組織が参加したか招待されたため停止しました。",
    "paused.misses": "実行できない回が続いたため自動で停止しました。",
    "paused.ignored":
      "提案を出した回が3回続けて開始されなかったため自動で停止しました。",
  },
  moreToCheck: (routines) =>
    `確認が必要なルーティンがほかに${routines}件あります。実行履歴で確認できます。`,
  results: "結果",
  costs: "費用",
  routine: "ルーティン",
  result: "結果",
  cadence: "周期",
  time: "時間",
  tokens: "トークン",
  dollars: "ドル",
  running: "実行中",
  finished: "完了",
  foundNothing: "見つかったものはありません。",
  proposals: (count) => `提案を${count}件投稿しました。`,
  openProposals: "提案を見る",
  notRun: (count) => `${count}回は実行できず`,
  leftOut: (routines) =>
    `完了したルーティン${routines}件は表に入れていません。合計には含まれています。`,
  unknownAmount: "金額不明",
  total: (tokens, dollars, unknown) =>
    `合計 ${tokens} トークン、${[
      ...(dollars === null ? [] : [dollars]),
      ...(unknown === 0 ? [] : [`金額不明 ${unknown}件`]),
    ].join(" + ")}`,
  once: "1回",
  daily: "毎日",
  weekdays: "平日",
  weekly: "毎週",
  monthly: "毎月",
  everyHours: (hours) => (hours === 1 ? "毎時" : `${hours}時間ごと`),
  duration: (hours, minutes) =>
    [
      ...(hours === 0 ? [] : [`${hours}時間`]),
      ...(minutes === 0 && hours > 0 ? [] : [`${minutes}分`]),
    ].join(""),
  runs: (count, duration) => `${count}回、${duration}`,
  today: (time) => `今日 ${time}`,
  yesterday: (time) => `昨日 ${time}`,
  runList: "実行履歴",
  notDone: (work) => `実行していない作業: ${work}`,
  continue: "続きを頼む",
  continued: (mention) => `${mention} さんが続きを依頼`,
  notContinued: {
    unlinked:
      "Slack アカウントが Werft と連携されていないため、続きを頼めませんでした。連携してからもう一度押してください。",
    refused:
      "このエージェントに仕事を頼む権限がないため、続きを頼めませんでした。",
    unavailable:
      "続きを頼めませんでした。しばらくしてからもう一度押してください。",
    over: "セッションが終了しているため、続きを頼めません。新しいスレッドで頼んでください。",
    moved:
      "この作業はコードチャンネルに移ったため、ここでは続きを頼めませんでした。コードチャンネルに直接書いてください。",
  },
  request: "ルーティンが実行せずに残した作業を続けてください。",
};

/** The words of the overnight digest and of [Ask to continue]. */
export const ROUTINE_DIGEST_MESSAGES: Readonly<
  Record<UserLocale, RoutineDigestMessages>
> = { ko, en, ja };
