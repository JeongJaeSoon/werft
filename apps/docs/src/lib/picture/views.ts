import type { PartId, Text } from "./parts";

export interface Step {
  title: Text;
  text: Text;
  /** Places in `WIRES`; their ends light up too. */
  wires: number[];
  /** Parts to light that no wire of this step reaches. */
  parts?: PartId[];
}

export interface View {
  name: Text;
  lead: Text;
  /** Its steps happen in order. */
  ordered?: boolean;
  tone: "blue" | "green" | "purple";
  /** The wires a phone draws before a step is picked. */
  main: number[];
  steps: Step[];
}

/** The tabs of the window, in order. */
export const VIEWS = {
  incoming: {
    name: { ko: "요청 접수", en: "Request in", ja: "リクエストの\u200b受付" },
    lead: {
      ko: "Slack이나 웹에서 보낸 말을 API 서버가 받는다.",
      en: "The API server receives what people send from Slack or the web.",
      ja: "Slack や Web から送られたメッセージを API サーバーが受け取ります。",
    },
    ordered: true,
    tone: "blue",
    main: [0, 1, 3, 4],
    steps: [
      {
        title: {
          ko: "요청 받기",
          en: "Receive the request",
          ja: "リクエストを受け取る",
        },
        text: {
          ko: "Slack에서는 멘션과 답글, 버튼 응답이 온다. 웹 콘솔과 API로는 대화와 세션, 설정을 주고받는다.",
          en: "Slack sends mentions, replies and button presses. The web console and the API carry conversations, sessions and settings.",
          ja: "Slack からはメンションと返信、ボタンの操作が届きます。Webコンソールと API では会話とセッション、設定をやり取りします。",
        },
        wires: [0, 1],
      },
      {
        title: {
          ko: "권한 확인",
          en: "Check permission",
          ja: "権限を確認する",
        },
        text: {
          ko: "API 서버가 권한을 확인하고 받은 말을 데이터베이스에 적는다.",
          en: "The API server checks permission and writes the message to the database.",
          ja: "API サーバーが権限を確認し、届いたメッセージをデータベースに書き込みます。",
        },
        wires: [3],
      },
      {
        title: {
          ko: "대화 정리",
          en: "Sort the conversation",
          ja: "会話を整理する",
        },
        text: {
          ko: "Slack 담당 서버가 기록을 꺼내 글을 나눈다. 본체의 서버들은 데이터베이스에 남긴 기록을 보고 일을 이어 간다.",
          en: "The Slack server picks up the record and sorts the message. The control plane's servers carry on from what is written in the database.",
          ja: "Slack 担当サーバーが記録を取り出し、メッセージを振り分けます。本体のサーバーは、データベースに残した記録を見て仕事を続けます。",
        },
        wires: [4],
      },
    ],
  },
  decision: {
    name: { ko: "대화 판단", en: "Decision", ja: "会話の判断" },
    lead: {
      ko: "바로 답하거나, 답하지 않거나, 세션을 열어 작업한다.",
      en: "Answer now, stay silent, or open a session and do the work.",
      ja: "すぐに答えるか、答えないか、セッションを開いて作業します。",
    },
    ordered: true,
    tone: "blue",
    main: [5, 6, 7],
    steps: [
      {
        title: { ko: "맥락 읽기", en: "Read the context", ja: "文脈を読む" },
        text: {
          ko: "응답 서버가 egress proxy를 거쳐 API 서버에서 말을 받는다. 스레드, 채널 요약, 지난 대화와 저장소, PR, CI 결과를 읽을 수 있다.",
          en: "The response server gets the message from the API server through the egress proxy. It can read the thread, the channel summary, past conversations, repositories, pull requests and CI results.",
          ja: "応答サーバーが egress proxy を通って API サーバーからメッセージを受け取ります。スレッド、チャンネルの要約、過去の会話、リポジトリ、PR、CI の結果を読めます。",
        },
        wires: [5, 6],
      },
      {
        title: {
          ko: "모델에 묻기",
          en: "Ask the model",
          ja: "モデルに尋ねる",
        },
        text: {
          ko: "응답 서버가 egress proxy를 거쳐 모델을 부른다.",
          en: "The response server calls the model through the egress proxy.",
          ja: "応答サーバーが egress proxy を通ってモデルを呼び出します。",
        },
        wires: [5, 7],
      },
      {
        title: {
          ko: "결정 돌려주기",
          en: "Return the decision",
          ja: "決定を返す",
        },
        text: {
          ko: "egress proxy를 거쳐 API 서버에 결정을 돌려준다.",
          en: "The decision goes back to the API server through the egress proxy.",
          ja: "egress proxy を通って API サーバーに決定を返します。",
        },
        wires: [5, 6],
      },
    ],
  },
  reply: {
    name: { ko: "바로 답변", en: "Quick answer", ja: "すぐに回答" },
    lead: {
      ko: "세션을 열지 않고 같은 대화에 답한다.",
      en: "The answer goes to the same conversation without opening a session.",
      ja: "セッションを開かずに、同じ会話で答えます。",
    },
    ordered: true,
    tone: "blue",
    main: [2, 1, 5, 6, 7],
    steps: [
      {
        title: {
          ko: "멘션 확인",
          en: "Check the mention",
          ja: "メンションを確認する",
        },
        text: {
          ko: "API 서버가 Slack 멘션을 확인하고 데이터베이스에 적는다.",
          en: "The API server checks the Slack mention and writes it to the database.",
          ja: "API サーバーが Slack のメンションを確認し、データベースに書き込みます。",
        },
        wires: [0, 3],
      },
      {
        title: {
          ko: "대화 정리",
          en: "Sort the conversation",
          ja: "会話を整理する",
        },
        text: {
          ko: "Slack 담당 서버가 기록을 꺼내 글을 나눈다.",
          en: "The Slack server picks up the record and sorts the message.",
          ja: "Slack 担当サーバーが記録を取り出し、メッセージを振り分けます。",
        },
        wires: [4],
      },
      {
        title: {
          ko: "답변 결정",
          en: "Decide to answer",
          ja: "答えを決める",
        },
        text: {
          ko: "응답 서버가 egress proxy를 거쳐 말을 받고 모델에 물어, 바로 답하기로 정한다.",
          en: "The response server gets the message through the egress proxy, asks the model and decides to answer now.",
          ja: "応答サーバーが egress proxy を通ってメッセージを受け取り、モデルに尋ねて、すぐに答えると決めます。",
        },
        wires: [5, 6, 7],
      },
      {
        title: {
          ko: "답변 보내기",
          en: "Send the answer",
          ja: "答えを送る",
        },
        text: {
          ko: "Slack 담당 서버가 같은 스레드에 답을 올린다. 웹에서 한 말에는 웹에서 답한다.",
          en: "The Slack server posts the answer in the same thread. A message from the web is answered on the web.",
          ja: "Slack 担当サーバーが同じスレッドに答えを投稿します。Web で送ったメッセージには Web で答えます。",
        },
        wires: [2, 1],
      },
    ],
  },
  work: {
    name: { ko: "작업 실행", en: "Doing the work", ja: "作業の実行" },
    lead: {
      ko: "에이전트가 맡은 일 하나를 세션이라고 한다.",
      en: "One piece of work given to an agent is a session.",
      ja: "エージェントに任せた一つの仕事をセッションと呼びます。",
    },
    ordered: true,
    tone: "green",
    main: [5, 6, 8, 11, 12],
    steps: [
      {
        title: {
          ko: "세션 열기",
          en: "Open a session",
          ja: "セッションを開く",
        },
        text: {
          ko: "응답 서버가 작업이 필요하다고 정하면 Slack 담당 서버가 세션을 만든다.",
          en: "When the response server decides that work is needed, the Slack server creates a session.",
          ja: "応答サーバーが作業が必要だと決めると、Slack 担当サーバーがセッションを作ります。",
        },
        wires: [5, 6, 3, 4],
      },
      {
        title: {
          ko: "worker 준비",
          en: "Start a worker",
          ja: "worker を用意する",
        },
        text: {
          ko: "스케줄러가 실행 격리 수준을 정하고 세션에 worker 하나를 띄운다.",
          en: "The scheduler settles the execution isolation level and starts one worker for the session.",
          ja: "スケジューラーが実行の分離レベルを決め、セッションに worker を1つ起動します。",
        },
        wires: [8],
      },
      {
        title: { ko: "맡은 일 처리", en: "Do the work", ja: "仕事を進める" },
        text: {
          ko: "worker가 모델과 도구로 문의를 분류하고, 문서를 만들고, 코드를 고친다. 저장소는 필요할 때만 받는다.",
          en: "The worker uses models and tools to sort inquiries, write documents or change code. It fetches a repository only when it needs one.",
          ja: "worker がモデルとツールを使って、問い合わせを振り分け、文書を作り、コードを修正します。リポジトリは必要なときだけ取得します。",
        },
        wires: [12, 11, 7, 13, 14, 15, 16],
      },
      {
        title: {
          ko: "필요할 때 승인 대기",
          en: "Wait for approval when needed",
          ja: "必要なときは承認を待つ",
        },
        text: {
          ko: "사람의 판단이 필요하면 Slack과 웹에 허용·거절 버튼을 띄우고 기다린다.",
          en: "When a person has to decide, it shows Allow and Deny buttons in Slack and on the web, and waits.",
          ja: "人の判断が必要なときは、Slack と Web に許可・拒否のボタンを出して待ちます。",
        },
        wires: [12, 6, 2, 1],
      },
      {
        title: {
          ko: "코드를 바꾼 경우",
          en: "If code changed",
          ja: "コードを変えた場合",
        },
        text: {
          ko: "보낼 커밋이 있으면 API 서버가 검사한 뒤 GitHub로 push한다.",
          en: "If there are commits to send, the API server checks them and pushes them to GitHub.",
          ja: "送るコミットがあれば、API サーバーが検査してから GitHub に push します。",
        },
        wires: [12, 6, 17],
      },
      {
        title: {
          ko: "결과 전달",
          en: "Deliver the result",
          ja: "結果を届ける",
        },
        text: {
          ko: "Slack 담당 서버가 결과를 올린다. 만든 파일도 세션에 남는다.",
          en: "The Slack server posts the result. Files the agent made stay with the session.",
          ja: "Slack 担当サーバーが結果を投稿します。作ったファイルもセッションに残ります。",
        },
        wires: [2, 18],
      },
      {
        title: {
          ko: "다음 대화에 이어서",
          en: "Carry on later",
          ja: "次の会話に続ける",
        },
        text: {
          ko: "기본 2분 동안 새 입력이 없으면 checkpoint를 남기고 worker가 내려간다. 새 말이 오면 새 worker가 이어 간다.",
          en: "After 2 minutes without new input by default, the worker saves a checkpoint and stops. When a new message comes, a new worker carries on.",
          ja: "既定で2分間新しい入力がなければ、checkpoint を残して worker が終了します。新しいメッセージが届くと、新しい worker が続きを進めます。",
        },
        wires: [12, 18],
      },
    ],
  },
  routine: {
    name: { ko: "정기 루틴", en: "Routine", ja: "定期\u200bルーティン" },
    lead: {
      ko: "사람이 맡겨 둔 일을 정해진 시각마다 시작한다.",
      en: "Work that people have set up starts each time it is due.",
      ja: "人が任せておいた仕事を、決まった時刻ごとに始めます。",
    },
    ordered: true,
    tone: "green",
    main: [4, 8, 12, 11, 6],
    steps: [
      {
        title: {
          ko: "세션 열기",
          en: "Open a session",
          ja: "セッションを開く",
        },
        text: {
          ko: "Slack 담당 서버가 응답 서버를 거치지 않고 바로 세션을 만든다.",
          en: "The Slack server creates a session directly, without the response server.",
          ja: "Slack 担当サーバーが応答サーバーを通さず、直接セッションを作ります。",
        },
        wires: [4],
      },
      {
        title: {
          ko: "worker 준비",
          en: "Start a worker",
          ja: "worker を用意する",
        },
        text: {
          ko: "스케줄러가 worker 하나를 띄운다.",
          en: "The scheduler starts one worker.",
          ja: "スケジューラーが worker を1つ起動します。",
        },
        wires: [8],
      },
      {
        title: { ko: "자동 실행", en: "Run unattended", ja: "自動で実行する" },
        text: {
          ko: "worker가 사람에게 승인을 묻지 않고 모델과 도구로 일한다. 승인이 필요한 호출은 바로 거절된다.",
          en: "The worker uses models and tools without asking anyone for approval. A call that needs approval is refused at once.",
          ja: "worker が人に承認を求めずに、モデルとツールで作業します。承認が必要な呼び出しはすぐに拒否されます。",
        },
        wires: [12, 6, 7, 13, 15, 11],
      },
      {
        title: { ko: "기록 남기기", en: "Keep the record", ja: "記録を残す" },
        text: {
          ko: "checkpoint와 세션 파일을 파일 저장소에 남긴다.",
          en: "Checkpoints and session files go to file storage.",
          ja: "checkpoint とセッションのファイルをファイルストレージに残します。",
        },
        wires: [12, 18],
      },
    ],
  },
  install: {
    name: {
      ko: "본체와 worker",
      en: "Control plane and workers",
      ja: "本体と worker",
    },
    lead: {
      ko: "Kubernetes에 Helm으로 설치한 구성이다. 새로 설치하면 worker를 만드는 권한이 본체의 키와 데이터베이스 접속 정보에 닿지 않도록 네임스페이스를 나눈다. 이렇게 나누기 전의 판으로 설치해 아직 worker를 옮기지 않은 곳과 worker 네임스페이스의 이름을 정하지 않은 GitOps 설치는 한 네임스페이스를 쓴다.",
      en: "This is an installation on Kubernetes with Helm. A new installation separates the namespaces so that the permission to create workers does not reach the control plane's keys and database credentials. Installations made with a version from before this split that have not moved their workers since, and GitOps installations that do not name the worker namespace, use a single namespace.",
      ja: "Kubernetes に Helm で設置した構成です。新しく設置すると、worker を作る権限が本体のキーやデータベースの接続情報に届かないように、名前空間を分けます。このように分ける前のバージョンで設置し、まだ worker を移していない環境と、worker の名前空間の名前を決めていない GitOps の設置では、一つの名前空間を使います。",
    },
    tone: "blue",
    main: [5, 6, 8, 11, 12, 9, 10],
    steps: [
      {
        title: { ko: "본체", en: "Control plane", ja: "本体" },
        text: {
          ko: "요청과 권한, 대화와 세션을 관리한다.",
          en: "Manages requests and permissions, conversations and sessions.",
          ja: "リクエストと権限、会話とセッションを管理します。",
        },
        wires: [5, 6],
        parts: ["slack", "scheduler"],
      },
      {
        title: { ko: "작업 공간", en: "Workspace", ja: "作業スペース" },
        text: {
          ko: "세션마다 worker 하나가 뜬다. 실행 격리 수준은 가벼움, 표준(gVisor), 전용 VM(Kata) 가운데 고른다.",
          en: "Each session gets one worker. The execution isolation level is Light, Standard (gVisor) or Dedicated VM (Kata).",
          ja: "セッションごとに worker が1つ起動します。実行の分離レベルは軽量、標準（gVisor）、専用VM（Kata）から選びます。",
        },
        wires: [8, 11, 12],
      },
      {
        title: {
          ko: "Docker 작업 공간",
          en: "Docker workspace",
          ja: "Docker 作業スペース",
        },
        text: {
          ko: "기본으로 꺼져 있다. 지금은 켜도 세션이 Docker 없이 뜬다.",
          en: "Off by default. For now, sessions start without Docker even when it is on.",
          ja: "既定ではオフです。現在はオンにしても、セッションは Docker なしで起動します。",
        },
        wires: [9, 10],
      },
      {
        title: {
          ko: "관리와 정리",
          en: "Upkeep and cleanup",
          ja: "管理と整理",
        },
        text: {
          ko: "reconciler는 늘 켜져 10초마다 살피고, 정리 작업은 정한 시각에 한 번씩 돈다. 지표와 worker 이미지 미리 받기는 기본으로 꺼져 있다.",
          en: "The reconciler is always on and looks every 10 seconds; the cleanup jobs each run once at a set time. Metrics and the worker image pre-pull are off by default.",
          ja: "reconciler は常に動いて10秒ごとに確認し、整理ジョブは決めた時刻に一度ずつ動きます。メトリクスと worker イメージの事前取得は、既定ではオフです。",
        },
        wires: [],
        parts: ["reconciler", "cron", "metrics", "prepull"],
      },
      {
        title: {
          ko: "컨테이너 이미지",
          en: "Container images",
          ja: "コンテナイメージ",
        },
        text: {
          ko: "API 서버, Slack 담당 서버, 스케줄러, reconciler, 지표, 정리 작업은 한 이미지를 쓴다. worker와 응답 서버도 한 이미지를 함께 쓴다. egress proxy의 이미지는 따로 있다. 이미지는 노드가 직접 받는다.",
          en: "The API server, Slack server, scheduler, reconciler, metrics and cleanup jobs share one image. Workers and the response server share another. The egress proxy has its own. Nodes pull images themselves.",
          ja: "API サーバー、Slack 担当サーバー、スケジューラー、reconciler、メトリクス、整理ジョブは1つのイメージを使います。worker と応答サーバーも1つのイメージを共有します。egress proxy のイメージは別です。イメージはノードが直接取得します。",
        },
        wires: [],
        parts: [
          "api",
          "slack",
          "scheduler",
          "reconciler",
          "metrics",
          "cron",
          "worker",
          "runtime",
          "proxy",
          "prepull",
        ],
      },
      {
        title: {
          ko: "단일 서버에 설치하면",
          en: "On a single server",
          ja: "単一サーバーに設置すると",
        },
        text: {
          ko: "Linux 한 대에서 Docker Compose로 돌린다. 네임스페이스와 gVisor가 없고, 세션마다 worker 컨테이너가 하나 뜬다.",
          en: "Docker Compose runs it on one Linux host. There are no namespaces and no gVisor, and each session gets one worker container.",
          ja: "Linux 一台の Docker Compose で動かします。名前空間と gVisor はなく、セッションごとに worker コンテナが1つ起動します。",
        },
        wires: [],
        parts: [
          "api",
          "slack",
          "scheduler",
          "reconciler",
          "runtime",
          "proxy",
          "worker",
        ],
      },
    ],
  },
  network: {
    name: {
      ko: "외부 연결과 키",
      en: "Connections and keys",
      ja: "外部接続と\u200bキー",
    },
    lead: {
      ko: "egress proxy가 바깥으로 나가는 요청마다 API 서버에 허가를 묻고 필요한 키를 붙인다.",
      en: "For each request that leaves, the egress proxy asks the API server for permission and attaches the key it needs.",
      ja: "外へ出るリクエストごとに、egress proxy が API サーバーに許可を確認し、必要なキーを付けます。",
    },
    tone: "green",
    main: [5, 6, 12, 7, 13, 14, 15, 16],
    steps: [
      {
        title: {
          ko: "worker와 응답 서버의 토큰",
          en: "Tokens of workers and the response server",
          ja: "worker と応答サーバーのトークン",
        },
        text: {
          ko: "worker의 토큰은 그 실행 동안만 통한다. worker와 응답 서버에는 진짜 키가 없고, 데이터베이스에 직접 닿지 않는다.",
          en: "A worker's token works only for that run. Workers and the response server hold no real keys and never reach the database directly.",
          ja: "worker のトークンはその実行の間だけ使えます。worker と応答サーバーは本物のキーを持たず、データベースにも直接つながりません。",
        },
        wires: [12, 5, 6],
      },
      {
        title: {
          ko: "모델과 서비스의 키",
          en: "Keys for models and services",
          ja: "モデルとサービスのキー",
        },
        text: {
          ko: "모델, MCP 서버, 등록한 API의 키는 데이터베이스에 암호화해 둔다. egress proxy가 키를 붙이고 접속을 기록한다.",
          en: "Keys for models, MCP servers and registered APIs are stored encrypted in the database. The egress proxy attaches them and records each connection.",
          ja: "モデル、MCP サーバー、登録した API のキーは、データベースに暗号化して保存します。egress proxy がキーを付け、接続を記録します。",
        },
        wires: [3, 7, 13, 14, 15],
      },
      {
        title: { ko: "Slack 토큰", en: "Slack tokens", ja: "Slack トークン" },
        text: {
          ko: "데이터베이스에 암호화해 두고 Slack 담당 서버와 API 서버가 쓴다.",
          en: "Stored encrypted in the database and used by the Slack server and the API server.",
          ja: "データベースに暗号化して保存し、Slack 担当サーバーと API サーバーが使います。",
        },
        wires: [4, 3],
      },
      {
        title: {
          ko: "GitHub App의 키",
          en: "The GitHub App's key",
          ja: "GitHub App のキー",
        },
        text: {
          ko: "본체만 갖고 있다. 저장소를 받을 때는 egress proxy가 로그인을 붙이고, 보낼 때는 API 서버가 커밋을 검사해 push한다.",
          en: "Only the control plane has it. When a repository is fetched, the egress proxy attaches the credentials. When commits are sent, the API server checks and pushes them.",
          ja: "本体だけが持っています。リポジトリを取得するときは egress proxy が認証情報を付け、送るときは API サーバーがコミットを検査して push します。",
        },
        wires: [16, 6, 17],
      },
      {
        title: {
          ko: "파일 저장소의 키",
          en: "The key to file storage",
          ja: "ファイルストレージのキー",
        },
        text: {
          ko: "본체만 갖고 있다. worker의 요청은 API 서버가 하나씩 서명한다.",
          en: "Only the control plane has it. The API server signs each request a worker makes.",
          ja: "本体だけが持っています。worker のリクエストには API サーバーが一つずつ署名します。",
        },
        wires: [18, 19],
      },
      {
        title: {
          ko: "선택 연결",
          en: "Optional connections",
          ja: "任意の接続",
        },
        text: {
          ko: "필요하면 회사 로그인 서비스, 모니터링 도구, AWS KMS를 연결한다.",
          en: "Connect a company sign-in service, a monitoring tool or AWS KMS if you need them.",
          ja: "必要に応じて、会社のログインサービス、監視ツール、AWS KMS を接続します。",
        },
        wires: [20, 21, 22],
      },
    ],
  },
  storage: {
    name: {
      ko: "데이터 보관",
      en: "Where data is kept",
      ja: "データの保存",
    },
    lead: {
      ko: "데이터베이스와 파일 저장소는 설치하는 쪽에서 준비한다.",
      en: "You provide the database and the file storage.",
      ja: "データベースとファイルストレージは、設置する側が用意します。",
    },
    tone: "purple",
    main: [3, 4, 19, 18, 12, 11],
    steps: [
      {
        title: {
          ko: "대화·답·기억",
          en: "Conversations, answers and memory",
          ja: "会話・答え・メモリ",
        },
        text: {
          ko: "데이터베이스에 삭제할 때까지 남는다.",
          en: "They stay in the database until they are deleted.",
          ja: "削除するまでデータベースに残ります。",
        },
        wires: [3, 4],
      },
      {
        title: {
          ko: "세션 기록",
          en: "Session events",
          ja: "セッションの記録",
        },
        text: {
          ko: "데이터베이스에 두고, 오래된 기록은 파일 저장소로 옮길 수 있다.",
          en: "They are kept in the database. Old ones can be moved to file storage.",
          ja: "データベースに保存します。古い記録はファイルストレージへ移動できます。",
        },
        wires: [3, 19],
        parts: ["cron"],
      },
      {
        title: {
          ko: "작업 파일과 checkpoint",
          en: "Working files and checkpoints",
          ja: "作業ファイルと checkpoint",
        },
        text: {
          ko: "세션 디스크는 세션이 멈춘 뒤 기본 24시간 동안 남는다. 파일 저장소에는 세션 파일과 최근 checkpoint 4개를 둔다.",
          en: "The session disk stays for 24 hours by default after the session stops. File storage keeps the session's files and its latest 4 checkpoints.",
          ja: "セッションのディスクは、セッションが止まった後、既定で24時間残ります。ファイルストレージにはセッションのファイルと最近の checkpoint 4つを保存します。",
        },
        wires: [11, 12, 18],
      },
      {
        title: { ko: "감사 기록", en: "Audit log", ja: "監査記録" },
        text: {
          ko: "데이터베이스에 계속 남고, 화면은 기본으로 90일분을 보여 준다. 파일 저장소에 사본을 남길 수 있다.",
          en: "It stays in the database, and the console shows the last 90 days by default. A copy can be kept in file storage.",
          ja: "データベースに残り続け、画面は既定で90日分を表示します。ファイルストレージにコピーを残せます。",
        },
        wires: [3],
        parts: ["reconciler", "files"],
      },
      {
        title: {
          ko: "사용량·비용·설정·권한",
          en: "Usage, costs, settings and permissions",
          ja: "使用量・コスト・設定・権限",
        },
        text: {
          ko: "데이터베이스에 남는다.",
          en: "They stay in the database.",
          ja: "データベースに残ります。",
        },
        wires: [3],
      },
      {
        title: { ko: "삭제 기록", en: "Deletion records", ja: "削除の記録" },
        text: {
          ko: "무엇을 언제 삭제했는지만 파일 저장소에 남긴다. 삭제한 내용은 남기지 않는다.",
          en: "File storage keeps only what was deleted and when, not the deleted content.",
          ja: "何をいつ削除したかだけをファイルストレージに残します。削除した内容は残しません。",
        },
        wires: [19],
      },
    ],
  },
} satisfies Record<string, View>;

export type ViewId = keyof typeof VIEWS;

export const viewIds = Object.keys(VIEWS) as ViewId[];

export const viewOf = (id: ViewId): View => VIEWS[id];

/** The tab a part opens in when it is pressed outside the window. */
export const HOME_VIEW: Record<PartId, ViewId> = {
  "slack-user": "incoming",
  web: "incoming",
  api: "incoming",
  slack: "reply",
  runtime: "decision",
  models: "decision",
  worker: "work",
  scheduler: "install",
  "docker-worker": "install",
  reconciler: "install",
  metrics: "install",
  prepull: "install",
  proxy: "network",
  github: "network",
  mcp: "network",
  packages: "network",
  sites: "network",
  login: "network",
  monitoring: "network",
  kms: "network",
  disk: "storage",
  cron: "storage",
  db: "storage",
  files: "storage",
};
