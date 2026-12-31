import type { Text } from "./parts";
import type { ViewId } from "./views";

/** The first page's picture: each part of it opens one tab. */
export const FLOW: Record<
  "incoming" | "decision" | "reply" | "work" | "routine",
  Text
> = {
  incoming: {
    ko: "Slack이나 웹에서 보낸 말을\nAPI 서버가 받는다.",
    en: "The API server receives what\npeople send from Slack or the web.",
    ja: "Slack や Web の\u200bメッセージを \nAPI サーバーが\u200b受け取ります。",
  },
  decision: {
    ko: "바로 답할지, 작업할지,\n답하지 않을지 정한다.",
    en: "Answer now, do the work\nor stay silent.",
    ja: "すぐに\u200b答えるか、作業するか、\n答えないかを\u200b決めます。",
  },
  reply: {
    ko: "세션을 열지 않고\n같은 대화에 답한다.",
    en: "Answers in the same conversation\nwithout opening a session.",
    ja: "セッションを\u200b開かずに\n同じ\u200b会話で\u200b答えます。",
  },
  work: {
    ko: "worker가 자료를 조사하고\n문서를 쓰거나 코드를 고친다.",
    en: "A worker does research, writes\ndocuments or changes code.",
    ja: "worker が\u200b調査し、文書を\u200b書き、\nコードを\u200b修正します。",
  },
  routine: {
    ko: "정해진 시각에 대화 판단 없이 작업 시작",
    en: "Work starts on schedule, with no decision step",
    ja: "決まった\u200b時刻に、会話の\u200b判断なしで\u200b作業を\u200b開始",
  },
};

/** The three cards under it. */
export const CHAPTERS = {
  install: {
    ko: "본체와 worker는 서로 다른 공간에서 돈다. 서버마다 하는 일과 격리 방식을 본다.",
    en: "The control plane and the workers run in separate spaces. See what each server does and how work is isolated.",
    ja: "本体と worker は\u200b別々の\u200b場所で\u200b動きます。各サーバーの\u200b役割と\u200b分離の\u200bしかたを\u200b確認できます。",
  },
  network: {
    ko: "응답 서버와 worker는 egress proxy를 거쳐 나간다. 필요한 키는 여기서 붙인다.",
    en: "The response server and the workers go out through the egress proxy, which attaches the keys they need.",
    ja: "応答サーバーと worker は egress proxy を\u200b通って\u200b外へ\u200b出ます。必要な\u200bキーは\u200bここで\u200b付けます。",
  },
  storage: {
    ko: "대화는 데이터베이스에, 작업을 이어 갈 checkpoint는 파일 저장소에 남는다.",
    en: "Conversations stay in the database; the checkpoints that let work carry on stay in file storage.",
    ja: "会話は\u200bデータベースに、作業を\u200b続けるための checkpoint は\u200bファイルストレージに\u200b残ります。",
  },
} satisfies Partial<Record<ViewId, Text>>;

/** What stands around the map and in the window. */
export const WORDS = {
  routineShort: {
    ko: "정해진 시각에 시작",
    en: "Starts on schedule",
    ja: "決まった\u200b時刻に\u200b開始",
  },
  flowTitle: {
    ko: "대화와 정기 루틴의 처리 과정",
    en: "How conversations and routines are handled",
    ja: "会話と定期ルーティンの処理の流れ",
  },
  mapTitle: { ko: "서버 지도", en: "Server map", ja: "サーバーの地図" },
  mapHint: {
    ko: "그림을 누르면 하는 일이 보인다",
    en: "Press a part to see what it does",
    ja: "絵を押すと役割が表示されます",
  },
  enlarge: { ko: "크게 보기", en: "Enlarge", ja: "拡大して見る" },
  wholeMap: {
    ko: "전체 서버 지도 보기",
    en: "See the whole server map",
    ja: "サーバーの地図全体を見る",
  },
  installed: {
    ko: "Kubernetes에 Helm으로 설치한 구성이다.",
    en: "This is an installation on Kubernetes with Helm.",
    ja: "Kubernetes に Helm で\u200b設置した\u200b構成です。",
  },
  singleServer: {
    ko: "단일 서버는 Docker Compose로 돌리며, 네임스페이스와 gVisor가 없다.",
    en: "A single server runs on Docker Compose, without namespaces or gVisor.",
    ja: "単一サーバーは Docker Compose で\u200b動かし、名前空間と gVisor は\u200bありません。",
  },
  close: { ko: "닫기", en: "Close", ja: "閉じる" },
  tabs: {
    ko: "서버 지도 보기",
    en: "Views of the server map",
    ja: "サーバーの地図の見方",
  },
  order: { ko: "처리 순서", en: "Step by step", ja: "処理の順序" },
  layout: { ko: "구성 살펴보기", en: "How it is set up", ja: "構成を見る" },
  back: {
    ko: "설명 닫기",
    en: "Close the details",
    ja: "説明を閉じる",
  },
  connected: {
    ko: "직접 연결된 곳",
    en: "Connected directly",
    ja: "直接つながる先",
  },
  notYet: {
    ko: "아직 쓰지 않는 연결",
    en: "Connections not in use yet",
    ja: "まだ使われていない接続",
  },
  sends: { ko: "보내기", en: "sends to", ja: "送信" },
  receives: { ko: "받기", en: "receives from", ja: "受信" },
  document: { ko: "문서", en: "Docs", ja: "ドキュメント" },
  mainWires: {
    ko: "주요 연결",
    en: "Main connections",
    ja: "主な接続",
  },
  throughProxy: {
    ko: "egress proxy를 거치는 서비스",
    en: "Services reached through the egress proxy",
    ja: "egress proxy を通るサービス",
  },
  phoneHint: {
    ko: "부품을 누르면 직접 연결된 곳과 방향이 모두 보인다.",
    en: "Press a part to see everything it connects to, and which way.",
    ja: "部品を押すと、直接つながる先と方向がすべて表示されます。",
  },
  why: { ko: "필요한 이유", en: "Why it is there", ja: "必要な理由" },
  when: {
    ko: "실행 시점과 역할",
    en: "When it runs and what it does",
    ja: "動く時と役割",
  },
  whenSupported: {
    ko: "지원된 뒤의 동작",
    en: "What it does once supported",
    ja: "対応後の動作",
  },
  example: { ko: "예", en: "Example", ja: "例" },
} satisfies Record<string, Text>;

export const WIRE_KINDS = {
  "one-way": { ko: "한 방향", en: "One way", ja: "一方向" },
  "two-way": { ko: "양방향", en: "Both ways", ja: "双方向" },
  optional: {
    ko: "선택·기본 꺼짐",
    en: "Optional or off by default",
    ja: "任意・既定はオフ",
  },
} satisfies Record<string, Text>;

/** The two that clean up differ in when they run; each points at the other. */
export const COMPARE = {
  reconciler: {
    other: "cron",
    timing: {
      ko: "늘 켜져 10초마다 때가 된 일을 처리한다.",
      en: "Always on, it handles what is due every 10 seconds.",
      ja: "常に動き、10秒ごとに時が来た仕事を処理します。",
    },
    link: {
      ko: "정한 시각에만 도는 정리 작업 보기",
      en: "See the cleanup jobs, which run only at set times",
      ja: "決めた時刻にだけ動く整理ジョブを見る",
    },
  },
  cron: {
    other: "reconciler",
    timing: {
      ko: "정한 시각에 큰 정리를 한 번 하고 끝난다.",
      en: "Each does one large cleanup at a set time, then ends.",
      ja: "決めた時刻に大きな整理を一度行って終わります。",
    },
    link: {
      ko: "10초마다 살피는 reconciler 보기",
      en: "See the reconciler, which looks every 10 seconds",
      ja: "10秒ごとに確認する reconciler を見る",
    },
  },
} as const;

export const DOCKER_NOTICE: Text = {
  ko: "아직 세션에서 Docker를 쓸 수 없다. 전용 VM은 격리 수준의 이름이고, 이 worker는 그 안에 Docker까지 갖추는 구성이다.",
  en: "Sessions cannot use Docker yet. Dedicated VM is the name of an isolation level; this worker adds Docker inside one.",
  ja: "セッションではまだ Docker を使えません。専用VMは分離レベルの名前で、この worker はその中に Docker まで備える構成です。",
};

export const LEVELS = {
  title: {
    ko: "에이전트의 실행 격리 수준",
    en: "Agent execution isolation levels",
    ja: "エージェントの実行の分離レベル",
  },
  picture: {
    ko: "가벼움은 다른 프로그램과 서버 커널을 함께 쓴다. 표준은 worker와 서버 커널 사이에서 gVisor가 요청을 대신 받는다. 전용 VM은 세션마다 가상 머신을 하나 띄우고 그 안에 자체 커널을 둔다.",
    en: "Light shares the server's kernel with other programs. In Standard, gVisor takes requests between the worker and the server's kernel. Dedicated VM starts one virtual machine per session with a kernel of its own.",
    ja: "軽量は、ほかのプログラムとサーバーのカーネルを共有します。標準は、worker とサーバーのカーネルの間で gVisor がリクエストを代わりに受けます。専用VMは、セッションごとに仮想マシンを1つ起動し、その中に専用のカーネルを持ちます。",
  },
  serverKernel: {
    ko: "서버 커널",
    en: "Server kernel",
    ja: "サーバーのカーネル",
  },
  ownKernel: { ko: "자체 커널", en: "Own kernel", ja: "専用カーネル" },
  container: { ko: "컨테이너", en: "Container", ja: "コンテナ" },
  default: { ko: "기본", en: "default", ja: "既定" },
  names: {
    light: { ko: "가벼움", en: "Light", ja: "軽量" },
    standard: { ko: "표준", en: "Standard", ja: "標準" },
    vm: { ko: "전용 VM", en: "Dedicated VM", ja: "専用VM" },
  },
  fits: {
    light: {
      ko: "믿는 작업에서 속도와 호환이 먼저일 때",
      en: "Trusted work where speed and compatibility come first",
      ja: "信頼できる作業で速度と互換性を優先するとき",
    },
    standard: { ko: "보통의 작업", en: "Ordinary work", ja: "一般的な作業" },
    vm: {
      ko: "낯선 코드를 돌리거나 가장 강한 격리가 필요할 때",
      en: "Unfamiliar code, or when you need the strongest isolation",
      ja: "見慣れないコードを動かすとき、最も強い分離が必要なとき",
    },
  },
  more: {
    ko: "worker에서 격리 조건과 예 보기",
    en: "See the conditions and an example under the worker",
    ja: "worker で分離の条件と例を見る",
  },
  details: [
    {
      title: {
        ko: "격리하는 이유",
        en: "Why work is isolated",
        ja: "分離する理由",
      },
      text: {
        ko: "에이전트가 돌린 명령이나 받은 패키지에 문제가 있어도 다른 세션과 서버로 번지지 않게 한다. 격리가 강할수록 준비할 것이 늘어난다.",
        en: "It keeps trouble in a command an agent ran or a package it fetched from spreading to other sessions and the server. Stronger isolation needs more preparation.",
        ja: "エージェントが実行したコマンドや取得したパッケージに問題があっても、ほかのセッションとサーバーに広がらないようにします。分離が強いほど、準備することが増えます。",
      },
    },
    {
      title: {
        ko: "고르는 사람과 적용 시점",
        en: "Who picks it, and when it applies",
        ja: "選ぶ人と適用の時期",
      },
      text: {
        ko: "에이전트 관리자나 오너가 에이전트마다 고르고, 다음에 뜨는 worker부터 적용된다.",
        en: "An agent manager or an owner picks it for each agent. It applies from the next worker that starts.",
        ja: "エージェント管理者かオーナーがエージェントごとに選び、次に起動する worker から適用されます。",
      },
    },
    {
      title: {
        ko: "노드에 필요한 것",
        en: "What the nodes need",
        ja: "ノードに必要なもの",
      },
      text: {
        ko: "가벼움은 따로 준비할 것이 없다.\n표준은 노드에 gVisor가 있어야 한다.\n전용 VM은 가상화를 지원하는 노드와 Kata가 있어야 고를 수 있다.",
        en: "Light needs no preparation.\nStandard needs gVisor on the nodes.\nDedicated VM can be picked only with nodes that support virtualization and with Kata.",
        ja: "軽量は特別な準備がいりません。\n標準はノードに gVisor が必要です。\n専用VMは、仮想化に対応したノードと Kata がある場合だけ選べます。",
      },
    },
    {
      title: {
        ko: "준비가 안 됐다면",
        en: "If the nodes are not ready",
        ja: "準備ができていないとき",
      },
      text: {
        ko: "전용 VM을 쓸 수 없으면 gVisor가 있는 설치에서는 표준으로 뜨고, 세션 화면과 관리자에게 가는 Slack DM으로 알린다. gVisor도 없으면 세션이 뜨지 않고 기다린다. 표준인 에이전트는 gVisor가 없으면 가벼움과 같은 수준으로 뜬다.",
        en: "If a dedicated VM is not available but gVisor is, the session starts at Standard; its page says so and managers get a Slack DM. If gVisor is missing too, the session waits. An agent set to Standard runs the same as Light without gVisor.",
        ja: "専用VMが使えないとき、gVisor がある設置では標準で起動し、セッションの画面と管理者への Slack DM で知らせます。gVisor もなければ、セッションは起動せずに待ちます。標準のエージェントは、gVisor がなければ軽量と同じレベルで動きます。",
      },
    },
    {
      title: {
        ko: "설치가 최저 수준을 정했다면",
        en: "If the installation sets a lowest level",
        ja: "設置が最低レベルを決めているとき",
      },
      text: {
        ko: "그보다 낮은 에이전트도 그 수준으로 뜬다. 그 수준을 쓸 수 없으면 세션은 뜨지 않고 기다린다.",
        en: "Agents set lower also run at that level. If that level is not available, sessions wait instead of starting.",
        ja: "それより低いエージェントも、そのレベルで起動します。そのレベルが使えなければ、セッションは起動せずに待ちます。",
      },
    },
    {
      title: { ko: "예", en: "Example", ja: "例" },
      text: {
        ko: "문의를 분류하는 에이전트는 표준으로 둔다. 바깥에서 받은 코드를 돌려 보는 에이전트는 전용 VM으로 둔다.",
        en: "Keep an agent that sorts inquiries at Standard. Put an agent that runs code from outside in a Dedicated VM.",
        ja: "問い合わせを振り分けるエージェントは標準にします。外部から受け取ったコードを動かすエージェントは専用VMにします。",
      },
    },
  ],
} as const;
