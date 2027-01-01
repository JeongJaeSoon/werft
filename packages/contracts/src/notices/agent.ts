import {
  type NoticeAgent,
  type NoticeSession,
  type NoticeText,
  notice,
  say,
} from "./definition.ts";
import { LABEL, listed } from "./words.ts";

const openAgent = (agent: NoticeAgent, tab: "slack" | "runtime" | null) =>
  agent.name === null
    ? null
    : {
        label: say(
          "에이전트 설정 열기",
          "Open the agent's settings",
          "エージェントの設定を開く",
        ),
        path: `/agents/${agent.agent}${tab === null ? "" : `?tab=${tab}`}`,
      };

const ACCOUNT_USE = say(
  "에이전트 계정 쓰기",
  "Use of the agent's account",
  "エージェントのアカウントの利用",
);

/** The counts that are not zero, in one line. */
const counts = (of: readonly (readonly [number, NoticeText])[]): NoticeText => {
  const some = of.filter(([count]) => count > 0).map(([, text]) => text);
  return say(
    some.map((text) => text.ko).join(", "),
    some.map((text) => text.en).join(", "),
    some.map((text) => text.ja).join("、"),
  );
};

type AddressAsk = {
  agent: NoticeAgent;
  addresses: string[];
  /**
   * Never said: the notice is listed only for who opens it still, or manages
   * the agent. Left out where it is for anyone who asked.
   */
  asked_in?: NoticeSession;
} & ({ state: "cancelled" | "allowed" } | { state: "refused"; reason: string });

const firstAddress = ({ addresses }: AddressAsk): NoticeText => {
  const [first = ""] = addresses;
  return say(first, first, first);
};

export const AGENT_NOTICES = {
  agent_published: notice<{ agent: NoticeAgent; team: string }>()({
    to: "self",
    app: "agent",
    old: ["published.person"],
    about: say(
      "내가 에이전트를 처음 게시함",
      "You publish an agent for the first time",
      "自分がエージェントを初めて公開した",
    ),
    web: "none",
    view: ({ agent, team }) => ({
      title: say(
        `${agent.name ?? ""} 에이전트를 게시했습니다`,
        `${agent.name ?? ""} is published`,
        `${agent.name ?? ""} を公開しました`,
      ),
      lines: [[LABEL.team, say(team, team, team)]],
      open: openAgent(agent, null),
    }),
  }),

  channel_outsiders: notice<{
    agent: NoticeAgent;
    /** `guests`: someone from outside came in; `shared`: another organization did. */
    state: "guests" | "shared" | "left";
  }>()({
    to: "agent_manager",
    app: "agent",
    old: [
      "agentAccountGuestPausedAdmin",
      "agentAccountGuestsLeftAdmin",
      "channelSharedAdmin",
    ],
    about: say(
      "에이전트가 있는 채널에 외부 사용자나 다른 조직이 들어오거나 모두 나감",
      "Someone from outside or another organization joins a channel of the agent, or all of them leave",
      "エージェントのいるチャンネルに外部の人や別の組織が参加した、または全員が退出した",
    ),
    web: "tab",
    view: ({ agent, state }) => ({
      icon: (
        {
          guests: "door-open",
          shared: "building-2",
          left: "door-closed",
        } as const
      )[state],
      title: {
        guests: say(
          "채널에 외부 사용자가 들어왔습니다",
          "Someone from outside joined a channel",
          "チャンネルに外部の人が参加しました",
        ),
        shared: say(
          "채널에 다른 조직이 들어왔습니다",
          "Another organization joined a channel",
          "チャンネルに別の組織が参加しました",
        ),
        left: say(
          "채널에서 외부 사용자가 모두 나갔습니다",
          "Everyone from outside left the channel",
          "チャンネルから外部の人が全員退出しました",
        ),
      }[state],
      lines: [
        [LABEL.agent, agent],
        [
          LABEL.stopped,
          state === "shared"
            ? say(
                "루틴, 연결한 도구, 파일 올리기",
                "Routines, connected tools, file uploads",
                "ルーティン、接続したツール、ファイルのアップロード",
              )
            : ACCOUNT_USE,
        ],
      ],
      note:
        state === "left"
          ? say(
              "다시 쓰려면 에이전트의 채널 설정에서 켜세요.",
              "To use it again, turn it on in the agent's channel settings.",
              "再び使うには、エージェントのチャンネル設定でオンにしてください。",
            )
          : say(
              "자동으로 다시 켜지지 않습니다. 이 사람들이 에이전트의 글을 봐도 되는지 확인한 뒤 에이전트의 채널 설정에서 켜세요.",
              "It does not turn back on by itself. Check that they may see what the agent posts, then turn it on in the agent's channel settings.",
              "自動では再開しません。エージェントの投稿を見せてよい相手か確認してから、エージェントのチャンネル設定でオンにしてください。",
            ),
      open: openAgent(agent, "slack"),
      row: {
        short: {
          guests: say(
            "채널에 외부 사용자 참여",
            "External user in a channel",
            "チャンネルに外部の人が参加",
          ),
          shared: say(
            "채널에 다른 조직 참여",
            "Another organization joined",
            "別の組織の参加",
          ),
          left: say(
            "외부 사용자 모두 나감",
            "External users left",
            "外部の人が全員退出",
          ),
        }[state],
        who: agent,
        fact:
          state === "shared"
            ? say(
                "루틴과 도구 중단",
                "Routines and tools stopped",
                "ルーティンとツールが停止",
              )
            : say(
                "에이전트 계정 사용 중단",
                "Agent account paused",
                "アカウントの利用が停止",
              ),
      },
    }),
  }),

  docker_requested: notice<{ agent: NoticeAgent; repository: string }>()({
    to: "agent_manager",
    app: "agent",
    old: ["repository.docker_on"],
    about: say(
      "저장소 파일이 Docker 사용을 요청함",
      "A repository's file requests Docker",
      "リポジトリのファイルが Docker の利用をリクエストした",
    ),
    web: "inbox",
    view: ({ agent, repository }) => ({
      title: say(
        `${repository} 저장소에서 Docker 사용을 요청했습니다`,
        `${repository} requested Docker`,
        `${repository} が Docker の利用をリクエストしました`,
      ),
      lines: [[LABEL.agent, agent]],
      note: say(
        "막으면 이 에이전트의 모든 저장소에서 Docker를 쓸 수 없습니다.",
        "Blocking it applies to every repository of this agent.",
        "ブロックすると、このエージェントのすべてのリポジトリで Docker が使えなくなります。",
      ),
      open: openAgent(agent, "runtime"),
    }),
  }),

  isolation_lowered: notice<{ agent: NoticeAgent }>()({
    to: "agent_manager",
    app: "agent",
    old: ["isolation.lowered"],
    about: say(
      "에이전트가 설정보다 낮은 격리 수준으로 시작됨",
      "An agent starts at a lower isolation level than set",
      "エージェントが設定より低い分離レベルで起動した",
    ),
    web: "tab",
    view: ({ agent }) => ({
      icon: "shield-minus",
      title: say(
        `${agent.name ?? ""} 에이전트가 설정보다 낮은 격리 수준으로 시작되었습니다`,
        `${agent.name ?? ""} started at a lower isolation level than set`,
        `${agent.name ?? ""} が設定より低い分離レベルで起動しました`,
      ),
      lines: [
        [
          LABEL.level,
          say("전용 VM · Kata", "Dedicated VM · Kata", "専用VM · Kata"),
        ],
        [LABEL.ran, say("표준", "Standard", "標準")],
        [
          LABEL.reason,
          say(
            "전용 VM을 쓸 수 없음",
            "No dedicated VM was available",
            "専用VMを使えない",
          ),
        ],
      ],
      note: say(
        "서버 운영자에게 확인을 요청하거나 에이전트 설정에서 수준을 바꾸세요.",
        "Ask the server's operator to check, or change the level in the agent's settings.",
        "サーバーの運用者に確認を依頼するか、エージェントの設定でレベルを変更してください。",
      ),
      open: openAgent(agent, "runtime"),
      row: {
        short: say(
          "설정보다 낮은 격리 수준",
          "Lower isolation than set",
          "設定より低い分離レベル",
        ),
        who: agent,
        fact: say(
          "전용 VM 대신 표준으로 시작",
          "Standard, not a dedicated VM",
          "専用VMではなく標準で起動",
        ),
      },
    }),
  }),

  session_signals: notice<{
    agent: NoticeAgent;
    session: NoticeSession;
    connections: number;
    tools: number;
    /** Secret values that were masked. */
    masked: number;
    since: string;
  }>()({
    to: "agent_manager",
    app: "agent",
    old: ["session.signals"],
    about: say(
      "세션 하나에서 차단이 짧은 시간에 반복됨",
      "One session keeps getting blocked within a short while",
      "一つのセッションで短い時間にブロックが続いた",
    ),
    web: "tab",
    view: (f) => ({
      icon: "ban",
      title: say(
        `${f.agent.name ?? ""} 에이전트의 세션에서 차단이 반복되고 있습니다`,
        `A ${f.agent.name ?? ""} session keeps getting blocked`,
        `${f.agent.name ?? ""} のセッションでブロックが続いています`,
      ),
      lines: [
        [
          LABEL.signals,
          counts([
            [
              f.connections,
              say(
                `외부 접속 ${f.connections}번`,
                `${f.connections} outside connections`,
                `外部接続 ${f.connections} 回`,
              ),
            ],
            [
              f.tools,
              say(
                `도구 호출 ${f.tools}번`,
                `${f.tools} tool calls`,
                `ツール呼び出し ${f.tools} 回`,
              ),
            ],
            [
              f.masked,
              say(
                `가려진 비밀 값 ${f.masked}개`,
                `${f.masked} masked secret values`,
                `伏せられた秘密の値 ${f.masked} 個`,
              ),
            ],
          ]),
        ],
        [LABEL.since, { at: f.since }],
      ],
      open:
        f.session.opens === true
          ? {
              label: say("세션 열기", "Open the session", "セッションを開く"),
              path: `/sessions/${f.session.session}`,
            }
          : null,
      row: {
        short: say(
          "세션에서 반복 차단",
          "Repeated blocks in a session",
          "セッションで繰り返しブロック",
        ),
        who: f.agent,
        fact: counts([
          [
            f.connections,
            say(
              `접속 ${f.connections}번`,
              `${f.connections} connections`,
              `接続 ${f.connections} 回`,
            ),
          ],
          [
            f.tools,
            say(
              `도구 ${f.tools}번`,
              `${f.tools} tools`,
              `ツール ${f.tools} 回`,
            ),
          ],
          [
            f.masked,
            say(
              `가려진 비밀 값 ${f.masked}개`,
              `${f.masked} masked secret values`,
              `伏せられた秘密の値 ${f.masked} 個`,
            ),
          ],
        ]),
      },
    }),
  }),

  address_requests_settled: notice<AddressAsk>()({
    to: "self",
    app: "agent",
    old: ["addresses.cancelled", "addresses.decided"],
    about: say(
      "내가 부탁한 주소가 허용되거나 거절됨, 담당 팀이 바뀌어 취소됨",
      "The addresses you asked for are allowed or refused, or the request is cancelled as the responsible team changed",
      "自分が申請したアドレスの許可や拒否、担当チームの変更による取り消し",
    ),
    web: "tab",
    view(f) {
      const addresses = [LABEL.addresses, listed(f.addresses)] as const;
      const agent = [LABEL.agent, f.agent] as const;
      const open = openAgent(f.agent, null);
      switch (f.state) {
        case "allowed":
          return {
            icon: "globe",
            title: say(
              "요청한 주소가 허용되었습니다",
              "The addresses you asked for are allowed now",
              "申請したアドレスが許可されました",
            ),
            lines: [addresses, agent],
            note: say(
              "에이전트에게 다시 시키면 이어서 할 수 있습니다.",
              "Ask the agent again to go on with the work.",
              "エージェントにもう一度依頼すると、続きから進められます。",
            ),
            open,
            row: {
              short: say("주소 허용", "Addresses allowed", "アドレスの許可"),
              who: f.agent,
              fact: firstAddress(f),
            },
          };
        case "refused":
          return {
            icon: "globe-x",
            title: say(
              "주소 허용 요청이 거절되었습니다",
              "Your address request was refused",
              "アドレスの許可申請が拒否されました",
            ),
            lines: [
              [LABEL.reason, say(f.reason, f.reason, f.reason)],
              addresses,
              agent,
            ],
            open,
            row: {
              short: say(
                "주소 허용 요청 거절",
                "Allow request refused",
                "アドレス申請の拒否",
              ),
              who: f.agent,
              fact: firstAddress(f),
            },
          };
        case "cancelled":
          return {
            icon: "globe-x",
            title: say(
              "주소 허용 요청이 취소되었습니다",
              "Your address request was cancelled",
              "アドレスの許可申請が取り消されました",
            ),
            lines: [
              [
                LABEL.reason,
                say(
                  "에이전트의 담당 팀이 바뀜",
                  "Another team is now responsible for the agent",
                  "エージェントの担当チームが変わった",
                ),
              ],
              addresses,
              agent,
            ],
            open,
            row: {
              short: say(
                "주소 허용 요청 취소",
                "Allow request cancelled",
                "アドレス申請の取り消し",
              ),
              who: f.agent,
              fact: say(
                "담당 팀이 바뀜",
                "Responsible team changed",
                "担当チームの変更",
              ),
            },
          };
      }
    },
  }),
} as const;
