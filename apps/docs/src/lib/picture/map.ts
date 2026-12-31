import type { PartId, Text } from "./parts";

/** The map's own units: every box, zone and wire below is drawn in them. */
export const MAP = { width: 1040, height: 720 };

export type Box = readonly [x: number, y: number, w: number, h: number];

/** Where a part stands, and how wide its drawing is. */
export const BOXES: Record<PartId, readonly [...Box, art: number]> = {
  "slack-user": [26, 146, 110, 110, 78],
  web: [21, 307, 120, 110, 78],
  db: [254, 10, 175, 66, 66],
  files: [594, 10, 175, 66, 66],
  slack: [256, 145, 160, 110, 68],
  api: [453, 145, 124, 110, 68],
  scheduler: [240, 324, 128, 106, 64],
  runtime: [423, 324, 176, 106, 64],
  proxy: [650, 317, 144, 113, 71],
  reconciler: [238, 444, 122, 80, 29],
  cron: [391, 444, 112, 80, 29],
  metrics: [514, 444, 104, 80, 29],
  prepull: [642, 444, 160, 80, 29],
  worker: [306, 600, 126, 96, 57],
  disk: [460, 600, 110, 96, 57],
  "docker-worker": [646, 598, 146, 98, 57],
  github: [866, 147, 162, 68, 57],
  models: [866, 235, 162, 68, 57],
  mcp: [866, 323, 162, 68, 57],
  packages: [866, 411, 162, 68, 57],
  sites: [866, 499, 162, 68, 57],
  login: [23, 462, 151, 60, 29],
  monitoring: [23, 544, 125, 60, 29],
  kms: [23, 626, 125, 60, 29],
};

export type GroupId =
  | "core"
  | "workers"
  | "docker"
  | "people"
  | "stores"
  | "external"
  | "options";

export const GROUPS: Record<
  GroupId,
  { name: Text; namespace?: string; parts: PartId[] }
> = {
  core: {
    name: { ko: "본체", en: "Control plane", ja: "本体" },
    namespace: "werft",
    parts: [
      "api",
      "slack",
      "scheduler",
      "runtime",
      "proxy",
      "reconciler",
      "cron",
      "metrics",
      "prepull",
    ],
  },
  workers: {
    name: { ko: "작업 공간", en: "Workspace", ja: "作業スペース" },
    namespace: "werft-workers",
    parts: ["worker", "disk"],
  },
  docker: {
    name: {
      ko: "Docker 작업 공간",
      en: "Docker workspace",
      ja: "Docker 作業スペース",
    },
    namespace: "werft-docker",
    parts: ["docker-worker"],
  },
  people: {
    name: { ko: "사람이 쓰는 곳", en: "Where people work", ja: "人が使う場所" },
    parts: ["slack-user", "web"],
  },
  stores: {
    name: { ko: "저장 공간", en: "Storage", ja: "保存先" },
    parts: ["db", "files"],
  },
  external: {
    name: { ko: "외부 서비스", en: "Outside services", ja: "外部サービス" },
    parts: ["models", "mcp", "packages", "sites", "github"],
  },
  options: {
    name: { ko: "선택 연결", en: "Optional", ja: "任意の接続" },
    parts: ["login", "monitoring", "kms"],
  },
};

export const groupOf = (id: PartId) =>
  (Object.keys(GROUPS) as GroupId[]).find((group) =>
    GROUPS[group].parts.includes(id),
  ) as GroupId;

export const ZONES = {
  core: [220, 110, 590, 418],
  workers: [245, 560, 335, 146],
  docker: [612, 560, 198, 146],
} satisfies Partial<Record<GroupId, Box>>;

export type ZoneId = keyof typeof ZONES;

export const zoneIds = Object.keys(ZONES) as ZoneId[];

/** The names above the parts that stand in no zone. */
export const CAPTIONS: [x: number, y: number, group: GroupId][] = [
  [23, 119, "people"],
  [871, 119, "external"],
  [23, 433, "options"],
];

export type WireKind = "one-way" | "two-way" | "optional";

export interface Wire {
  from: PartId;
  to: PartId;
  path: string;
  carries: Text;
  kind?: WireKind;
}

/** Steps of a view name wires by their place in this list. */
export const WIRES: Wire[] = [
  {
    from: "slack-user",
    to: "api",
    path: "M131 202H150Q162 202 162 214V256Q162 268 174 268H418Q430 268 430 256V212Q430 200 442 200H467",
    carries: {
      ko: "멘션·답글·버튼 응답",
      en: "Mentions, replies and button presses",
      ja: "メンション・返信・ボタンの操作",
    },
  },
  {
    from: "web",
    to: "api",
    path: "M131 322H143Q155 322 155 310V294Q155 282 167 282H434Q446 282 446 270V225Q446 213 458 213H467",
    carries: {
      ko: "대화·세션·설정",
      en: "Conversations, sessions and settings",
      ja: "会話・セッション・設定",
    },
    kind: "two-way",
  },
  {
    from: "slack",
    to: "slack-user",
    path: "M294 178H131",
    carries: {
      ko: "답과 알림",
      en: "Answers and notices",
      ja: "答えと通知",
    },
  },
  {
    from: "api",
    to: "db",
    path: "M502 137V109Q502 98 491 98H389Q383 98 383 92V83",
    carries: {
      ko: "대화와 세션 기록",
      en: "Conversations and session events",
      ja: "会話とセッションの記録",
    },
    kind: "two-way",
  },
  {
    from: "slack",
    to: "db",
    path: "M336 137V83",
    carries: {
      ko: "받은 글과 보낼 답",
      en: "Messages received and answers to send",
      ja: "届いたメッセージと送る答え",
    },
    kind: "two-way",
  },
  {
    from: "runtime",
    to: "proxy",
    path: "M553 348H675",
    carries: {
      ko: "판단 요청과 결과·모델 호출",
      en: "Decisions and model calls",
      ja: "判断の依頼と結果・モデル呼び出し",
    },
  },
  {
    from: "proxy",
    to: "api",
    path: "M675 335H617Q605 335 605 323V215Q605 203 593 203H562",
    carries: {
      ko: "요청 허가·키 전달·세션 통신·모델 호출",
      en: "Permission, keys, session traffic and model calls",
      ja: "リクエストの許可・キー・セッションの通信・モデル呼び出し",
    },
    kind: "two-way",
  },
  {
    from: "proxy",
    to: "models",
    path: "M769 344H824Q836 344 836 332V281Q836 269 848 269H858",
    carries: { ko: "모델 호출", en: "Model calls", ja: "モデル呼び出し" },
  },
  {
    from: "scheduler",
    to: "worker",
    path: "M345 375H357Q369 375 369 387V586",
    carries: {
      ko: "세션마다 worker 생성",
      en: "One worker per session",
      ja: "セッションごとに worker を作成",
    },
  },
  {
    from: "scheduler",
    to: "docker-worker",
    path: "M345 350H372Q384 350 384 362V526Q384 538 396 538H584Q596 538 596 550V627Q596 639 608 639H672",
    carries: {
      ko: "전용 VM에 생성",
      en: "Created in a dedicated VM",
      ja: "専用VMに作成",
    },
    kind: "optional",
  },
  {
    from: "docker-worker",
    to: "proxy",
    path: "M672 616H646Q634 616 634 604V386Q634 374 646 374H675",
    carries: {
      ko: "외부 요청",
      en: "Requests to the outside",
      ja: "外部へのリクエスト",
    },
    kind: "optional",
  },
  {
    from: "worker",
    to: "disk",
    path: "M414 641H472",
    carries: {
      ko: "작업 파일 읽기·쓰기",
      en: "Reads and writes files",
      ja: "作業ファイルの読み書き",
    },
    kind: "two-way",
  },
  {
    from: "worker",
    to: "proxy",
    path: "M414 613H423Q435 613 435 601V562Q435 550 447 550H606Q618 550 618 538V373Q618 361 630 361H675",
    carries: {
      ko: "작업·도구·승인 요청",
      en: "Work, tool and approval requests",
      ja: "作業・ツール・承認のリクエスト",
    },
  },
  {
    from: "proxy",
    to: "mcp",
    path: "M769 357H858",
    carries: {
      ko: "서비스 도구 호출",
      en: "Tool calls to services",
      ja: "サービスのツール呼び出し",
    },
  },
  {
    from: "proxy",
    to: "packages",
    path: "M769 370H824Q836 370 836 382V433Q836 445 848 445H858",
    carries: {
      ko: "패키지 받기",
      en: "Package downloads",
      ja: "パッケージの取得",
    },
  },
  {
    from: "proxy",
    to: "sites",
    path: "M769 383H814Q826 383 826 395V521Q826 533 838 533H858",
    carries: {
      ko: "허용 주소 접속",
      en: "Allowed addresses",
      ja: "許可したアドレスへの接続",
    },
  },
  {
    from: "proxy",
    to: "github",
    path: "M769 331H814Q826 331 826 319V204Q826 192 838 192H858",
    carries: {
      ko: "저장소 받기",
      en: "Repository fetches",
      ja: "リポジトリの取得",
    },
  },
  {
    from: "api",
    to: "github",
    path: "M562 166H858",
    carries: {
      ko: "커밋 검사 후 push·저장소 알림",
      en: "Checked pushes and repository events",
      ja: "コミット検査後の push・リポジトリの通知",
    },
    kind: "two-way",
  },
  {
    from: "proxy",
    to: "files",
    path: "M722 309V83",
    carries: {
      ko: "checkpoint와 세션 파일",
      en: "Checkpoints and session files",
      ja: "checkpoint とセッションのファイル",
    },
    kind: "two-way",
  },
  {
    from: "api",
    to: "files",
    path: "M528 137V109Q528 98 539 98H620Q626 98 626 92V83",
    carries: {
      ko: "옮긴 세션 기록·지운 기록",
      en: "Archived events and deletion records",
      ja: "移動したセッションの記録・削除の記録",
    },
  },
  {
    from: "api",
    to: "login",
    path: "M499 264V286Q499 298 487 298H205Q193 298 193 310V487Q193 492 188 492H179",
    carries: { ko: "회사 로그인", en: "Company sign-in", ja: "会社のログイン" },
    kind: "optional",
  },
  {
    from: "api",
    to: "monitoring",
    path: "M515 264V296Q515 308 503 308H215Q203 308 203 320V562Q203 574 191 574H152",
    carries: { ko: "모니터링", en: "Monitoring", ja: "監視" },
    kind: "optional",
  },
  {
    from: "api",
    to: "kms",
    path: "M531 264V306Q531 318 519 318H225Q213 318 213 330V644Q213 656 201 656H152",
    carries: { ko: "암호화 키", en: "Encryption key", ja: "暗号化キー" },
    kind: "optional",
  },
];

/** The ends of these wires. */
export const endsOf = (wires: Iterable<number>): PartId[] =>
  [...wires].flatMap((index) => {
    const wire = WIRES[index];
    return wire ? [wire.from, wire.to] : [];
  });

/** Every wire of one part. */
export const wiresOf = (id: PartId): number[] =>
  WIRES.flatMap((wire, index) =>
    wire.from === id || wire.to === id ? [index] : [],
  );
