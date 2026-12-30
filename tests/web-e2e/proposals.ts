import { DEMO_FIXTURES } from "./harness.ts";

/** Proposals and the routine that made them, which the demo has none of. */

export const AGENT = "00000000-0000-4000-8000-000200000001";
export const ROUTINE = "00000000-0000-4000-8000-001300000009";
export const PROPOSAL = "00000000-0000-4000-8000-00b000000001";
export const LONG_PROPOSAL = "00000000-0000-4000-8000-00b000000002";
const RUN = "00000000-0000-4000-8000-00b000000003";
const ME = "00000000-0000-4000-8000-000000000001";
const TEAM = "T0HANBIT01";

const at = (minutes: number) =>
  new Date(
    Date.parse(DEMO_FIXTURES.recorded_at) + minutes * 60_000,
  ).toISOString();
const answer = (json: unknown) => ({ status: 200, json });

const NAMED = {
  title: "환불 메일 두 번 발송 원인 조사",
  goal: "환불 메일 두 번 발송 원인 조사\n\n주문을 취소한 고객에게 환불 안내 메일이 두 번 간 경우가 이번 주에 세 건 있습니다. 취소 처리 코드와 메일 발송 기록을 읽고, 어느 단계에서 다시 보내는지 찾습니다. 코드는 바꾸지 않습니다.",
  words: "환불 안내 메일이 두 번 간 원인을 찾아볼까요?",
  reason: "이번 주에 같은 문의가 세 건 올라왔습니다.",
};
/** As an agent wrote it before a proposal had a name of its own. */
const UNNAMED_GOAL =
  "주문을 취소한 고객에게 환불 안내 메일이 두 번 간 경우가 이번 주에 세 건 있으니 취소 처리 코드와 메일 발송 기록을 읽고 어느 단계에서 다시 보내는지 찾아서 이 스레드에 원인을 정리해 주세요. 코드는 바꾸지 않습니다.";

const proposal = (id: string, words: object) => ({
  id,
  agent_id: AGENT,
  agent_name: "리뷰 도우미",
  routine: { id: ROUTINE, name: "환불 문의 둘러보기", run_id: RUN },
  opened_at: at(-64),
  expires_at: at(23 * 60),
  done_when: "원인이 되는 코드의 위치를 스레드에 적었다",
  repository_reads: [],
  slack_thread: {
    team_id: TEAM,
    channel_id: "C0TEAMOPS",
    thread_ts: "1766000000.000100",
    url: "https://hanbit.example/archives/C0TEAMOPS/p1766000000000100",
  },
  withheld: false,
  ...words,
});

const PROPOSALS = [
  proposal(PROPOSAL, NAMED),
  proposal(LONG_PROPOSAL, {
    ...NAMED,
    title: UNNAMED_GOAL,
    goal: UNNAMED_GOAL,
  }),
];

const linked = {
  id: "00000000-0000-4000-8000-00b000000004",
  user_id: ME,
  provider: "slack",
  external_tenant: TEAM,
  external_user_id: "U0SEOYUN01",
  external_tenant_name: "한빛랩",
  external_user_name: "정서윤",
  status: "active",
  verified_at: at(-60 * 24 * 30),
  revision: 1,
  expires_at: null,
};

/** The demo with two open proposals, for someone linked to Slack or not. */
export function withProposals(isLinked: boolean): typeof DEMO_FIXTURES {
  const { responses } = DEMO_FIXTURES;
  const routines = responses[`/v1/agents/${AGENT}/routines`] as {
    json: { items: readonly object[] };
  };
  const routine = {
    ...routines.json.items[0],
    id: ROUTINE,
    name: "환불 문의 둘러보기",
    instructions: "환불 문의에서 같은 문제가 되풀이되는지 봅니다.",
    kind: "look_around",
    sources: [{ id: RUN, kind: "code", repository_id: "shop" }],
  };
  return {
    ...DEMO_FIXTURES,
    responses: {
      ...responses,
      "/v1/linked-accounts": answer({ items: isLinked ? [linked] : [] }),
      "/v1/task-proposals": answer({ items: PROPOSALS, next_cursor: null }),
      [`/v1/routines/${ROUTINE}`]: answer({
        routine,
        runs: [],
        next_cursor: null,
      }),
    },
  };
}
