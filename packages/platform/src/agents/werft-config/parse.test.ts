import { describe, expect, test } from "bun:test";
import { parseWerftConfig, WERFT_CONFIG_LIMITS } from "./parse.ts";

const parse = (source: string) =>
  parseWerftConfig(new TextEncoder().encode(source));

const both = ["session_start", "resume"] as const;

// The example file of the design, as written there.
const EXAMPLE = `# 이 저장소로 여는 Werft 세션을 어떻게 준비할지 적는다.
# Werft가 세션을 띄우기 전에, 세션이 clone하는 브랜치에 commit된 판을 읽는다.
# 여기 적는 것은 모두 "이 저장소의 코드가 돌아가는 데 필요한 것"이다.
# 비밀키(키, 토큰, 비밀번호)는 값도 이름도 적지 않는다.
# 비밀키는 설정 화면의 "API 연결"에 넣는다. 그 이름의 환경 변수가 세션에 들어온다.

version: 1                 # 파일 형식의 판. 꼭 적는다. 지금은 1 하나다.

# 필요한 도구와 판. 설치에 등록된 도구 이미지 가운데 맞는 것으로 세션이 뜬다.
tools:
  node: "22"
  postgres: "16"
  redis: "7"

# docker가 필요한가. 안 적으면 false.
# true이면 세션이 microVM(보안 수준 "최고") 안에서 docker와 함께 뜬다.
# 서버 운영자가 docker를 켜 두지 않았거나 에이전트 관리자가 막았으면 docker 없이 뜨고 알린다.
docker: false

# 세션 안 프로그램(npm test, 스크립트)이 읽는 환경 변수. 비밀이 아닌 값만 적는다.
env:
  NODE_ENV: test
  DATABASE_URL: postgres://localhost:5432/app_test
  REDIS_URL: redis://localhost:6379

# 준비 명령: 끝나는 명령. 적힌 차례대로 돈다.
# when을 안 적으면 [session_start, resume] 이다.
setup:
  - cp .env.example .env   # 저장소에 이미 있는 예시 값 파일을 그대로 쓴다 (비밀이 없는 파일)
  - npm ci

# 시작 명령: 켜 두는 것(DB, 개발 서버). 적힌 차례대로 돈다.
# when에 적을 수 있는 때:
#   session_start  새 세션이 시작될 때
#   resume         쉬었다 다시 시작할 때
#   on_request     저절로 돌리지 않는다. 요청이 있거나 일에 필요할 때 에이전트가 돌린다
# when을 안 적으면 [session_start, resume] 이다.
start:
  - pg_ctl -D /workspace/.services/postgres -l /workspace/.services/postgres.log start
  - redis-server --daemonize yes --dir /workspace/.services/redis
  - npm run db:migrate
  - run: npm run dev       # 줄마다 때를 바꾸려면 run과 when으로 적는다
    when: on_request       # 개발 서버는 화면 일을 시킬 때만 띄운다
`;

describe("a file that is right", () => {
  test("the design's example file reads to the values it shows", () => {
    expect(parse(EXAMPLE)).toEqual({
      kind: "ok",
      prepared: ["cp .env.example .env", "npm ci"],
      ignored: [],
      config: {
        version: 1,
        tools: { node: "22", postgres: "16", redis: "7" },
        docker: false,
        env: {
          NODE_ENV: "test",
          DATABASE_URL: "postgres://localhost:5432/app_test",
          REDIS_URL: "redis://localhost:6379",
        },
        setup: [
          { run: "cp .env.example .env", when: both },
          { run: "npm ci", when: both },
        ],
        start: [
          {
            run: "pg_ctl -D /workspace/.services/postgres -l /workspace/.services/postgres.log start",
            when: both,
          },
          {
            run: "redis-server --daemonize yes --dir /workspace/.services/redis",
            when: both,
          },
          { run: "npm run db:migrate", when: both },
          { run: "npm run dev", when: "on_request" },
        ],
      },
    });
  });

  test("`version: 1` alone is a file; every other field has its default", () => {
    expect(parse("version: 1\n")).toEqual({
      kind: "ok",
      prepared: [],
      ignored: [],
      config: {
        version: 1,
        tools: {},
        docker: false,
        env: {},
        setup: [],
        start: [],
      },
    });
  });

  test("a line's `when` is a list of moments in a fixed order, or the one word on_request", () => {
    const result = parse(
      [
        "version: 1",
        "setup:",
        "  - run: a",
        "    when: [resume, session_start, resume]",
        "  - run: b",
        "    when: [resume]",
        "  - run: |",
        "      c",
        "      d",
        "    when: on_request",
      ].join("\n"),
    );
    expect(result.kind === "ok" && result.config.setup).toEqual([
      { run: "a", when: both },
      { run: "b", when: ["resume"] },
      { run: "c\nd", when: "on_request" },
    ]);
  });

  test("a field this version does not know is skipped and only its name is kept; preview is read and dropped", () => {
    const result = parse(
      "version: 1\nneeds: { tools: [node] }\npreview: { web: 3000 }\nnotes: hello\n",
    );
    expect(result.kind === "ok" && result.ignored).toEqual(["needs", "notes"]);
  });

  test("the names kept are cut in number and in length", () => {
    const names = Array.from({ length: 30 }, (_, i) => `x${i}`);
    const long = "y".repeat(200);
    const result = parse(
      `version: 1\n${[...names, long].map((n) => `${n}: 1`).join("\n")}\n`,
    );
    expect(result.kind === "ok" && result.ignored).toHaveLength(
      WERFT_CONFIG_LIMITS.ignoredNames,
    );
    const onlyLong = parse(`version: 1\n${long}: 1\n`);
    expect(onlyLong.kind === "ok" && onlyLong.ignored).toEqual([
      long.slice(0, WERFT_CONFIG_LIMITS.ignoredNameLength),
    ]);
  });
});

describe("a file that cannot be read", () => {
  test("bytes that are not UTF-8", () => {
    expect(parseWerftConfig(new Uint8Array([0x76, 0xff, 0xfe, 0x0a]))).toEqual({
      kind: "invalid",
      reason: "not_utf8",
      line: null,
    });
  });

  test("a file over the size limit, checked before it is decoded", () => {
    const big = new Uint8Array(WERFT_CONFIG_LIMITS.fileBytes + 1).fill(0x61);
    expect(parseWerftConfig(big)).toEqual({
      kind: "invalid",
      reason: "too_large",
      line: null,
    });
    const atLimit = `version: 1\n#${"a".repeat(WERFT_CONFIG_LIMITS.fileBytes - 13)}\n`;
    expect(parse(atLimit).kind).toBe("ok");
  });

  test("a YAML syntax error says its line", () => {
    expect(parse("version: 1\ntools: [node\ndocker: true\n")).toEqual({
      kind: "invalid",
      reason: "yaml_syntax",
      line: 3,
    });
  });

  test("a field written twice is invalid, at the second one", () => {
    expect(parse("version: 1\ndocker: true\ndocker: false\n")).toEqual({
      kind: "invalid",
      reason: "yaml_syntax",
      line: 3,
    });
  });

  test("an alias is refused, so a small file cannot grow into a large value", () => {
    const laughs = [
      "version: 1",
      "a: &a [x, x, x, x, x, x, x, x, x]",
      "b: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a]",
      "c: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b]",
    ].join("\n");
    expect(parse(laughs).kind).toBe("invalid");
    expect(parse("version: 1\nenv: &e { A: b }\nsetup: *e\n")).toMatchObject({
      kind: "invalid",
      reason: "yaml_syntax",
    });
  });

  test("a deeply nested file is invalid, not a crash", () => {
    const deep = `version: 1\nx: ${"[".repeat(30_000)}`;
    expect(parse(deep)).toMatchObject({ kind: "invalid" });
  });

  test("a document that is not a mapping", () => {
    for (const source of ["- a\n- b\n", "hello\n", "", "# only a comment\n"]) {
      expect(parse(source)).toEqual({
        kind: "invalid",
        reason: "not_a_mapping",
        line: null,
      });
    }
  });

  test("no version", () => {
    expect(parse("docker: true\n")).toEqual({
      kind: "invalid",
      reason: "version_missing",
      line: null,
    });
  });

  test("a version other than 1 is its own result, even when the rest would not read", () => {
    expect(parse("version: 2\ndocker: ture\nsetup: npm ci\n")).toEqual({
      kind: "unknown_version",
      version: 2,
    });
    expect(parse("version: 0\n")).toEqual({
      kind: "unknown_version",
      version: 0,
    });
  });
});

describe("one wrong known field makes the whole file wrong", () => {
  const wrong = (source: string, field: string, line: number | null) =>
    expect(parse(source)).toMatchObject({
      kind: "invalid",
      reason: "field_shape",
      field,
      line,
    });

  test("a version that is not an integer", () => {
    wrong('version: "1"\n', "version", 1);
    wrong("version: 1.5\n", "version", 1);
  });

  test("docker that is not a boolean: a typo, a quoted word", () => {
    wrong("version: 1\ndocker: ture\n", "docker", 2);
    wrong('version: 1\ndocker: "true"\n', "docker", 2);
    wrong("version: 1\ndocker:\n", "docker", 2);
  });

  test("setup or start that is not a list of lines", () => {
    wrong("version: 1\nsetup: npm ci\n", "setup", 2);
    wrong("version: 1\nsetup:\n", "setup", 2);
    wrong("version: 1\nstart:\n  - run: a\n  - 5\n", "start", 4);
    wrong("version: 1\nstart: { run: a }\n", "start", 2);
  });

  test("a command that is empty, only blanks, or has no run", () => {
    wrong('version: 1\nsetup:\n  - ""\n', "setup", 3);
    wrong('version: 1\nsetup:\n  - "   "\n', "setup", 3);
    wrong("version: 1\nsetup:\n  - when: resume\n", "setup", 3);
  });

  test("a command with a control character, but a line break is fine", () => {
    wrong('version: 1\nsetup:\n  - "a\\u0007b"\n', "setup", 3);
    wrong('version: 1\nsetup:\n  - "a\\tb"\n', "setup", 3);
    // Line and paragraph separators, a direction override, an invisible mark.
    for (const code of ["2028", "2029", "202E", "2066", "200B", "0085"])
      wrong(`version: 1\nsetup:\n  - "a\\u${code}b"\n`, "setup", 3);
    expect(parse('version: 1\nsetup:\n  - "a\\nb"\n').kind).toBe("ok");
  });

  test("a line with a field of its own it does not know", () => {
    wrong("version: 1\nsetup:\n  - run: a\n    wehn: [resume]\n", "setup", 3);
  });

  test("`when` that is empty, mixed, unknown, or one bare moment", () => {
    for (const when of [
      "[]",
      "[resume, on_request]",
      "[on_request]",
      "[later]",
      "resume",
      "later",
      "null",
    ]) {
      wrong(`version: 1\nstart:\n  - run: a\n    when: ${when}\n`, "start", 4);
    }
  });

  test("a tool version that is a number, with the reason in words", () => {
    const result = parse("version: 1\ntools:\n  node: 22\n  python: 3.10\n");
    expect(result).toEqual({
      kind: "invalid",
      reason: "field_shape",
      field: "tools",
      line: 3,
      hint: '판은 따옴표로 적는다 (예: node: "22")',
    });
    wrong("version: 1\ntools: [node]\n", "tools", 2);
  });

  test("an env value that is not text", () => {
    wrong("version: 1\nenv:\n  PORT: 3000\n", "env", 3);
    wrong("version: 1\nenv:\n  A:\n", "env", 3);
    wrong("version: 1\nenv: [A=b]\n", "env", 2);
  });

  test("each limit is checked at its edge", () => {
    const { commandsPerList, commandBytes, envEntries, valueBytes, tools } =
      WERFT_CONFIG_LIMITS;
    const list = (n: number) => `version: 1\nsetup:\n${"  - a\n".repeat(n)}`;
    expect(parse(list(commandsPerList)).kind).toBe("ok");
    wrong(list(commandsPerList + 1), "setup", 3);
    const command = (bytes: number) =>
      `version: 1\nstart:\n  - ${"a".repeat(bytes)}\n`;
    expect(parse(command(commandBytes)).kind).toBe("ok");
    wrong(command(commandBytes + 1), "start", 3);
    const pairs = (n: number, prefix: string) =>
      Array.from({ length: n }, (_, i) => `  ${prefix}${i}: "1"`).join("\n");
    expect(parse(`version: 1\nenv:\n${pairs(envEntries, "A")}\n`).kind).toBe(
      "ok",
    );
    wrong(`version: 1\nenv:\n${pairs(envEntries + 1, "A")}\n`, "env", 3);
    expect(
      parse(`version: 1\nenv:\n  A: "${"a".repeat(valueBytes)}"\n`).kind,
    ).toBe("ok");
    wrong(`version: 1\nenv:\n  A: "${"a".repeat(valueBytes + 1)}"\n`, "env", 3);
    expect(parse(`version: 1\ntools:\n${pairs(tools, "t")}\n`).kind).toBe("ok");
    wrong(`version: 1\ntools:\n${pairs(tools + 1, "t")}\n`, "tools", 3);
  });

  test("the answer names fields and lines, never what the file holds", () => {
    const secret = `v${crypto.randomUUID()}`;
    const results = [
      parse(`version: 1\ndocker: ${secret}\n`),
      parse(`version: 1\nenv:\n  A: [${secret}]\n`),
      parse(`version: 1\nsetup:\n  - run: a\n    when: ${secret}\n`),
      parse(`version: 1\ntools:\n  node: ${secret}: x\n`),
      parse(`version: 1\nsetup: [${secret}\n`),
    ];
    for (const result of results) {
      expect(result.kind).toBe("invalid");
      expect(JSON.stringify(result)).not.toContain(secret);
    }
  });
});
