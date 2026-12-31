import type {
  Answers,
  Connection,
  Folder,
  OUTGOING,
  OVERLAPS,
  PLACES,
  Place,
  Readers,
} from "./access-by-place.ts";
import type { Locale } from "./i18n";

type Outgoing = (typeof OUTGOING)[keyof typeof OUTGOING];

/** The words the page about access by place says its data in. */
type Words = {
  places: {
    [P in Place]: {
      name: string;
      cases: Record<keyof (typeof PLACES)[P], string>;
    };
  };
  connections: Record<Connection, string>;
  folders: Record<Folder, string>;
  answers: Record<Answers, string>;
  readers: Record<Readers, string>;
  outgoing: Record<keyof typeof OUTGOING, string>;
  happens: Record<Outgoing["happens"], string>;
  changedBy: Record<NonNullable<Outgoing["changedBy"]>, string>;
  overlaps: Record<keyof typeof OVERLAPS, string>;
  toolRules: Record<(typeof OVERLAPS)["tool"][number], string>;
  overlapAnswers: Record<"tool" | "next" | "stops" | "common", string>;
  none: string;
  comma: string;
  /** Column heads of the tables. */
  heads: {
    places: readonly string[];
    outgoing: readonly string[];
    overlaps: readonly string[];
  };
  picker: Record<
    | "place"
    | "when"
    | "connections"
    | "inOrder"
    | "memory"
    | "reads"
    | "writes"
    | "answer"
    | "goesTo"
    | "readers",
    string
  >;
};

export const ACCESS_WORDS: Record<Locale, Words> = {
  ko: {
    places: {
      mine: {
        name: "DM, 나만 보기 세션",
        cases: {
          inside: "내가 안쪽 사람일 때",
          outside: "내가 안쪽 사람이 아닐 때",
        },
      },
      team: {
        name: "담당 팀이 보는 웹 세션",
        cases: {
          inside: "시작한 사람이 안쪽 사람일 때",
          outside: "시작한 사람이 안쪽 사람이 아닐 때",
        },
      },
      chosen: {
        name: "사람이나 팀을 골라 공유한 웹 세션",
        cases: { any: "누가 시작했든" },
      },
      public_channel: {
        name: "멤버만 있는 공개 채널",
        cases: {
          account_on: "에이전트 계정을 켠 채널",
          account_off: "에이전트 계정을 켜지 않은 채널",
        },
      },
      private_channel: {
        name: "멤버만 있는 비공개 채널",
        cases: {
          account_on: "에이전트 계정을 켠 채널",
          account_off: "에이전트 계정을 켜지 않은 채널",
        },
      },
      outsiders: {
        name: "게스트나 다른 조직이 있는 공개 채널",
        cases: {
          guest: "게스트가 있고, 멤버가 부탁했을 때",
          tools_off: "다른 조직과 함께 쓰고, 연결한 도구 쓰기가 꺼져 있을 때",
          tools_on:
            "다른 조직과 함께 쓰고, 연결한 도구 쓰기를 켰고, 멤버가 부탁했을 때",
        },
      },
      routine: {
        name: "공개 채널에 결과를 올리는 루틴",
        cases: {
          account_on: "에이전트 계정을 켠 채널",
          account_off: "에이전트 계정을 켜지 않은 채널",
        },
      },
      handed: {
        name: "다른 에이전트가 맡긴 일",
        cases: {
          inside:
            "웹 세션이나 DM에서 왔고, 그 세션을 보는 사람이 모두 맡은 에이전트의 안쪽일 때",
          outside: "웹 세션이나 DM에서 왔고, 한 사람이라도 안쪽이 아닐 때",
          account_on:
            "멤버만 있는 채널에서 왔고, 맡은 에이전트도 그 채널에 있고 에이전트 계정을 켰을 때",
          account_off:
            "채널에서 왔고, 그 채널에 게스트가 있거나, 맡은 에이전트가 없거나, 에이전트 계정을 켜지 않았을 때",
        },
      },
      api_key: {
        name: "API 키로 시작한 세션",
        cases: {
          personal_inside: "안쪽 사람의 개인 키",
          agent_inside: "안쪽 사람이 만든 에이전트 키",
          agent_outside: "만든 사람이 지금은 안쪽이 아닌 에이전트 키",
          personal_outside: "안쪽이 아닌 사람의 개인 키",
        },
      },
    },
    connections: {
      mine: "내 계정",
      agent: "에이전트 계정",
      workspace: "워크스페이스 연결",
    },
    folders: {
      everyone: "모두",
      team: "담당 팀",
      me: "나",
      channel: "그 채널",
      outsiders: "그 채널(외부용)",
    },
    answers: {
      screen: "묻던 대화",
      thread: "부탁한 스레드",
      routine_channel: "루틴이 결과를 올리는 채널",
      giver: "맡긴 에이전트",
      api: "API 응답",
    },
    readers: {
      me: "나",
      starter_and_inside: "시작한 사람과 안쪽 사람",
      inside: "안쪽 사람",
      starter_and_chosen: "시작한 사람과 고른 사람",
      agent_users: "이 에이전트를 쓸 수 있는 사람",
      channel_members: "지금 그 채널에 있고 이 에이전트를 쓸 수 있는 사람",
      both_agents: "맡긴 세션을 볼 수 있고 맡은 에이전트도 쓸 수 있는 사람",
    },
    outgoing: {
      reply: "부탁받은 자리에 답하기",
      own_account_answer: "채널 스레드에서 내 계정으로 얻은 답 올리기",
      own_account_handoff:
        "나만 보는 세션에서 내 계정을 쓴 뒤 다른 에이전트에게 맡기기",
      github: "GitHub에 쓰기(push, PR, 댓글)",
      allowed_address: "허용한 주소로 보내기",
      other_address: "허용하지 않은 주소로 보내기",
      public_web_read: "공개 웹 읽기를 켠 뒤, 허용하지 않은 공개 주소",
      secret: "등록한 비밀 값",
    },
    happens: {
      goes: "묻지 않고 나간다",
      asked_each_time: "올릴 글마다 부탁한 사람에게 먼저 보여 주고 묻는다",
      asked_once_per_agent: "맡을 에이전트마다 처음 한 번 나에게 묻는다",
      judged: "권한 모드가 판단하고, 막히면 사람에게 묻는다",
      blocked: "막힌다",
      read_only: "읽는 요청(GET, HEAD, OPTIONS)만 나간다",
      own_address_only: "정해 둔 주소로 가는 요청에만 붙는다",
    },
    changedBy: {
      owner: "워크스페이스 오너",
      owner_or_manager: "워크스페이스 오너, 에이전트 관리자",
    },
    overlaps: {
      tool: "도구를 허용하거나 막는 설정이 여럿이다",
      not_connected: "앞 차례의 계정이 그 서버에 연결돼 있지 않다",
      own_needs_sign_in: "내 계정에 다시 로그인해야 한다",
      agent_needs_sign_in: "에이전트 계정에 다시 로그인해야 한다",
      workspace_needs_sign_in: "워크스페이스 연결에 다시 로그인해야 한다",
      several_places: "답이 여러 곳으로 간다",
    },
    toolRules: {
      agent: "에이전트에서 막은 것",
      not_turned_on: "새로 생기거나 바뀌어 아직 켜지 않은 것",
      owner: "오너가 도구마다 고른 것",
      server_default: "서버의 기본값",
    },
    overlapAnswers: {
      tool: "먼저 정해진 것을 따른다",
      next: "다음 차례의 계정을 쓴다",
      stops: "호출을 거절한다. 다음 차례로 넘어가지 않는다",
      common: "그 모두가 읽을 수 있는 기억만 읽는다",
    },
    none: "없음",
    comma: ", ",
    heads: {
      places: [
        "자리",
        "쓰는 MCP 연결의 차례",
        "읽는 기억",
        "적는 기억",
        "답이 가는 곳",
        "Werft에서 보는 사람",
      ],
      outgoing: ["밖으로 나가는 것", "어떻게 되나", "설정을 바꾸는 사람"],
      overlaps: ["겹치는 경우", "어떻게 되나"],
    },
    picker: {
      place: "자리",
      when: "경우",
      connections: "쓰는 MCP 연결",
      inOrder: "앞의 것이 연결돼 있지 않으면 다음 것을 쓴다.",
      memory: "기억",
      reads: "읽는 기억",
      writes: "적는 기억",
      answer: "답",
      goesTo: "답이 가는 곳",
      readers: "Werft에서 보는 사람",
    },
  },
  en: {
    places: {
      mine: {
        name: "A DM or an Only me session",
        cases: {
          inside: "You are on the agent's side",
          outside: "You are not on the agent's side",
        },
      },
      team: {
        name: "A web session the responsible team sees",
        cases: {
          inside: "Started by someone on the agent's side",
          outside: "Started by someone who is not",
        },
      },
      chosen: {
        name: "A web session shared with chosen people or teams",
        cases: { any: "Whoever started it" },
      },
      public_channel: {
        name: "A public channel with members only",
        cases: {
          account_on: "The agent's account is on there",
          account_off: "The agent's account is not on there",
        },
      },
      private_channel: {
        name: "A private channel with members only",
        cases: {
          account_on: "The agent's account is on there",
          account_off: "The agent's account is not on there",
        },
      },
      outsiders: {
        name: "A public channel with a guest or another organization",
        cases: {
          guest: "A guest is there and a member asked",
          tools_off:
            "Shared with another organization, Use connected tools is off",
          tools_on:
            "Shared with another organization, Use connected tools is on, and a member asked",
        },
      },
      routine: {
        name: "A routine that posts to a public channel",
        cases: {
          account_on: "The agent's account is on there",
          account_off: "The agent's account is not on there",
        },
      },
      handed: {
        name: "Work another agent handed over",
        cases: {
          inside:
            "From a web session or DM, and everyone who sees that session is on the receiving agent's side",
          outside: "From a web session or DM, and not everyone is",
          account_on:
            "From a channel with members only that the receiving agent is in too, with its account on there",
          account_off:
            "From a channel that has a guest, that the receiving agent is not in, or where its account is not on",
        },
      },
      api_key: {
        name: "A session started with an API key",
        cases: {
          personal_inside: "Personal key of someone on the agent's side",
          agent_inside: "Agent key made by someone on the agent's side",
          agent_outside:
            "Agent key whose maker is no longer on the agent's side",
          personal_outside: "Personal key of someone who is not",
        },
      },
    },
    connections: {
      mine: "Your own account",
      agent: "The agent's account",
      workspace: "The workspace's connection",
    },
    folders: {
      everyone: "Everyone",
      team: "Responsible team",
      me: "Me",
      channel: "That channel",
      outsiders: "That channel (outside)",
    },
    answers: {
      screen: "The conversation you asked in",
      thread: "The thread that asked",
      routine_channel: "The channel the routine posts to",
      giver: "The agent that handed it over",
      api: "The API response",
    },
    readers: {
      me: "You",
      starter_and_inside: "Whoever started it and people on the agent's side",
      inside: "People on the agent's side",
      starter_and_chosen: "Whoever started it and the people chosen",
      agent_users: "People who can use this agent",
      channel_members:
        "People who are in the channel now and can use this agent",
      both_agents:
        "People who can see the session it came from and use the agent that does it",
    },
    outgoing: {
      reply: "Answering where it was asked",
      own_account_answer:
        "Posting an answer found with your own account to a channel's thread",
      own_account_handoff:
        "Handing work to another agent after a session only you see used your own account",
      github: "Writing to GitHub (push, pull request, comment)",
      allowed_address: "Sending to an allowed address",
      other_address: "Sending to an address that is not allowed",
      public_web_read:
        "A public address that is not allowed, once public web reading is on",
      secret: "A registered secret value",
    },
    happens: {
      goes: "Goes out without asking",
      asked_each_time:
        "Each text is shown to the person who asked, who decides whether it is posted",
      asked_once_per_agent: "You are asked the first time, once for each agent",
      judged:
        "The permission mode judges it, and a person is asked when it blocks",
      blocked: "Blocked",
      read_only: "Only reading requests (GET, HEAD, OPTIONS) go out",
      own_address_only: "Added only to requests to the address set for it",
    },
    changedBy: {
      owner: "Workspace owners",
      owner_or_manager: "Workspace owners, the agent's managers",
    },
    overlaps: {
      tool: "Several settings allow or block a tool",
      not_connected:
        "The account whose turn it is has no connection to the server",
      own_needs_sign_in: "Your own account needs a new sign-in",
      agent_needs_sign_in: "The agent's account needs a new sign-in",
      workspace_needs_sign_in: "The workspace's connection needs a new sign-in",
      several_places: "An answer goes to several places",
    },
    toolRules: {
      agent: "what is blocked on the agent",
      not_turned_on: "what is new or changed and not turned on yet",
      owner: "what an owner chose for the tool",
      server_default: "the server's default",
    },
    overlapAnswers: {
      tool: "The first that says anything decides",
      next: "The next account is used",
      stops: "The call is refused. The next account is not tried",
      common: "Only memory that all of them may read is read",
    },
    none: "None",
    comma: ", ",
    heads: {
      places: [
        "Where",
        "MCP connections, in order",
        "Memory read",
        "Memory written",
        "Where the answer goes",
        "Who sees it in Werft",
      ],
      outgoing: ["What goes out", "What happens", "Who changes the setting"],
      overlaps: ["What overlaps", "What happens"],
    },
    picker: {
      place: "Where",
      when: "When",
      connections: "MCP connections",
      inOrder: "When one is not connected, the next is used.",
      memory: "Memory",
      reads: "Memory read",
      writes: "Memory written",
      answer: "The answer",
      goesTo: "Where it goes",
      readers: "Who sees it in Werft",
    },
  },
  ja: {
    places: {
      mine: {
        name: "DM、自分だけのセッション",
        cases: {
          inside: "自分が内側の人のとき",
          outside: "自分が内側の人ではないとき",
        },
      },
      team: {
        name: "担当チームが見る Web セッション",
        cases: {
          inside: "始めた人が内側の人のとき",
          outside: "始めた人が内側の人ではないとき",
        },
      },
      chosen: {
        name: "人やチームを選んで共有した Web セッション",
        cases: { any: "誰が始めても" },
      },
      public_channel: {
        name: "メンバーだけの公開チャンネル",
        cases: {
          account_on: "エージェントのアカウントをオンにしたチャンネル",
          account_off: "オンにしていないチャンネル",
        },
      },
      private_channel: {
        name: "メンバーだけの非公開チャンネル",
        cases: {
          account_on: "エージェントのアカウントをオンにしたチャンネル",
          account_off: "オンにしていないチャンネル",
        },
      },
      outsiders: {
        name: "ゲストやほかの組織がいる公開チャンネル",
        cases: {
          guest: "ゲストがいて、メンバーが頼んだとき",
          tools_off: "ほかの組織と共有し、接続したツールの使用がオフのとき",
          tools_on:
            "ほかの組織と共有し、接続したツールの使用をオンにしていて、メンバーが頼んだとき",
        },
      },
      routine: {
        name: "公開チャンネルに結果を投稿するルーティン",
        cases: {
          account_on: "エージェントのアカウントをオンにしたチャンネル",
          account_off: "オンにしていないチャンネル",
        },
      },
      handed: {
        name: "別のエージェントから任された仕事",
        cases: {
          inside:
            "Web セッションか DM から来て、そのセッションを見る人が全員、任されたエージェントの内側の人のとき",
          outside: "Web セッションか DM から来て、一人でも内側の人ではないとき",
          account_on:
            "メンバーだけのチャンネルから来て、任されたエージェントもそのチャンネルにいて、アカウントをオンにしているとき",
          account_off:
            "チャンネルから来て、そこにゲストがいるか、任されたエージェントがいないか、アカウントをオンにしていないとき",
        },
      },
      api_key: {
        name: "API キーで始めたセッション",
        cases: {
          personal_inside: "内側の人の個人キー",
          agent_inside: "内側の人が作ったエージェントキー",
          agent_outside: "作った人が今は内側の人ではないエージェントキー",
          personal_outside: "内側ではない人の個人キー",
        },
      },
    },
    connections: {
      mine: "自分のアカウント",
      agent: "エージェントのアカウント",
      workspace: "ワークスペースの接続",
    },
    folders: {
      everyone: "全員",
      team: "担当チーム",
      me: "自分",
      channel: "そのチャンネル",
      outsiders: "そのチャンネル（社外用）",
    },
    answers: {
      screen: "尋ねた会話",
      thread: "頼まれたスレッド",
      routine_channel: "ルーティンが結果を投稿するチャンネル",
      giver: "任せたエージェント",
      api: "API の応答",
    },
    readers: {
      me: "自分",
      starter_and_inside: "始めた人と内側の人",
      inside: "内側の人",
      starter_and_chosen: "始めた人と選んだ人",
      agent_users: "このエージェントを使える人",
      channel_members: "今そのチャンネルにいて、このエージェントを使える人",
      both_agents:
        "任せた側のセッションを見られ、任されたエージェントも使える人",
    },
    outgoing: {
      reply: "頼まれた場所に答える",
      own_account_answer:
        "チャンネルのスレッドに、自分のアカウントで得た回答を投稿する",
      own_account_handoff:
        "自分だけのセッションで自分のアカウントを使った後、別のエージェントに任せる",
      github: "GitHub への書き込み（push、PR、コメント）",
      allowed_address: "許可したアドレスに送る",
      other_address: "許可していないアドレスに送る",
      public_web_read:
        "公開 Web の読み取りをオンにした後の、許可していない公開アドレス",
      secret: "登録した秘密の値",
    },
    happens: {
      goes: "確認せずに送られる",
      asked_each_time: "投稿する文章ごとに、頼んだ人に先に見せて確認する",
      asked_once_per_agent:
        "任せるエージェントごとに、最初の一度だけ自分に確認する",
      judged: "権限モードが判断し、止めたときは人に確認する",
      blocked: "止められる",
      read_only: "読み取りのリクエスト（GET、HEAD、OPTIONS）だけが送られる",
      own_address_only: "決めておいたアドレスへのリクエストにだけ付く",
    },
    changedBy: {
      owner: "ワークスペースオーナー",
      owner_or_manager: "ワークスペースオーナー、エージェント管理者",
    },
    overlaps: {
      tool: "ツールを許可・ブロックする設定が複数ある",
      not_connected: "順番のアカウントがそのサーバーに接続されていない",
      own_needs_sign_in: "自分のアカウントに再ログインが必要",
      agent_needs_sign_in: "エージェントのアカウントに再ログインが必要",
      workspace_needs_sign_in: "ワークスペースの接続に再ログインが必要",
      several_places: "回答が複数の場所に届く",
    },
    toolRules: {
      agent: "エージェントでブロックしたもの",
      not_turned_on: "新しく増えたか変わって、まだオンにしていないもの",
      owner: "オーナーがツールごとに選んだもの",
      server_default: "サーバーの既定値",
    },
    overlapAnswers: {
      tool: "先に決まっているものに従う",
      next: "次の順番のアカウントを使う",
      stops: "呼び出しを拒否する。次の順番には進まない",
      common: "そのすべてで読んでよいメモリだけを読む",
    },
    none: "なし",
    comma: "、",
    heads: {
      places: [
        "場所",
        "使う MCP 接続の順番",
        "読むメモリ",
        "書くメモリ",
        "回答が届く場所",
        "Werft で見る人",
      ],
      outgoing: ["外に出るもの", "どうなるか", "設定を変える人"],
      overlaps: ["重なる場合", "どうなるか"],
    },
    picker: {
      place: "場所",
      when: "場合",
      connections: "使う MCP 接続",
      inOrder: "前のものが接続されていなければ、次のものを使います。",
      memory: "メモリ",
      reads: "読むメモリ",
      writes: "書くメモリ",
      answer: "回答",
      goesTo: "回答が届く場所",
      readers: "Werft で見る人",
    },
  },
};
