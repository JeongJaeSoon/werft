import type {
  ModelCallFindResponse,
  ModelCallKind,
  ModelCallListQuery,
  ModelCallPeriodName,
  ModelCallResult,
} from "@werft-ai/contracts";
import type { Locale } from "../../../messages/index.ts";
import type { CallConnection, CallPiece, CallWork } from "./figures.ts";

export type CallsView = "calls" | "tokens" | "speed";
export type CallsNumber = NonNullable<ModelCallFindResponse["found"]>;

export interface ModelCallsMessages {
  readonly title: string;
  readonly filter: string;
  readonly whose: string;
  readonly mine: string;
  readonly everyone: string;
  readonly managed: string;
  readonly period: string;
  readonly oneDay: string;
  readonly oneDayOnly: string;
  /** Of a day (YYYY-MM-DD, UTC) whose file the storage lost. */
  readonly dayLost: (day: string) => string;
  readonly periods: Readonly<Record<ModelCallPeriodName, string>>;
  readonly asOf: (at: string) => string;
  readonly results: Readonly<Record<ModelCallResult, string>>;
  readonly pieces: Readonly<Record<CallPiece, string>>;
  readonly works: Readonly<Record<CallWork, string>>;
  /** What a call in a session was for, when it was not the session's turn. */
  readonly helpers: Readonly<Partial<Record<ModelCallKind, string>>>;
  readonly states: Readonly<Record<CallConnection["state"], string>>;
  readonly stateRules: readonly string[];
  readonly succeeded: string;
  readonly failed: string;
  readonly all: string;
  readonly result: string;
  readonly model: string;
  readonly agent: string;
  readonly connection: string;
  readonly work: string;
  readonly noAgent: string;
  readonly hiddenAgent: string;
  readonly noConnection: string;
  readonly noTitle: string;
  /** A private channel the reader is not in. */
  readonly privateChannel: string;
  readonly views: Readonly<Record<CallsView, string>>;
  readonly graph: string;
  readonly graphShows: string;
  readonly graphOf: (view: string) => string;
  readonly graphKeys: string;
  readonly drag: string;
  readonly time: string;
  readonly calls: (count: string) => string;
  readonly callsWith: (count: string) => string;
  readonly cacheRead: string;
  readonly input: string;
  readonly cacheWrite: string;
  readonly output: string;
  readonly cacheRate: string;
  readonly firstMedian: string;
  readonly median: string;
  readonly within95: string;
  readonly tookMedian: string;
  readonly unmatched: string;
  /** Beside what a search found, when some channel could not be named. */
  readonly channelsUnconfirmed: string;
  readonly nonePeriod: string;
  readonly before: string;
  readonly loading: string;
  readonly successRate: string;
  readonly seeFailed: (count: string) => string;
  /** Under the median: most calls answered within this. */
  readonly mostWithin: (time: string) => string;
  readonly tokensName: string;
  readonly tokensNote: string;
  readonly cacheNote: string;
  readonly tokens: (count: string) => string;
  readonly connections: string;
  readonly connectionsHelp: string;
  readonly firstResponseOf: (time: string) => string;
  readonly failedOf: (all: string, failed: string) => string;
  readonly picked: (count: number) => string;
  readonly moreProblems: (count: number) => string;
  readonly normal: (count: number) => string;
  readonly normalAndIdle: (normal: number, idle: number) => string;
  readonly idleCount: (count: number) => string;
  readonly connectionsCount: (count: number) => string;
  readonly andMore: (count: number) => string;
  readonly spellFailed: (
    where: string,
    model: string,
    all: string,
    failed: string,
  ) => string;
  readonly othersFailed: (all: string, failed: string) => string;
  readonly othersSucceeded: (count: string) => string;
  readonly lastFailure: (at: string, since: string) => string;
  readonly busyMark: (failed: string) => string;
  readonly allSpells: (count: number) => string;
  readonly failedCount: (count: string) => string;
  readonly remove: (what: string) => string;
  readonly clear: string;
  readonly close: string;
  readonly channelNamed: (name: string) => string;
  readonly sessionNamed: (name: string) => string;
  readonly thisSession: string;
  readonly thisConversation: string;
  readonly slow: string;
  readonly failedTint: string;
  readonly findName: (what: string) => string;
  readonly noName: string;
  readonly showMore: (count: string) => string;
  readonly showFewer: (count: number) => string;
  readonly showCalls: (count: string) => string;
  readonly list: string;
  readonly find: string;
  readonly findAll: string;
  readonly sort: string;
  readonly sorts: Readonly<
    Record<NonNullable<ModelCallListQuery["sort"]>, string>
  >;
  readonly csv: string;
  readonly csvOf: (count: string) => string;
  readonly noneWithNumber: string;
  readonly noneWithNumberNote: string;
  readonly numberNeedsDay: (day: string) => string;
  readonly notByTrace: string;
  readonly clearNumber: string;
  readonly idle: (period: string) => string;
  readonly seePeriod: (period: string) => string;
  readonly foundBy: (what: string) => string;
  readonly foundOn: (day: string, what: string) => string;
  readonly ofAll: (count: string) => string;
  readonly since: (at: string) => string;
  readonly toFirst: string;
  readonly answerBar: (seconds: number) => string;
  readonly columnTime: string;
  readonly columnModel: string;
  readonly columnPlace: string;
  readonly columnTokens: string;
  readonly firstResponse: string;
  readonly took: string;
  readonly shown: (all: string, shown: string) => string;
  readonly open: (what: string) => string;
  readonly openSession: string;
  readonly turnCall: (turn: number, call: number) => string;
  /** When the storage lost calls of the turn, so which one it was is not known. */
  readonly turnCallLost: (turn: number) => string;
  readonly copy: (what: string) => string;
  readonly copied: string;
  readonly notCopied: string;
  readonly copyAll: string;
  readonly copyLink: string;
  readonly endedUnanswered: (time: string) => string;
  readonly firstAndAnswer: (first: string, answer: string) => string;
  readonly detail: string;
  readonly offList: string;
  readonly above: string;
  readonly below: string;
  readonly inLog: string;
  readonly checkConnection: string;
  readonly busyWhy: string;
  readonly refusedWhy: string;
  readonly errorWhy: string;
  readonly unreachedWhy: string;
  readonly interruptedWhy: string;
  readonly stoppedWhy: string;
  readonly unknownWhy: string;
  /** Against `usual`, the median of what succeeded in the last 7 days. */
  readonly lateFirst: (usual: string) => string;
  readonly lateAnswer: (usual: string) => string;
  readonly unanswered: string;
  readonly answer: string;
  readonly tools: string;
  readonly nearInSession: string;
  readonly nearInConversation: string;
  readonly nth: (all: string, nth: string) => string;
  readonly nthOn: (day: string, all: string, nth: string) => string;
  readonly nearLostInSession: string;
  readonly nearLostInConversation: string;
  readonly onlySession: string;
  readonly onlyConversation: string;
  readonly tokensAndCost: string;
  readonly tokenCount: string;
  readonly notKnown: string;
  readonly cost: string;
  readonly estimate: string;
  readonly numbers: string;
  readonly numbersNote: string;
  readonly numbersAdmin: string;
  readonly numberOf: Readonly<Record<CallsNumber, string>>;
  readonly traceId: string;
  readonly foot: string;
}

const plural = (count: string | number, one: string, many: string) =>
  `${count} ${String(count) === "1" ? one : many}`;

export const MODEL_CALLS_MESSAGES: Readonly<
  Record<Locale, ModelCallsMessages>
> = {
  ko: {
    title: "모델 호출",
    filter: "필터",
    whose: "누구의 호출",
    mine: "내 사용량",
    everyone: "워크스페이스 전체",
    managed: "맡은 에이전트",
    period: "기간",
    oneDay: "하루 고르기 (UTC)",
    oneDayOnly:
      "오래된 호출은 하루씩 볼 수 있습니다. 맨 위 날짜 칸에서 하루를 고르세요.",
    dayLost: (day) =>
      `서버의 파일 저장소가 ${day}(UTC)의 호출이 든 파일을 잃었습니다. 되살릴 수 없습니다. 다른 날의 호출은 그대로 볼 수 있습니다.`,
    periods: {
      "1h": "1시간",
      "6h": "6시간",
      "24h": "24시간",
      "7d": "7일",
      "30d": "30일",
    },
    asOf: (at) => `${at} 기준 · UTC`,
    results: {
      succeeded: "성공",
      busy: "모델이 붐빔",
      refused: "연결이 거절됨",
      model_error: "모델 오류",
      interrupted: "답이 끊김",
      stopped: "사람이 멈춤",
      unknown: "끝을 모름",
    },
    pieces: {
      succeeded: "성공",
      busy: "모델이 붐빔",
      error: "오류·거절",
      interrupted: "답이 끊김",
      other: "사람이 멈춤·끝을 모름",
    },
    works: {
      session: "세션",
      conversation: "대화",
      judgment: "끼어들지 판단",
      summary: "채널 요약",
    },
    helpers: {
      session_title: "세션 · 제목 짓기",
      achievement_judgment: "세션 · 성취 판정",
    },
    states: {
      busy: "붐빔",
      failing: "오류",
      slow: "지연",
      recovered: "붐볐음",
      ok: "정상",
      idle: "호출 없음",
    },
    stateRules: [
      "고른 시간에 볼 수 있는 모든 호출로 정합니다. 필터와는 상관없습니다.",
      "붐빔: 한 시간 안에 같은 모델이 두 번 이상, 다섯 번에 한 번 넘게 붐볐습니다.",
      "붐볐음: 붐빈 뒤로 같은 모델이 다섯 번 이상 성공했습니다.",
      "오류: 붐빔이 아닌 실패가 두 번 이상이고 10%를 넘었습니다.",
      "지연: 첫 응답 중앙값이 3초 이상입니다.",
    ],
    succeeded: "성공",
    failed: "실패",
    all: "전체",
    result: "결과",
    model: "모델",
    agent: "에이전트",
    connection: "연결",
    work: "하던 일",
    noAgent: "삭제된 에이전트",
    hiddenAgent: "볼 수 없는 에이전트",
    noConnection: "모르는 연결",
    noTitle: "제목 없는 세션",
    privateChannel: "비공개 채널",
    views: {
      calls: "호출과 첫 응답",
      tokens: "토큰과 캐시",
      speed: "첫 응답 시간",
    },
    graph: "시간에 따른 변화",
    graphShows: "그래프에 보일 것",
    graphOf: (view) => `${view} 그래프`,
    graphKeys:
      "좌우 화살표로 시간을 옮기고, Shift와 화살표로 구간을 넓힌 뒤 Enter로 고릅니다. Escape로 지웁니다.",
    drag: "그래프를 누르거나 끌면 아래 목록이 그 시간만 보입니다.",
    time: "시간",
    calls: (count) => `${count}개`,
    callsWith: (count) => `호출 ${count}개`,
    cacheRead: "캐시 읽기",
    input: "입력",
    cacheWrite: "캐시 쓰기",
    output: "출력",
    cacheRate: "캐시 사용 비율",
    firstMedian: "첫 응답 중앙값",
    median: "중앙값",
    within95: "95%가 이 안에",
    tookMedian: "걸린 시간 중앙값",
    unmatched: "조건에 맞는 호출이 없습니다",
    channelsUnconfirmed:
      "이름을 확인하지 못한 Slack 채널이 있어 일부 호출이 빠졌을 수 있습니다.",
    nonePeriod: "이 기간에는 호출이 없습니다",
    before: "기록하기 전입니다",
    loading: "불러오는 중입니다",
    successRate: "성공한 호출",
    seeFailed: (count) => `실패 ${count}개 보기`,
    mostWithin: (time) => `95%가 ${time} 안에`,
    tokensName: "토큰",
    tokensNote: "입력과 출력, 캐시",
    cacheNote: "캐시에서 읽은 입력",
    tokens: (count) => `토큰 ${count}`,
    connections: "연결 상태",
    connectionsHelp: "연결 상태 설명",
    firstResponseOf: (time) => `첫 응답 ${time}`,
    failedOf: (all, failed) => `${all}개 중 ${failed}개 실패`,
    picked: (count) => `${count}개 고름`,
    moreProblems: (count) => `문제 ${count}개 더`,
    normal: (count) => `정상 ${count}개`,
    normalAndIdle: (normal, idle) => `정상 ${normal}개, 호출 없음 ${idle}개`,
    idleCount: (count) => `호출 없음 ${count}개`,
    connectionsCount: (count) => `연결 ${count}곳`,
    andMore: (count) => `외 ${count}곳`,
    spellFailed: (where, model, all, failed) =>
      `${where}의 ${model} ${all}개 중 ${failed}개 실패`,
    othersFailed: (all, failed) =>
      `같은 연결의 다른 모델은 ${all}개 중 ${failed}개 실패`,
    othersSucceeded: (count) => `같은 연결의 다른 모델은 ${count}개 모두 성공`,
    lastFailure: (at, since) => `마지막 실패 ${at}, 그 뒤 ${since}개 성공`,
    busyMark: (failed) => `붐빔, ${failed}개 실패`,
    allSpells: (count) => `붐빈 때 ${count}번 모두 보기`,
    failedCount: (count) => `실패 ${count}개`,
    remove: (what) => `${what} 빼기`,
    clear: "필터 지우기",
    close: "닫기",
    channelNamed: (name) => `채널 #${name}`,
    sessionNamed: (name) => `세션 ${name}`,
    thisSession: "세션 하나",
    thisConversation: "대화 하나",
    slow: "10초 넘게 걸림",
    failedTint: "색이 있는 부분은 실패한 호출",
    findName: (what) => `${what} 이름으로 찾기`,
    noName: "맞는 이름이 없습니다",
    showMore: (count) => `${count}개 더 보기`,
    showFewer: (count) => `${count}개만 보기`,
    showCalls: (count) => `${count}개 보기`,
    list: "호출",
    find: "세션, 모델, ID로 찾기",
    findAll: "세션, 채널, 모델, 에이전트, 연결의 이름이나 ID로 찾기",
    sort: "정렬",
    sorts: {
      recent: "최근 순",
      longest: "오래 걸린 순",
      slowest_first_response: "첫 응답이 느린 순",
      most_tokens: "토큰이 많은 순",
    },
    csv: "CSV 내려받기",
    csvOf: (count) => `고른 기간과 필터의 호출 ${count}개`,
    noneWithNumber: "이 ID의 호출을 찾지 못했습니다.",
    noneWithNumberNote:
      "ID가 맞는지 확인하세요. 볼 수 없는 호출도 여기에 나오지 않습니다.",
    notByTrace:
      "추적 ID로는 찾을 수 없습니다. 모델 호출 ID나 세션 ID로 찾아 주세요.",
    clearNumber: "ID 지우기",
    idle: (period) => `지난 ${period} 동안 모델을 부른 일이 없습니다.`,
    seePeriod: (period) => `${period} 보기`,
    numberNeedsDay: (day) =>
      `${day}까지의 호출이라면 맨 위 날짜 칸에서 호출한 날(UTC)을 고르세요.`,
    foundBy: (what) => `기간과 필터에 상관없이 찾았습니다. 찾은 것: ${what}`,
    foundOn: (day, what) => `${day}의 호출에서 찾았습니다. 찾은 것: ${what}`,
    ofAll: (count) => `전체 ${count}개 가운데`,
    since: (at) =>
      `${at}부터 기록했습니다. 그 전의 호출은 숫자와 목록에 없습니다.`,
    toFirst: "첫 응답까지",
    answerBar: (seconds) => `답 생성 (막대 0–${seconds}초)`,
    columnTime: "시각",
    columnModel: "모델",
    columnPlace: "세션 또는 채널",
    columnTokens: "토큰 · 캐시",
    firstResponse: "첫 응답",
    took: "걸린 시간",
    shown: (all, shown) => `${all}개 가운데 ${shown}개를 보고 있습니다`,
    open: (what) => `${what} 호출 열기`,
    openSession: "세션 열기",
    turnCall: (turn, call) => `턴 ${turn}의 ${call}번째 호출`,
    turnCallLost: (turn) => `턴 ${turn}, 몇 번째 호출인지 알 수 없음`,
    copy: (what) => `${what} 복사`,
    copied: "복사했습니다",
    notCopied: "복사하지 못했습니다",
    copyAll: "모두 복사",
    copyLink: "링크 복사",
    endedUnanswered: (time) => `첫 응답을 받지 못하고 ${time} 만에 끝남`,
    firstAndAnswer: (first, answer) =>
      `첫 응답까지 ${first}, 답 생성 ${answer}`,
    detail: "호출 상세",
    offList: "목록 밖",
    above: "위의 호출",
    below: "아래 호출",
    inLog: "대화 기록에서 보기",
    checkConnection: "연결 확인",
    busyWhy:
      "모델 회사가 요청을 더 받지 않았습니다. 잠시 뒤 자동으로 다시 보냅니다. 오래 이어지면 다른 모델로 바꾸세요.",
    refusedWhy:
      "모델 회사가 이 연결의 키를 받지 않았습니다. 연결의 키를 확인하세요.",
    errorWhy: "모델 회사가 오류로 답했습니다. 첫 응답을 받기 전에 끝났습니다.",
    unreachedWhy:
      "모델 회사에서 아무 답도 받지 못했습니다. 연결의 주소와 네트워크를 확인하세요.",
    interruptedWhy:
      "답을 받는 도중에 모델 회사 쪽에서 끊겼습니다. 토큰과 비용은 끊기기 전까지의 값입니다.",
    stoppedWhy: "사람이 이 턴을 멈춰 끝난 호출입니다. 실패로 세지 않습니다.",
    unknownWhy:
      "이 호출이 어떻게 끝났는지 알 수 없습니다. 실패로 세지 않습니다.",
    lateFirst: (usual) => `첫 응답이 평소(${usual})보다 늦었습니다.`,
    lateAnswer: (usual) => `답 생성이 평소(${usual})보다 오래 걸렸습니다.`,
    unanswered: "답을 못 받음",
    answer: "답 생성",
    tools: "이 호출이 부른 도구",
    nearInSession: "같은 세션의 앞뒤 호출",
    nearInConversation: "같은 대화의 앞뒤 호출",
    nth: (all, nth) => `${all}개 가운데 ${nth}번째`,
    nthOn: (day, all, nth) => `${day} ${all}개 가운데 ${nth}번째`,
    nearLostInSession:
      "서버의 파일 저장소가 이 세션의 호출 일부가 든 파일을 잃어, 모두 몇 개인지 알 수 없습니다. 남아 있는 호출만 보입니다.",
    nearLostInConversation:
      "서버의 파일 저장소가 이 대화의 호출 일부가 든 파일을 잃어, 모두 몇 개인지 알 수 없습니다. 남아 있는 호출만 보입니다.",
    onlySession: "이 세션의 호출만 보기",
    onlyConversation: "이 대화의 호출만 보기",
    tokensAndCost: "토큰과 비용",
    tokenCount: "토큰",
    notKnown: "모름",
    cost: "이 호출의 비용",
    estimate: "추정",
    numbers: "ID 보기",
    numbersNote: "목록의 검색 상자에 붙여 넣으면 그 ID의 호출을 모두 찾습니다.",
    numbersAdmin:
      "작업자 실행 ID와 추적 ID는 오너에게만 보이고, 추적 ID로는 찾을 수 없습니다.",
    numberOf: {
      call: "모델 호출 ID",
      session: "세션 ID",
      conversation_turn: "대화 턴 ID",
      attempt: "턴 시도 ID",
      execution: "작업자 실행 ID",
      agent: "에이전트 ID",
      provider_request: "모델 회사 요청 ID",
    },
    traceId: "추적 ID",
    foot: "볼 수 있는 호출만 셉니다.",
  },
  en: {
    title: "Model calls",
    filter: "Filter",
    whose: "Whose calls",
    mine: "My usage",
    everyone: "Whole workspace",
    managed: "Agents I look after",
    period: "Period",
    oneDay: "Pick a day (UTC)",
    oneDayOnly:
      "Older calls are shown one day at a time. Pick a day in the date field at the top.",
    dayLost: (day) =>
      `The server's file storage lost the file with the calls of ${day} (UTC). They cannot be brought back. Calls of other days can still be viewed.`,
    periods: {
      "1h": "1 hour",
      "6h": "6 hours",
      "24h": "24 hours",
      "7d": "7 days",
      "30d": "30 days",
    },
    asOf: (at) => `As of ${at} · UTC`,
    results: {
      succeeded: "Succeeded",
      busy: "Model busy",
      refused: "Connection refused",
      model_error: "Model error",
      interrupted: "Answer cut off",
      stopped: "Stopped by a person",
      unknown: "End unknown",
    },
    pieces: {
      succeeded: "Succeeded",
      busy: "Model busy",
      error: "Error or refused",
      interrupted: "Answer cut off",
      other: "Stopped or end unknown",
    },
    works: {
      session: "Session",
      conversation: "Conversation",
      judgment: "Whether to join in",
      summary: "Channel summary",
    },
    helpers: {
      session_title: "Session · naming it",
      achievement_judgment: "Session · judging achievements",
    },
    states: {
      busy: "Busy",
      failing: "Errors",
      slow: "Slow",
      recovered: "Was busy",
      ok: "Normal",
      idle: "No calls",
    },
    stateRules: [
      "Set from every call you can see in the picked time, whatever the filters are.",
      "Busy: within one hour the same model was busy at least twice and in more than one call in five.",
      "Was busy: the same model has succeeded at least five times since.",
      "Errors: at least two calls, and over 10%, failed for another reason than a busy model.",
      "Slow: the median first response is 3 seconds or more.",
    ],
    succeeded: "Succeeded",
    failed: "Failed",
    all: "All",
    result: "Result",
    model: "Model",
    agent: "Agent",
    connection: "Connection",
    work: "What it was for",
    noAgent: "Deleted agent",
    hiddenAgent: "Agent you can't view",
    noConnection: "Unknown connection",
    noTitle: "Untitled session",
    privateChannel: "Private channel",
    views: { calls: "Calls", tokens: "Tokens", speed: "First response" },
    graph: "Over time",
    graphShows: "What the graph shows",
    graphOf: (view) => `Graph: ${view}`,
    graphKeys:
      "Move through time with the left and right arrows, widen with Shift and an arrow, pick with Enter. Escape clears it.",
    drag: "Press or drag the graph to list only that time below.",
    time: "Time",
    calls: (count) => plural(count, "call", "calls"),
    callsWith: (count) => plural(count, "call", "calls"),
    cacheRead: "Cache read",
    input: "Input",
    cacheWrite: "Cache write",
    output: "Output",
    cacheRate: "Cache use",
    firstMedian: "Median first response",
    median: "Median",
    within95: "95% within",
    tookMedian: "Median time taken",
    unmatched: "No calls match",
    channelsUnconfirmed:
      "Some Slack channel names could not be checked, so some calls may be missing.",
    nonePeriod: "No calls in this period",
    before: "Before records began",
    loading: "Loading",
    successRate: "Succeeded",
    seeFailed: (count) => `See ${count} failed`,
    mostWithin: (time) => `95% within ${time}`,
    tokensName: "Tokens",
    tokensNote: "Input, output, cache",
    cacheNote: "Input read from cache",
    tokens: (count) => `${count} tokens`,
    connections: "Connections",
    connectionsHelp: "What the connection states mean",
    firstResponseOf: (time) => `first response ${time}`,
    failedOf: (all, failed) => `${failed} of ${all} failed`,
    picked: (count) => `${count} picked`,
    moreProblems: (count) => `${count} more with problems`,
    normal: (count) => `${count} normal`,
    normalAndIdle: (normal, idle) => `${normal} normal, ${idle} with no calls`,
    idleCount: (count) => `${count} with no calls`,
    connectionsCount: (count) => `${count} connections`,
    andMore: (count) => `and ${count} more`,
    spellFailed: (where, model, all, failed) =>
      `${failed} of ${all} calls to ${model} failed on ${where}`,
    othersFailed: (all, failed) =>
      `Other models on the same connection: ${failed} of ${all} failed`,
    othersSucceeded: (count) =>
      `Other models on the same connection: all ${count} succeeded`,
    lastFailure: (at, since) => `Last failure ${at}, ${since} succeeded since`,
    busyMark: (failed) => `busy, ${failed} failed`,
    allSpells: (count) => `All ${count} busy times`,
    failedCount: (count) => `${count} failed`,
    remove: (what) => `Remove ${what}`,
    clear: "Clear filters",
    close: "Close",
    channelNamed: (name) => `Channel #${name}`,
    sessionNamed: (name) => `Session ${name}`,
    thisSession: "One session",
    thisConversation: "One conversation",
    slow: "Over 10 s",
    failedTint: "The coloured part is failed calls",
    findName: (what) => `Find by name: ${what}`,
    noName: "No name matches",
    showMore: (count) => `Show ${count} more`,
    showFewer: (count) => `Show ${count} only`,
    showCalls: (count) => `Show ${count}`,
    list: "Calls",
    find: "Session, model or ID",
    findAll:
      "Find by the name or ID of a session, channel, model, agent or connection",
    sort: "Sort",
    sorts: {
      recent: "Newest",
      longest: "Longest",
      slowest_first_response: "Slowest first response",
      most_tokens: "Most tokens",
    },
    csv: "Download CSV",
    csvOf: (count) =>
      `${plural(count, "call", "calls")} of the picked period and filters`,
    noneWithNumber: "No call was found for this ID.",
    noneWithNumberNote:
      "Check the ID. Calls you can't see are not shown here either.",
    notByTrace:
      "Calls can't be found by a trace ID. Use a model call ID or a session ID.",
    clearNumber: "Clear the ID",
    idle: (period) => `No model was called in the last ${period}.`,
    seePeriod: (period) => `See ${period}`,
    numberNeedsDay: (day) =>
      `If the call was made on ${day} or earlier, pick its day (UTC) in the date field at the top.`,
    foundBy: (what) => `Found whatever the period and filters are, by: ${what}`,
    foundOn: (day, what) => `Found among the calls of ${day}, by: ${what}`,
    ofAll: (count) => `of ${count}`,
    since: (at) =>
      `Recorded since ${at}. Earlier calls are in neither the figures nor the list.`,
    toFirst: "To first response",
    answerBar: (seconds) => `Answer (bar 0–${seconds} s)`,
    columnTime: "Time",
    columnModel: "Model",
    columnPlace: "Session / channel",
    columnTokens: "Tokens",
    firstResponse: "1st response",
    took: "Time taken",
    shown: (all, shown) => `Showing ${shown} of ${all}`,
    open: (what) => `Open call ${what}`,
    openSession: "Open session",
    turnCall: (turn, call) => `Turn ${turn}, call ${call}`,
    turnCallLost: (turn) => `Turn ${turn}, call number not known`,
    copy: (what) => `Copy ${what}`,
    copied: "Copied",
    notCopied: "Couldn't copy",
    copyAll: "Copy all",
    copyLink: "Copy link",
    endedUnanswered: (time) => `Ended after ${time} with no response`,
    firstAndAnswer: (first, answer) =>
      `First response ${first}, answer ${answer}`,
    detail: "Call details",
    offList: "Not in the list",
    above: "Call above",
    below: "Call below",
    inLog: "See it in the conversation log",
    checkConnection: "Check the connection",
    busyWhy:
      "The provider took no more requests. It is sent again automatically after a moment. If this goes on, switch the model.",
    refusedWhy:
      "The provider did not accept this connection's key. Check the connection's key.",
    errorWhy:
      "The provider answered with an error. The call ended before the first response.",
    unreachedWhy:
      "No answer came from the provider. Check the connection's address and the network.",
    interruptedWhy:
      "The provider's side cut off while the answer was coming in. Tokens and cost are of what came before that.",
    stoppedWhy: "A person stopped this turn. It is not counted as a failure.",
    unknownWhy:
      "How this call ended is not known. It is not counted as a failure.",
    lateFirst: (usual) =>
      `The first response came later than usual (${usual}).`,
    lateAnswer: (usual) => `The answer took longer than usual (${usual}).`,
    unanswered: "No answer",
    answer: "Answer",
    tools: "Tools this call used",
    nearInSession: "Calls before and after in this session",
    nearInConversation: "Calls before and after in this conversation",
    nth: (all, nth) => `${nth} of ${all}`,
    nthOn: (day, all, nth) => `${nth} of ${all} on ${day}`,
    nearLostInSession:
      "The server's file storage lost a file with some calls of this session, so how many there are is not known. Only the calls that remain are shown.",
    nearLostInConversation:
      "The server's file storage lost a file with some calls of this conversation, so how many there are is not known. Only the calls that remain are shown.",
    onlySession: "Only this session's calls",
    onlyConversation: "Only this conversation's calls",
    tokensAndCost: "Tokens and cost",
    tokenCount: "Tokens",
    notKnown: "Unknown",
    cost: "Cost of this call",
    estimate: "estimate",
    numbers: "Show IDs",
    numbersNote:
      "Paste one into the list's search box to find every call with that ID.",
    numbersAdmin:
      "Only owners see the worker run ID and the trace ID, and calls can't be found by a trace ID.",
    numberOf: {
      call: "Model call ID",
      session: "Session ID",
      conversation_turn: "Conversation turn ID",
      attempt: "Turn attempt ID",
      execution: "Worker run ID",
      agent: "Agent ID",
      provider_request: "Model company request ID",
    },
    traceId: "Trace ID",
    foot: "Only calls you can see are counted.",
  },
  ja: {
    title: "モデル呼び出し",
    filter: "フィルター",
    whose: "誰の呼び出し",
    mine: "自分の使用量",
    everyone: "ワークスペース全体",
    managed: "担当エージェント",
    period: "期間",
    oneDay: "1日を選ぶ (UTC)",
    oneDayOnly:
      "古い呼び出しは1日ずつ表示します。いちばん上の日付欄で日付を選んでください。",
    dayLost: (day) =>
      `サーバーのファイルストレージが ${day}（UTC）の呼び出しが入ったファイルを失いました。元に戻せません。ほかの日の呼び出しはそのまま見られます。`,
    periods: {
      "1h": "1時間",
      "6h": "6時間",
      "24h": "24時間",
      "7d": "7日",
      "30d": "30日",
    },
    asOf: (at) => `${at} 時点・UTC`,
    results: {
      succeeded: "成功",
      busy: "モデルが混雑",
      refused: "接続が拒否",
      model_error: "モデルのエラー",
      interrupted: "応答が途切れた",
      stopped: "人が停止",
      unknown: "終わり方が不明",
    },
    pieces: {
      succeeded: "成功",
      busy: "モデルが混雑",
      error: "エラー・拒否",
      interrupted: "応答が途切れた",
      other: "人が停止・終わり方が不明",
    },
    works: {
      session: "セッション",
      conversation: "会話",
      judgment: "参加するかの判断",
      summary: "チャンネル要約",
    },
    helpers: {
      session_title: "セッション・タイトル付け",
      achievement_judgment: "セッション・実績の判定",
    },
    states: {
      busy: "混雑",
      failing: "エラー",
      slow: "遅延",
      recovered: "混雑していた",
      ok: "正常",
      idle: "呼び出しなし",
    },
    stateRules: [
      "選んだ時間に見られるすべての呼び出しで決まります。フィルターとは関係ありません。",
      "混雑: 1時間のうちに同じモデルが2回以上、かつ5回に1回を超えて混雑しました。",
      "混雑していた: 混雑のあと、同じモデルが5回以上成功しました。",
      "エラー: 混雑以外の失敗が2回以上あり、10%を超えました。",
      "遅延: 初回応答の中央値が3秒以上です。",
    ],
    succeeded: "成功",
    failed: "失敗",
    all: "すべて",
    result: "結果",
    model: "モデル",
    agent: "エージェント",
    connection: "接続",
    work: "用途",
    noAgent: "削除されたエージェント",
    hiddenAgent: "表示できないエージェント",
    noConnection: "不明な接続",
    noTitle: "タイトルのないセッション",
    privateChannel: "非公開チャンネル",
    views: { calls: "呼び出し", tokens: "トークン", speed: "初回応答" },
    graph: "時間ごとの変化",
    graphShows: "グラフに表示するもの",
    graphOf: (view) => `${view}のグラフ`,
    graphKeys:
      "左右の矢印で時間を移動し、Shiftと矢印で範囲を広げ、Enterで選びます。Escapeで解除します。",
    drag: "グラフを押すかドラッグすると、下の一覧がその時間の分だけになります。",
    time: "時間",
    calls: (count) => `${count}件`,
    callsWith: (count) => `呼び出し ${count}件`,
    cacheRead: "キャッシュ読み取り",
    input: "入力",
    cacheWrite: "キャッシュ書き込み",
    output: "出力",
    cacheRate: "キャッシュ利用率",
    firstMedian: "初回応答の中央値",
    median: "中央値",
    within95: "95%がこの時間以内",
    tookMedian: "所要時間の中央値",
    unmatched: "条件に合う呼び出しはありません",
    channelsUnconfirmed:
      "名前を確認できない Slack チャンネルがあるため、一部の呼び出しが含まれていない可能性があります。",
    nonePeriod: "この期間に呼び出しはありません",
    before: "記録を始める前です",
    loading: "読み込み中です",
    successRate: "成功",
    seeFailed: (count) => `失敗 ${count}件を見る`,
    mostWithin: (time) => `95%が${time}以内`,
    tokensName: "トークン",
    tokensNote: "入出力とキャッシュ",
    cacheNote: "キャッシュ済み入力",
    tokens: (count) => `トークン ${count}`,
    connections: "接続の状態",
    connectionsHelp: "接続の状態の説明",
    firstResponseOf: (time) => `初回応答 ${time}`,
    failedOf: (all, failed) => `${all}件中${failed}件失敗`,
    picked: (count) => `${count}件選択`,
    moreProblems: (count) => `問題あり ほか${count}件`,
    normal: (count) => `正常 ${count}件`,
    normalAndIdle: (normal, idle) => `正常 ${normal}件、呼び出しなし ${idle}件`,
    idleCount: (count) => `呼び出しなし ${count}件`,
    connectionsCount: (count) => `接続 ${count}件`,
    andMore: (count) => `ほか${count}件`,
    spellFailed: (where, model, all, failed) =>
      `${where}の${model} ${all}件中${failed}件失敗`,
    othersFailed: (all, failed) =>
      `同じ接続の別のモデルは${all}件中${failed}件失敗`,
    othersSucceeded: (count) => `同じ接続の別のモデルは${count}件すべて成功`,
    lastFailure: (at, since) => `最後の失敗 ${at}、その後${since}件成功`,
    busyMark: (failed) => `混雑、${failed}件失敗`,
    allSpells: (count) => `混雑 ${count}回をすべて表示`,
    failedCount: (count) => `失敗 ${count}件`,
    remove: (what) => `${what} を外す`,
    clear: "フィルターをクリア",
    close: "閉じる",
    channelNamed: (name) => `チャンネル #${name}`,
    sessionNamed: (name) => `セッション ${name}`,
    thisSession: "1つのセッション",
    thisConversation: "1つの会話",
    slow: "10秒超",
    failedTint: "色の付いた部分は失敗した呼び出し",
    findName: (what) => `${what}の名前で検索`,
    noName: "一致する名前はありません",
    showMore: (count) => `さらに${count}件を表示`,
    showFewer: (count) => `${count}件だけ表示`,
    showCalls: (count) => `${count}件を表示`,
    list: "呼び出し",
    find: "セッション、モデル、IDで検索",
    findAll:
      "セッション、チャンネル、モデル、エージェント、接続の名前やIDで検索",
    sort: "並べ替え",
    sorts: {
      recent: "新しい順",
      longest: "時間が長い順",
      slowest_first_response: "初回応答が遅い順",
      most_tokens: "トークンが多い順",
    },
    csv: "CSVをダウンロード",
    csvOf: (count) => `選んだ期間とフィルターの呼び出し ${count}件`,
    noneWithNumber: "このIDの呼び出しは見つかりませんでした。",
    noneWithNumberNote:
      "IDが正しいか確認してください。見られない呼び出しもここには表示されません。",
    notByTrace:
      "トレースIDでは検索できません。モデル呼び出しIDかセッションIDで検索してください。",
    clearNumber: "IDをクリア",
    idle: (period) => `過去${period}にモデルの呼び出しはありません。`,
    seePeriod: (period) => `${period}を見る`,
    numberNeedsDay: (day) =>
      `${day}以前の呼び出しなら、いちばん上の日付欄で呼び出した日（UTC）を選んでください。`,
    foundBy: (what) =>
      `期間とフィルターに関係なく見つけました。検索対象: ${what}`,
    foundOn: (day, what) =>
      `${day}の呼び出しから見つけました。検索対象: ${what}`,
    ofAll: (count) => `全${count}件のうち`,
    since: (at) =>
      `${at}から記録しています。それより前の呼び出しは数字にも一覧にもありません。`,
    toFirst: "初回応答まで",
    answerBar: (seconds) => `応答の生成 (バー 0–${seconds}秒)`,
    columnTime: "時刻",
    columnModel: "モデル",
    columnPlace: "セッション・チャンネル",
    columnTokens: "トークン",
    firstResponse: "初回応答",
    took: "所要時間",
    shown: (all, shown) => `${all}件中${shown}件を表示しています`,
    open: (what) => `${what} の呼び出しを開く`,
    openSession: "セッションを開く",
    turnCall: (turn, call) => `ターン${turn}の${call}番目の呼び出し`,
    turnCallLost: (turn) => `ターン${turn}、何番目の呼び出しかは不明`,
    copy: (what) => `${what}をコピー`,
    copied: "コピーしました",
    notCopied: "コピーできませんでした",
    copyAll: "すべてコピー",
    copyLink: "リンクをコピー",
    endedUnanswered: (time) => `応答がないまま${time}で終了`,
    firstAndAnswer: (first, answer) =>
      `初回応答まで${first}、応答の生成${answer}`,
    detail: "呼び出しの詳細",
    offList: "一覧の外",
    above: "上の呼び出し",
    below: "下の呼び出し",
    inLog: "会話の記録で見る",
    checkConnection: "接続を確認",
    busyWhy:
      "モデル提供会社がこれ以上リクエストを受け付けませんでした。少し後に自動で再送します。長く続く場合は別のモデルに変えてください。",
    refusedWhy:
      "モデル提供会社がこの接続のキーを受け付けませんでした。接続のキーを確認してください。",
    errorWhy:
      "モデル提供会社がエラーを返しました。初回応答を受け取る前に終わりました。",
    unreachedWhy:
      "モデル提供会社から何も応答がありませんでした。接続のアドレスとネットワークを確認してください。",
    interruptedWhy:
      "応答を受け取る途中でモデル提供会社側から切れました。トークンと費用は切れる前までの値です。",
    stoppedWhy:
      "人がこのターンを停止して終わった呼び出しです。失敗には数えません。",
    unknownWhy:
      "この呼び出しがどう終わったかは分かりません。失敗には数えません。",
    lateFirst: (usual) => `初回応答が普段（${usual}）より遅れました。`,
    lateAnswer: (usual) => `応答の生成が普段（${usual}）より長くかかりました。`,
    unanswered: "応答なし",
    answer: "応答の生成",
    tools: "この呼び出しが使ったツール",
    nearInSession: "同じセッションの前後の呼び出し",
    nearInConversation: "同じ会話の前後の呼び出し",
    nth: (all, nth) => `${all}件中${nth}番目`,
    nthOn: (day, all, nth) => `${day}の${all}件中${nth}番目`,
    nearLostInSession:
      "サーバーのファイルストレージが、このセッションの一部の呼び出しが入ったファイルを失ったため、全部で何件かは分かりません。残っている呼び出しだけを表示します。",
    nearLostInConversation:
      "サーバーのファイルストレージが、この会話の一部の呼び出しが入ったファイルを失ったため、全部で何件かは分かりません。残っている呼び出しだけを表示します。",
    onlySession: "このセッションの呼び出しだけを見る",
    onlyConversation: "この会話の呼び出しだけを見る",
    tokensAndCost: "トークンと費用",
    tokenCount: "トークン",
    notKnown: "不明",
    cost: "この呼び出しの費用",
    estimate: "推定",
    numbers: "IDを見る",
    numbersNote:
      "一覧の検索欄に貼り付けると、そのIDの呼び出しをすべて探します。",
    numbersAdmin:
      "ワーカー実行IDとトレースIDはオーナーにだけ表示され、トレースIDでは検索できません。",
    numberOf: {
      call: "モデル呼び出しID",
      session: "セッションID",
      conversation_turn: "会話のターンID",
      attempt: "ターン試行ID",
      execution: "ワーカー実行ID",
      agent: "エージェントID",
      provider_request: "モデル会社リクエストID",
    },
    traceId: "トレースID",
    foot: "見られる呼び出しだけを数えます。",
  },
};
