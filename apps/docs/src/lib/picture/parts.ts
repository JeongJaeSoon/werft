import type { Locale } from "../i18n";

/**
 * Words in every language of the site: `code` in backticks, one line per \n,
 * and \u200b where a long Japanese name may break.
 */
export type Text = Record<Locale, string>;

/** What a part is for, when it runs, what its absence changes and one story. */
export interface Guide {
  why: Text;
  when: Text;
  without: { label: Text; text: Text };
  example: Text;
}

export interface Part {
  /** Its drawing: a symbol of `components/picture/art.tsx`. */
  art: string;
  name: Text;
  /** The name it has in the cluster, or the product behind it. */
  code?: string;
  /** How many run. */
  count?: Text;
  about: Text | Guide;
  /** The page that describes it, and the heading's Korean anchor. */
  to?: `/${string}`;
}

const SH = "/run-server/self-hosting";
export const OFF: Text = {
  ko: "기본 꺼짐",
  en: "Off by default",
  ja: "既定はオフ",
};
const times = (n: number): Text => ({
  ko: `×${n}`,
  en: `×${n}`,
  ja: `×${n}`,
});

/** Every part a picture can show: its drawing, words and page, in one place. */
export const PARTS = {
  "slack-user": {
    art: "incoming",
    name: { ko: "Slack", en: "Slack", ja: "Slack" },
    about: {
      ko: "멘션과 답글, 버튼 응답을 API 서버로 보낸다. 답과 작업 결과는 같은 스레드에 올라온다.",
      en: "Sends mentions, replies and button presses to the API server. Answers and results come back in the same thread.",
      ja: "メンションと返信、ボタンの操作を API サーバーへ送ります。答えと作業の結果は同じスレッドに届きます。",
    },
    to: "/integrations/slack-use",
  },
  web: {
    art: "web",
    name: {
      ko: "웹 콘솔·API",
      en: "Web console and API",
      ja: "Webコンソール\u200b・API",
    },
    about: {
      ko: "웹에서 에이전트와 대화하고 세션과 설정을 관리한다. 화면은 API 서버가 내준다. 개발자는 HTTP API로 같은 세션을 다룬다.",
      en: "Talk with agents on the web and manage sessions and settings. The API server serves the console. Developers work with the same sessions through the HTTP API.",
      ja: "Web でエージェントと会話し、セッションと設定を管理します。画面は API サーバーが配信します。開発者は HTTP API で同じセッションを扱います。",
    },
    to: "/sessions/start",
  },
  api: {
    art: "api",
    name: { ko: "API 서버", en: "API server", ja: "API サーバー" },
    code: "api",
    count: times(2),
    about: {
      ko: "들어오는 요청을 받아 권한을 판정한다. Slack과 GitHub의 알림을 받고 웹 콘솔을 내준다. egress proxy가 물으면 요청을 허가할지와 붙일 키를 알려 준다. 세션 제목을 짓는 모델 호출도 egress proxy를 지난다.",
      en: "Takes every incoming request and decides whether it is allowed. It receives events from Slack and GitHub and serves the web console. When the egress proxy asks, it says whether a request may go out and which key to attach. Its own model calls, such as naming a session, also go through the egress proxy.",
      ja: "届いたリクエストを受け取り、権限を判定します。Slack と GitHub の通知を受け取り、Webコンソールを配信します。egress proxy から問い合わせを受けると、リクエストを許可するかどうかと、付けるキーを答えます。セッションのタイトルを付けるモデル呼び出しも egress proxy を通ります。",
    },
    to: `${SH}/explanation/outbound-traffic#server`,
  },
  slack: {
    art: "slack",
    name: {
      ko: "Slack 담당 서버",
      en: "Slack server",
      ja: "Slack 担当サーバー",
    },
    code: "slack",
    count: times(1),
    about: {
      ko: "받은 글을 나누고 답과 알림을 Slack에 올린다. 일할 세션을 만들고, 시각이 된 루틴도 시작한다. Slack 토큰은 이 서버와 API 서버가 쓴다.",
      en: "Sorts incoming messages and posts answers and notices to Slack. It creates the sessions that do the work and starts routines when they are due. Only this server and the API server use the Slack tokens.",
      ja: "届いたメッセージを振り分け、答えと通知を Slack に投稿します。作業するセッションを作り、時刻になったルーティンも始めます。Slack トークンはこのサーバーと API サーバーが使います。",
    },
    to: "/integrations/slack",
  },
  scheduler: {
    art: "scheduler",
    name: { ko: "스케줄러", en: "Scheduler", ja: "スケジューラー" },
    code: "scheduler",
    count: times(1),
    about: {
      ko: "세션마다 실행 격리 수준을 정해 worker를 띄우고, 끝난 worker를 치운다. worker를 만드는 권한은 worker가 뜨는 네임스페이스에서만 통한다.",
      en: "Settles each session's execution isolation level, starts its worker and removes the worker when it ends. Its permission to create workers holds only in the namespaces where workers run.",
      ja: "セッションごとに実行の分離レベルを決めて worker を起動し、終わった worker を片付けます。worker を作る権限は、worker が動く名前空間でだけ使えます。",
    },
    to: `${SH}/explanation/isolation#scheduler-루프와-pass-순서`,
  },
  runtime: {
    art: "decision",
    name: { ko: "응답 서버", en: "Response server", ja: "応答サーバー" },
    code: "conversation-runtime",
    count: times(1),
    about: {
      ko: "멘션과 개인 대화를 읽고 바로 답할지, 답하지 않을지, 세션을 열어 일할지 정한다. 명령을 실행하거나 파일을 고치는 도구는 없다. 데이터베이스에 직접 닿지 않고, 바깥으로는 egress proxy로만 나간다.",
      en: "Reads mentions and direct messages, then decides whether to answer now, stay silent or open a session to do the work. It has no tool that runs commands or changes files. It never reaches the database directly and goes out only through the egress proxy.",
      ja: "メンションと1対1の会話を読み、すぐに答えるか、答えないか、セッションを開いて作業するかを決めます。コマンドを実行したりファイルを変更したりするツールはありません。データベースには直接つながらず、外へは egress proxy だけを通ります。",
    },
    to: `${SH}/capacity#conversation-runtime-pod`,
  },
  proxy: {
    art: "proxy",
    name: { ko: "egress proxy", en: "Egress proxy", ja: "egress proxy" },
    code: "egress-proxy",
    count: times(2),
    about: {
      ko: "worker와 응답 서버가 바깥으로 나가는 하나뿐인 길이다. 바깥으로 나가는 요청은 API 서버에 허가를 묻고, 허용된 요청에만 필요한 키를 붙인다. 누가 어디에 접속했는지 기록한다. worker가 API 서버에 갈 때도 여기를 지난다.",
      en: "The only way out for workers and the response server. It asks the API server before a request leaves, attaches the key it needs only when the request is allowed, and records who connected where. Workers also pass through it to reach the API server.",
      ja: "worker と応答サーバーが外へ出る唯一の道です。外へ出るリクエストは API サーバーに許可を確認し、許可されたものにだけ必要なキーを付けます。誰がどこに接続したかも記録します。worker が API サーバーへ行くときもここを通ります。",
    },
    to: `${SH}/explanation/isolation#forward-proxy와-허용-목록`,
  },
  reconciler: {
    art: "reconciler",
    name: { ko: "reconciler", en: "Reconciler", ja: "reconciler" },
    code: "reconciler",
    count: times(1),
    about: {
      why: {
        ko: "때가 되면 해야 하지만 아무도 요청하지 않는 일을 스스로 찾아 처리한다.",
        en: "It finds work that falls due without anyone asking for it, and does it.",
        ja: "時が来たら必要になるのに誰も頼まない仕事を、自分で見つけて処理します。",
      },
      when: {
        ko: "늘 켜져 있고 10초마다 살핀다. 응답이 끊긴 worker의 세션을 정리하고, 기한이 지난 승인 요청을 끝낸다. 기다리던 PR이 병합되거나 정한 시각이 되면 에이전트를 깨운다.",
        en: "It is always on and looks every 10 seconds. It settles the sessions of workers that stopped responding and ends approval requests past their deadline. When a pull request an agent waits for is merged, or a set time comes, it wakes the agent.",
        ja: "常に動いていて、10秒ごとに確認します。応答が途切れた worker のセッションを整理し、期限を過ぎた承認リクエストを終わらせます。待っていた PR がマージされるか、決めた時刻になると、エージェントを起こします。",
      },
      without: {
        label: { ko: "멈추면", en: "If it stops", ja: "止まると" },
        text: {
          ko: "때가 된 일이 밀린다. 할 일은 데이터베이스에 남아 있어, 다시 켜지면 이어서 처리한다.",
          en: "Work that is due waits. It is still in the database, so the reconciler carries on when it is back.",
          ja: "時が来た仕事がたまります。仕事はデータベースに残っているので、再び動き始めると続きを処理します。",
        },
      },
      example: {
        ko: "worker가 돌던 노드가 꺼져 30초 동안 신호가 없었다. reconciler가 그 worker의 권한을 끊고, 아직 시작하지 않은 글은 새 worker가 이어받게 한다.",
        en: "A worker's node went down, and nothing was heard from the worker for 30 seconds. The reconciler takes its rights away and lets a new worker pick up the messages not yet started.",
        ja: "worker が動いていたノードが落ち、30秒間信号がありませんでした。reconciler はその worker の権限を取り消し、まだ始めていないメッセージを新しい worker に引き継がせます。",
      },
    },
    to: `${SH}/explanation/isolation#reconciler와-도구-호출-투영`,
  },
  cron: {
    art: "cron",
    name: {
      ko: "정리 작업(CronJob)",
      en: "Cleanup jobs (CronJob)",
      ja: "整理ジョブ（CronJob）",
    },
    count: times(3),
    about: {
      why: {
        ko: "오래 걸리는 정리 세 가지를 정한 시각에 한 번씩 한다.",
        en: "Three long cleanups each run once at a set time.",
        ja: "時間のかかる三つの整理を、決めた時刻に一度ずつ行います。",
      },
      when: {
        ko: "매일 06:00 삭제한 세션의 내용 삭제\n일요일 04:00 쓰지 않는 checkpoint 삭제\n일요일 05:00 오래 쉰 세션의 기록 옮기기\n시각은 설치할 때 바꿀 수 있다. 기록 옮기기는 기본으로 대상을 세기만 한다.",
        en: "Daily at 06:00: clear the content of deleted sessions\nSundays at 04:00: delete checkpoints no longer used\nSundays at 05:00: move the events of long-idle sessions\nThe times can be changed at installation. By default, the move only counts what it would move.",
        ja: "毎日 06:00 削除したセッションの内容を削除\n日曜 04:00 使わない checkpoint を削除\n日曜 05:00 長く休んでいるセッションの記録を移動\n時刻は設置時に変えられます。記録の移動は、既定では対象を数えるだけです。",
      },
      without: {
        label: { ko: "멈추면", en: "If they stop", ja: "止まると" },
        text: {
          ko: "삭제할 것이 남아 저장 공간을 더 쓴다. 세션을 여는 데는 지장이 없다.",
          en: "What should be deleted stays and takes up storage. Opening sessions is not affected.",
          ja: "削除するはずのものが残り、保存容量を使います。セッションを開くことには影響しません。",
        },
      },
      example: {
        ko: "오너가 숨긴 대화의 삭제를 예약했다. 7일이 지나면, 하루 한 번 도는 정리 작업이 그 대화에서 연 세션의 내용을 삭제한다.",
        en: "An owner scheduled a hidden conversation for deletion. After 7 days, the daily job clears the content of the sessions opened from it.",
        ja: "オーナーが非表示の会話の削除を予約しました。7日が過ぎると、1日1回動くジョブが、その会話から開いたセッションの内容を削除します。",
      },
    },
    to: `${SH}/backup-and-restore#kubernetes-설치`,
  },
  metrics: {
    art: "metrics",
    name: { ko: "지표(metrics)", en: "Metrics", ja: "メトリクス" },
    count: OFF,
    about: {
      why: {
        ko: "회사의 모니터링 도구에서 Werft 전체의 상태를 보고 경보를 걸 수 있게 한다.",
        en: "It lets your monitoring tool show how all of Werft is doing and raise alerts.",
        ja: "会社の監視ツールで Werft 全体の状態を見て、アラートを設定できるようにします。",
      },
      when: {
        ko: "켜 두면 Prometheus 같은 수집기가 읽으러 올 때마다 자리를 기다리는 세션 수 같은 숫자를 내준다.",
        en: "Once on, it gives numbers such as how many sessions wait for capacity each time a collector like Prometheus reads it.",
        ja: "オンにすると、Prometheus のようなコレクターが読みに来るたびに、空きを待つセッション数などの数値を返します。",
      },
      without: {
        label: { ko: "꺼 두면", en: "While it is off", ja: "オフのとき" },
        text: {
          ko: "세션과 대화는 그대로 돈다. 콘솔에서 모니터링 도구로 보내는 길은 따로 있다.",
          en: "Sessions and conversations run as usual. The console has a separate way to send data to a monitoring tool.",
          ja: "セッションと会話はそのまま動きます。コンソールから監視ツールへ送る道は別にあります。",
        },
      },
      example: {
        ko: "세션이 15분 넘게 자리를 기다리면 운영자에게 경보가 가게 한다. 노드가 모자란 것을 일찍 안다.",
        en: "Alert the operator when sessions wait for capacity for more than 15 minutes, so a shortage of nodes is noticed early.",
        ja: "セッションが15分を超えて空きを待つと、運用者にアラートが届くようにします。ノードの不足に早く気づけます。",
      },
    },
    to: `${SH}/collect-metrics`,
  },
  prepull: {
    art: "prepull",
    name: {
      ko: "worker 이미지 미리 받기",
      en: "Worker image pre-pull",
      ja: "worker イメージの事前取得",
    },
    code: "worker-prepull",
    count: OFF,
    about: {
      why: {
        ko: "worker 이미지는 받는 크기가 약 750MB다. 미리 받아 두면 새 노드의 첫 세션이 다운로드를 기다리지 않는다.",
        en: "The worker image is about 750 MB to download. Pulled ahead of time, it does not hold up the first session on a new node.",
        ja: "worker イメージのダウンロードサイズは約 750MB です。先に取得しておくと、新しいノードの最初のセッションがダウンロードを待ちません。",
      },
      when: {
        ko: "켜 두면 worker 노드마다 이미지를 받고, 업그레이드할 때도 새 이미지를 받는다. 이미지는 노드가 직접 받으므로 egress proxy를 지나지 않는다.",
        en: "Once on, every worker node pulls the image, and pulls the new one at each upgrade. Nodes pull images themselves, not through the egress proxy.",
        ja: "オンにすると worker のノードごとにイメージを取得し、アップグレードのときも新しいイメージを取得します。イメージはノードが直接取得するため、egress proxy は通りません。",
      },
      without: {
        label: { ko: "꺼 두면", en: "While it is off", ja: "オフのとき" },
        text: {
          ko: "새 노드의 첫 세션이 이미지를 받는 동안 기다린다. 켜면 노드마다 디스크를 약 1.9GB 쓴다.",
          en: "The first session on a new node waits for the image. When on, the image takes about 1.9 GB of disk on every node.",
          ja: "新しいノードの最初のセッションは、イメージの取得を待ちます。オンにすると、ノードごとに約 1.9GB のディスクを使います。",
        },
      },
      example: {
        ko: "아침마다 노드를 늘리는 회사가 이 기능을 켰다. 출근한 뒤의 첫 세션도 이미지를 기다리지 않는다.",
        en: "A company that adds nodes every morning turned this on. The first session of the day does not wait for the image either.",
        ja: "毎朝ノードを増やす会社がこの機能をオンにしました。出社後の最初のセッションもイメージを待ちません。",
      },
    },
    to: `${SH}/kubernetes#4-설치와-rollout`,
  },
  worker: {
    art: "execution",
    name: { ko: "worker", en: "Worker", ja: "worker" },
    code: "worker",
    count: {
      ko: "세션마다 하나",
      en: "One per session",
      ja: "セッション\u200bごとに1つ",
    },
    about: {
      ko: "맡은 일을 실제로 한다. 명령을 실행하고, 파일을 만들거나 고치고, MCP 도구와 스킬을 쓴다. 저장소 없이 시작할 수 있고, 필요하면 도중에 저장소를 붙여 PR을 올린다. 진짜 키는 없고 그 실행에만 통하는 토큰을 쓴다.",
      en: "Does the work it is given. It runs commands, creates and edits files, and uses MCP tools and skills. It can start without a repository, attach one along the way and open a pull request. It holds no real keys, only a token that works for that run.",
      ja: "任された仕事を実際に行います。コマンドを実行し、ファイルを作成・変更し、MCP ツールとスキルを使います。リポジトリなしで始められ、必要なら途中でリポジトリを追加して PR を出します。本物のキーは持たず、その実行でだけ使えるトークンを使います。",
    },
    to: `${SH}/explanation/isolation#worker-컨테이너-환경과-프로세스-격리`,
  },
  disk: {
    art: "disk",
    name: {
      ko: "세션 디스크",
      en: "Session disk",
      ja: "セッションの\u200bディスク",
    },
    about: {
      ko: "작업 중인 파일과 받은 저장소가 있다. 세션이 멈춘 뒤 기본 24시간 동안 남는다.",
      en: "Holds the files being worked on and the repositories that were fetched. It stays for 24 hours by default after the session stops.",
      ja: "作業中のファイルと取得したリポジトリがあります。セッションが止まった後、既定で24時間残ります。",
    },
    to: `${SH}/reference/storage#backend별-workspace`,
  },
  "docker-worker": {
    art: "docker-worker",
    name: {
      ko: "Docker를 쓰는 worker",
      en: "Worker with Docker",
      ja: "Docker を使う worker",
    },
    count: OFF,
    about: {
      why: {
        ko: "시험에 데이터베이스 컨테이너를 띄우는 저장소처럼 Docker가 있어야 하는 일이 있다. 보통 worker에는 Docker socket을 주지 않는다.",
        en: "Some work needs Docker, such as a repository whose tests start a database container. An ordinary worker is not given the Docker socket.",
        ja: "テストでデータベースのコンテナを起動するリポジトリのように、Docker が必要な仕事があります。通常の worker には Docker socket を渡しません。",
      },
      when: {
        ko: "저장소의 설정이 Docker를 켜면 세션마다 전용 VM을 하나 띄우고, 그 안에서만 Docker를 돌린다. 에이전트 관리자가 막을 수 있다.",
        en: "When a repository's settings turn Docker on, each session gets a dedicated VM and Docker runs only inside it. An agent manager can block it.",
        ja: "リポジトリの設定で Docker をオンにすると、セッションごとに専用VMを1つ起動し、その中でだけ Docker を動かします。エージェント管理者が止めることもできます。",
      },
      without: {
        label: {
          ko: "지금 켜 두면",
          en: "If you turn it on now",
          ja: "今オンにすると",
        },
        text: {
          ko: "세션이 뜰 네임스페이스와 규칙이 만들어진다. 세션은 Docker 없이 뜬다.",
          en: "The namespace and rules for these sessions are created. Sessions start without Docker.",
          ja: "セッションが動く名前空間とルールが作られます。セッションは Docker なしで起動します。",
        },
      },
      example: {
        ko: "저장소의 시험이 `docker compose up`으로 데이터베이스를 띄운다. 지원되면 에이전트가 그 시험까지 돌려 보고 PR을 올릴 수 있다.",
        en: "A repository's tests start a database with `docker compose up`. Once supported, an agent can run those tests too before it opens a pull request.",
        ja: "リポジトリのテストが `docker compose up` でデータベースを起動します。対応後は、エージェントがそのテストまで実行してから PR を出せます。",
      },
    },
    to: `${SH}/explanation/isolation#docker-session`,
  },
  db: {
    art: "db",
    name: { ko: "데이터베이스", en: "Database", ja: "データベース" },
    code: "PostgreSQL",
    about: {
      ko: "대화와 세션 기록, 기억, 설정과 권한, 감사 기록, 사용량과 비용을 둔다. 비밀 값은 암호화해 둔다. 본체의 서버들은 여기에 적힌 것을 보고 다음 일을 이어 간다. worker와 응답 서버는 직접 닿지 않는다.",
      en: "Keeps conversations and session events, memory, settings and permissions, the audit log, and usage and costs. Secrets are stored encrypted. The control plane's servers carry on from what is written here. Workers and the response server never reach it directly.",
      ja: "会話とセッションの記録、メモリ、設定と権限、監査記録、使用量とコストを保存します。シークレットは暗号化して保存します。本体のサーバーは、ここに書かれた内容を見て次の仕事を続けます。worker と応答サーバーは直接つながりません。",
    },
    to: `${SH}/reference/database`,
  },
  files: {
    art: "files",
    name: {
      ko: "파일 저장소",
      en: "File storage",
      ja: "ファイル\u200bストレージ",
    },
    code: "S3",
    about: {
      ko: "세션의 파일과 checkpoint, 옮겨 온 세션 기록, 삭제 기록을 둔다. 감사 기록의 사본도 둘 수 있다. API 서버가 요청마다 서명하므로 worker에는 파일 저장소의 키가 없다.",
      en: "Keeps session files and checkpoints, archived session events and the records of deletions. It can also hold a copy of the audit log. The API server signs each request, so workers have no key to it.",
      ja: "セッションのファイルと checkpoint、移動したセッションの記録、削除の記録を保存します。監査記録のコピーも置けます。API サーバーがリクエストごとに署名するため、worker にはファイルストレージのキーがありません。",
    },
    to: `${SH}/prepare-storage#2-checkpoint-bucket-준비`,
  },
  github: {
    art: "github",
    name: { ko: "GitHub", en: "GitHub", ja: "GitHub" },
    about: {
      ko: "worker가 저장소를 받을 때는 egress proxy가 로그인을 붙인다. `git push`는 API 서버가 받아 검사한 뒤 GitHub App의 이름으로 보낸다. 저장소의 알림도 API 서버가 받는다.",
      en: "When a worker fetches a repository, the egress proxy attaches the credentials. The API server takes each `git push`, checks it and sends it in the GitHub App's name. It also receives events from the repositories.",
      ja: "worker がリポジトリを取得するときは、egress proxy が認証情報を付けます。`git push` は API サーバーが受け取って検査し、GitHub App の名前で送ります。リポジトリの通知も API サーバーが受け取ります。",
    },
    to: "/integrations/github",
  },
  models: {
    art: "models",
    name: {
      ko: "모델 회사",
      en: "Model provider",
      ja: "モデル\u200bプロバイダー",
    },
    about: {
      ko: "worker와 응답 서버, API 서버가 egress proxy를 거쳐 모델을 부른다. 주소와 키는 설치한 쪽이 등록하고, 키는 egress proxy가 붙인다.",
      en: "Workers, the response server and the API server call models through the egress proxy. You register the address and key, and the egress proxy attaches the key.",
      ja: "worker と応答サーバー、API サーバーが egress proxy を通ってモデルを呼び出します。アドレスとキーは設置した側が登録し、キーは egress proxy が付けます。",
    },
    to: `${SH}/model-connections`,
  },
  mcp: {
    art: "mcp",
    name: { ko: "MCP 서버", en: "MCP servers", ja: "MCP サーバー" },
    about: {
      ko: "worker가 egress proxy를 거쳐, 연결한 서비스의 도구를 부른다. 등록한 자격 증명은 egress proxy가 붙인다.",
      en: "Workers call the tools of connected services through the egress proxy, which attaches the registered credentials.",
      ja: "worker が egress proxy を通って、接続したサービスのツールを呼び出します。登録した認証情報は egress proxy が付けます。",
    },
    to: "/agents/mcp-servers#workspace-mcp-servers",
  },
  packages: {
    art: "packages",
    name: {
      ko: "패키지 저장소",
      en: "Package registries",
      ja: "パッケージ\u200bレジストリ",
    },
    about: {
      ko: "npm, PyPI, Go 같은 공개 패키지를 받는다. 악성으로 알려진 버전은 받지 않고, 새 버전은 기본 7일이 지나야 받는다.",
      en: "Public packages from registries such as npm, PyPI and Go. Versions known to be malicious are refused, and a new version can be fetched once it is 7 days old by default.",
      ja: "npm、PyPI、Go などの公開パッケージを取得します。悪意があると知られているバージョンは取得せず、新しいバージョンは既定で7日が過ぎてから取得します。",
    },
    to: `${SH}/explanation/outbound-traffic#packages`,
  },
  sites: {
    art: "sites",
    name: { ko: "외부 사이트", en: "Websites", ja: "外部サイト" },
    about: {
      ko: "워크스페이스 오너가 연 주소에만 접속한다. 기본은 막힘이다.",
      en: "Workers connect only to addresses a workspace owner has opened. By default they are blocked.",
      ja: "ワークスペースのオーナーが開いたアドレスにだけ接続します。既定ではブロックされています。",
    },
    to: "/agents/network-access",
  },
  login: {
    art: "login",
    name: {
      ko: "회사 로그인 서비스",
      en: "Company sign-in service",
      ja: "会社の\u200bログイン\u200bサービス",
    },
    about: {
      ko: "SSO를 켜면 API 서버가 회사의 로그인 서비스(OIDC)로 본인을 확인한다.",
      en: "With SSO on, the API server verifies people through your company's sign-in service (OIDC).",
      ja: "SSO をオンにすると、API サーバーが会社のログインサービス（OIDC）で本人を確認します。",
    },
    to: `${SH}/sso`,
  },
  monitoring: {
    art: "monitoring",
    name: { ko: "모니터링 도구", en: "Monitoring tool", ja: "監視ツール" },
    about: {
      ko: "연결하면 로그, 메트릭, 트레이스를 Datadog 같은 도구로 보낸다.",
      en: "Once connected, logs, metrics and traces are sent to a tool such as Datadog.",
      ja: "接続すると、ログ、メトリクス、トレースを Datadog などのツールへ送ります。",
    },
    to: `${SH}/observability#모니터링-연동`,
  },
  kms: {
    art: "kms",
    name: { ko: "AWS KMS", en: "AWS KMS", ja: "AWS KMS" },
    about: {
      ko: "연결하면 저장한 비밀 값을 여는 키를 AWS KMS가 맡는다.",
      en: "Once connected, AWS KMS holds the key that opens stored secrets.",
      ja: "接続すると、保存したシークレットを開くキーを AWS KMS が管理します。",
    },
  },
} satisfies Record<string, Part>;

export type PartId = keyof typeof PARTS;

export const partIds = Object.keys(PARTS) as PartId[];

export const partOf = (id: PartId): Part => PARTS[id];
