// What docs/architecture/role-access.md says, held to the API there is and to
// the pages it is written from. Its cells are called in the files beside this
// one.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  ROLES,
  type Role,
  TABLE,
  tableRows,
} from "../test-support/role-calls.ts";
import { OPERATIONS } from "../test-support/sample-request.ts";

const ROWS = tableRows();
const COLUMNS = Object.values(ROLES);
/** The tables of the roles, without that of the keys' scopes. */
const OF_ROLES = ROWS.filter(({ cells }) => "primary" in cells);

const missing = (served: Iterable<string>) => {
  const named = new Set(OF_ROLES.flatMap(({ operations }) => operations));
  return [...served]
    .filter((id) => !named.has(id))
    .map(
      (id) =>
        `\`${id}\` is in no row of docs/architecture/role-access.md. Name it in the API column of the row whose answers are its own, or add a row: 예 or — for each role from the public docs, and where they say so in 출처.`,
    );
};

describe("docs/architecture/role-access.md", () => {
  test("has every operation of the API, and no other", () => {
    expect(missing(OPERATIONS.keys())).toEqual([]);
    expect(
      ROWS.flatMap(({ operations }) => operations).filter(
        (id) => !OPERATIONS.has(id),
      ),
    ).toEqual([]);
  });

  test("lacks an operation added to the API without a row, and says what to write", () => {
    expect(missing([...OPERATIONS.keys(), "readEverything"])).toEqual([
      expect.stringMatching(/^`readEverything` is in no row of .*API column/),
    ]);
  });

  test("answers 예 or — in every cell, from a page that is there", () => {
    const text = readFileSync(TABLE, "utf8");
    for (const { what, target, cells, source, operations } of ROWS) {
      const row = `${what}, ${target}`;
      expect([row, operations.length > 0]).toEqual([row, true]);
      expect([
        row,
        Object.values(cells).filter((cell) => !/^(예|—)$/.test(cell)),
      ]).toEqual([row, []]);
      const links = [...source.matchAll(/\]\[([^\]]+)\]/g)].map(([, id]) => id);
      expect([row, links.length > 0 || source === "API"]).toEqual([row, true]);
      for (const link of links) {
        const [, page = "", anchor] =
          new RegExp(`^\\[${link}\\]: ([^#\\n]+)#?(.*)$`, "m").exec(text) ?? [];
        const said = readFileSync(new URL(page, TABLE), "utf8");
        const headings = [...said.matchAll(/^#+ (.+)$/gm)].map(([, heading]) =>
          heading?.replaceAll(" ", "-"),
        );
        expect([
          link,
          !anchor ||
            said.includes(`[#${anchor}]`) ||
            said.includes(`id="${anchor}"`) ||
            headings.includes(anchor),
        ]).toEqual([link, true]);
      }
    }
  });
});

const rowsOf = (id: string, target?: string) =>
  OF_ROLES.filter(
    (row) =>
      row.operations.includes(id) &&
      (target === undefined || row.target === target),
  );

/**
 * An operation, and its target where it has several, for each action of the
 * table of "Roles and permissions"; null where the cells depend on more.
 */
const DOCUMENTED: Record<string, [id: string, target?: string] | null> = {
  "워크스페이스 보기": ["listTeams"],
  "워크스페이스 설정 변경": ["renameWorkspace"],
  "워크스페이스 긴급 정지": ["emergencyStopWorkspace"],
  "감사 기록 목록과 내보내기": ["listAuditEvents"],
  "감사 기록 표시 기간 변경": ["setAuditRetention"],
  "감사 보기 대상 찾기": ["listAuditTargets"],
  "감사 보기의 Slack 원문 가림 변경": ["setAuditSlackText"],
  "안 쓰는 세션과 결과물의 삭제 기간 변경": ["setOutputRetention"],
  "로그인 방법 변경": ["createLoginProvider"],
  "프라이머리 오너 넘기기": ["transferPrimaryOwner"],
  "설치 설정 관리": ["updateCredentialLifetimes"],
  "API 연결 관리": ["createApiConnection"],
  "성과 규칙 관리": ["createAchievementCategory"],
  "멤버 관리": ["createInvite"],
  "팀 관리": ["createTeam"],
  "팀의 사람과 이름 관리": ["updateTeam"],
  "팀의 Slack 채널 정하기": ["setTeamManagingChannel"],
  "개인 키 발급": ["createApiKey", "자기 것"],
  "계정 연동": ["startSlackLink"],
  // A member makes one for a team of their own, and 멤버 is in none.
  "에이전트 만들기": null,
  "에이전트 보기": ["getAgent"],
  "에이전트 설정 보기": ["listAgentSettingsHistory"],
  "에이전트 관리": ["updateAgent"],
  "에이전트 긴급 정지": ["emergencyStopAgent"],
  "긴급 정지 풀기": ["reenableAgent"],
  "에이전트 관리자 지정": ["addAgentManager"],
  "관리자 없는 에이전트의 관리자 지정": ["assignAgentManager"],
  "에이전트 사용 대상 관리": ["putAgentUsage"],
  "에이전트 예산 보기": ["getAgentBudgetLimit"],
  "에이전트 예산 설정": ["putAgentBudgetLimit"],
  "에이전트 키 발급": ["createApiKey", "에이전트 키"],
  "채널 연결 관리": ["putSlackBinding"],
  "연결 승인": ["approveSlackBinding"],
  "채널 연결 다시 켜기": ["reenableSlackBinding"],
  "루틴 관리": ["deleteRoutine", "다른 사람이 만든 루틴"],
  "루틴 멈추기": ["pauseRoutine", "다른 사람이 만든 루틴"],
  "루틴 고치기, 지금 실행, 다시 켜기": [
    "resumeRoutine",
    "다른 사람이 만든 루틴",
  ],
  "외부 사이트 접속 보기": ["listAgentEgressAccesses"],
  "외부 접속 요청": ["createEgressAllowRequest"],
  "성과 검토": ["reviewAchievement"],
  "세션 보기": ["getSession"],
  "세션에 글 보내기": ["appendSessionMessage"],
  "세션 요청에 답하기": ["answerPendingRequest"],
  "세션 제어": ["pauseSession"],
  "세션 복구": ["adminDecideSessionRecovery"],
  "세션 공유 변경": ["setSessionShare"],
  "세션 제목 변경": ["updateSession"],
  "공유 밖 세션의 감사 보기": ["auditReadSession"],
  "관리용 세션 목록 보기": ["listAdminSessions"],
  "대화 숨기기와 다시 보이기": ["hideConversation"],
  "대화 삭제": ["deleteConversation"],
  "세션 실행 막기": ["adminRevokeSessionExecution"],
  "얼린 세션의 PR 닫기": ["adminCloseSessionPullRequests"],
  "대화 보기": ["readDmAgent"],
  "대화에 글 보내기": ["postDmMessage"],
  "대화에서 세션 시작": ["startTaskProposal"],
  "워크스페이스 전체 사용량 보기": ["getUsageSummary", "워크스페이스 전체"],
  "에이전트 사용량 보기": ["getUsageSummary", "에이전트 하나"],
  "사용자별 사용량 보기": ["getUsagePeople"],
  "판정 기록 보기": ["getSlackJudgments"],
  "대화 처리 기록 보기": ["listConversationTurns"],
  "외부 접속 거부 기록 보기": ["listSessionEgressDenials", "공개 채널의 세션"],
  "외부 접속 기록 보기": ["listSessionEgressAccesses", "공개 채널의 세션"],
  "실행 기록 보기": ["listSessionLaunchRecords", "공개 채널의 세션"],
};

test("is the public table of who does what, wherever that has one answer", () => {
  const page = readFileSync(
    new URL(
      "../../apps/docs/content/docs/roles-and-permissions.mdx",
      new URL("./", TABLE),
    ),
    "utf8",
  );
  const documented = (page.split("[#all-actions]")[1] ?? "")
    .split("\n")
    .map((line) => line.split("|").map((cell) => cell.trim()))
    .filter(
      (cells) => cells.length === 9 && !/^(동작|---)$/.test(cells[1] ?? ""),
    );
  expect(documented.map(([, action]) => action).sort()).toEqual(
    Object.keys(DOCUMENTED).sort(),
  );
  for (const [
    ,
    action = "",
    owner,
    manager,
    teamMember,
    member,
  ] of documented) {
    const at = DOCUMENTED[action];
    if (!at) continue;
    const alone = owner === "프라이머리 오너만";
    const expected: Partial<Record<Role, string>> = Object.fromEntries(
      Object.entries({
        primary: alone ? "예" : owner,
        owner: alone ? "—" : owner,
        manager,
        teamMember,
        member,
      }).filter(([, cell]) => cell !== "조건부"),
    );
    const rows = rowsOf(...at);
    expect([action, rows.length > 0]).toEqual([action, true]);
    for (const { cells } of rows) {
      expect([action, cells]).toMatchObject([action, expected]);
    }
  }
});

/**
 * Sentences an operation's description says who may with: whom it refuses,
 * in every row, and whom it is for, in one at least.
 */
const SENTENCES: [says: RegExp, allowed: Role[], refused: Role[]][] = [
  [/API keys are refused/, [], ["personalKey", "agentKey"]],
  [
    /(?:^|[.\n] ?)(?:Workspace owners|Owners)(?: only|,? signed in| of the workspace)?(?: to the console as a person)?[.,;( ]*(?=$|[.\n`]|signed in)/,
    ["primary", "owner"],
    ["manager", "teamMember", "member", "guest", "anonymous", "agentKey"],
  ],
  [
    /Owners and the agent's (?:own )?managers(?! and)/,
    ["primary", "owner", "manager"],
    ["member", "guest", "anonymous", "agentKey"],
  ],
];

test("is what the description of each operation says of who may", () => {
  for (const [says, allowed, refused] of SENTENCES) {
    const saying = [...OPERATIONS.values()].filter(({ description }) =>
      says.test(description),
    );
    expect(saying.length).toBeGreaterThan(5);
    for (const { id } of saying) {
      const rows = rowsOf(id);
      const held = COLUMNS.filter((role) =>
        rows.some(({ cells }) => cells[role] === "예"),
      );
      expect([id, held]).toEqual([id, expect.arrayContaining(allowed)]);
      expect([id, held.filter((role) => refused.includes(role))]).toEqual([
        id,
        [],
      ]);
    }
  }
});
