import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import {
  runtimePackagesEn,
  runtimePackagesJa,
  runtimePackagesKo,
} from "../i18n/runtime-packages.ts";
import { apiError, json, me, memberMe } from "../test-support/fake-api.ts";
import { appHarness } from "../test-support/render-app.tsx";
import { findTools, TASKS, toolsOf } from "./runtime-packages-data.ts";

const { renderAt, screen, within } = await appHarness();

const PAGE = "/settings/workspace/runtime/packages";
const LIST = "GET /v1/workspace/image-packages";

const digest = () =>
  createHash("sha256").update(crypto.randomUUID()).digest("hex");

const NEWER = {
  digest: digest(),
  reported_at: "2026-12-15T09:00:00.000Z",
  packages: {
    python: { openpyxl: "3.1.5", XlsxWriter: "3.3.5", pypdf: "7.2.0" },
    system: { git: "1:2.47.3-0+deb13u1", "poppler-utils": "25.03.0-5" },
    commands: ["git", "git", "pdftotext", "less"],
  },
};
const OLDER = {
  digest: digest(),
  reported_at: "2026-12-01T09:00:00.000Z",
  packages: { python: {}, system: { ruby: "3.3" }, commands: ["bash"] },
};

const open = (
  items: readonly unknown[] = [NEWER, OLDER],
  who = me(),
  locale: "ko" | "en" | "ja" = "ko",
) =>
  renderAt(
    PAGE,
    {
      "GET /v1/auth/me": () => json(200, who),
      [LIST]: () => json(200, { items }),
    },
    locale,
  );
const searchBox = () => screen.findByRole("searchbox");
const names = (table: HTMLElement) =>
  within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[0]?.textContent);
const openAll = async () => {
  const user = await setupUser();
  await user.click(
    await screen.findByRole("button", {
      name: "전체 목록과 worker 이미지 정보",
    }),
  );
  return user;
};

describe("installed software", () => {
  test("starts with what a session can do, and only what this image can", async () => {
    open();
    const documents = await screen.findByRole("list", { name: "문서와 그림" });
    const tasks = (list: HTMLElement) =>
      [...list.querySelectorAll("summary")].map((row) => row.textContent);
    expect(tasks(documents)).toEqual([
      "PDF글과 표 뽑기, 페이지 합치기와 바꾸기",
      "Excel시트 읽기, 데이터 정리와 차트",
    ]);
    expect(tasks(screen.getByRole("list", { name: "개발 도구" }))).toEqual([
      "Git변경 내용 비교와 커밋",
    ]);
    // Names and versions wait behind the task.
    expect(documents.querySelector("details[open]")).toBe(null);
    expect(screen.queryByRole("table") === null).toBe(true);
    expect(screen.queryByRole("combobox", { name: "worker 이미지" })).toBe(
      null,
    );
  });

  test("a task opens its tools with what each is for, its kind and version", async () => {
    open();
    const excel = (await screen.findByText("Excel")).closest("details");
    expect(
      [...(excel?.querySelectorAll("li") ?? [])].map((row) => row.textContent),
    ).toEqual([
      "openpyxlExcel 파일 읽기·쓰기 · Python 패키지3.1.5",
      "XlsxWriterExcel 파일 새로 만들기 · Python 패키지3.3.5",
    ]);
  });

  test("the tools that install, build and test a repository are listed with what each is for", async () => {
    open([
      {
        ...NEWER,
        packages: {
          python: {},
          system: { make: "4.4.1-2" },
          commands: ["curl", "g++", "gcc", "go", "jq", "make", "node"].concat([
            "npm",
            "npx",
            "pip",
          ]),
        },
      },
    ]);
    const list = await screen.findByRole("list", { name: "개발 도구" });
    expect(
      [...list.querySelectorAll("details")].map((task) => [
        task.querySelector("summary")?.textContent,
        [...task.querySelectorAll("li")].map((row) => row.textContent),
      ]),
    ).toEqual([
      [
        "PythonPython 스크립트 실행과 패키지 설치",
        ["pipPython 패키지 설치 · 명령버전 정보 없음"],
      ],
      [
        "JavaScript스크립트 실행과 패키지 설치",
        [
          "nodeJavaScript 프로그램 실행 · 명령버전 정보 없음",
          "npmJavaScript 패키지 설치와 스크립트 실행 · 명령버전 정보 없음",
          "npxnpm 패키지의 명령 실행 · 명령버전 정보 없음",
        ],
      ],
      [
        "GoGo 프로그램 빌드와 시험",
        ["goGo 프로그램 빌드와 시험 · 명령버전 정보 없음"],
      ],
      [
        "빌드 도구Makefile 실행, C와 C++ 컴파일",
        [
          "makeMakefile에 적은 작업 실행 · 시스템 패키지 · 명령4.4.1-2",
          "gccC 컴파일 · 명령버전 정보 없음",
          "g++C++ 컴파일 · 명령버전 정보 없음",
        ],
      ],
      [
        "셸명령 실행과 파일 찾기",
        [
          "curl주소로 요청 보내기와 파일 받기 · 명령버전 정보 없음",
          "jqJSON에서 값 뽑기와 바꾸기 · 명령버전 정보 없음",
        ],
      ],
    ]);
  });

  test("the full list draws a name once, with every kind it comes as, and filters by kind", async () => {
    open();
    const user = await openAll();
    const table = screen.getByRole("table", { name: "전체 목록" });
    expect(names(table)).toEqual([
      "XlsxWriter",
      "git",
      "less",
      "openpyxl",
      "pdftotext",
      "poppler-utils",
      "pypdf",
    ]);
    const git = within(table).getByText("git").closest("tr");
    expect(git?.textContent).toBe(
      "git코드 변경 기록 관리시스템 패키지 · 명령1:2.47.3-0+deb13u1",
    );
    // No line of its own: the kind's.
    expect(within(table).getByText("less").closest("tr")?.textContent).toBe(
      "less셸에서 실행하는 명령명령버전 정보 없음",
    );
    await user.click(screen.getByRole("button", { name: "시스템 패키지 2" }));
    expect(names(table)).toEqual(["git", "poppler-utils"]);
  });

  test("an older image is chosen in the full list, and left there", async () => {
    open();
    const user = await openAll();
    const image = screen.getByRole("combobox", { name: "worker 이미지" });
    expect(
      within(image)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      expect.stringMatching(
        new RegExp(`^${NEWER.digest.slice(0, 12)} · .+ · 가장 최근$`),
      ),
      expect.stringMatching(new RegExp(`^${OLDER.digest.slice(0, 12)} · `)),
    ]);
    await user.selectOptions(image, OLDER.digest);
    expect(names(screen.getByRole("table"))).toEqual(["bash", "ruby"]);
    screen.getByText(new RegExp(`목록 digest ${OLDER.digest}`));
    await user.click(
      screen.getByRole("button", { name: "전체 목록과 worker 이미지 정보" }),
    );
    await screen.findByText("Excel");
    expect(screen.queryByText("셸") === null).toBe(true);
  });

  test("a long list comes in pages, and a search starts at the first", async () => {
    const many = {
      ...NEWER,
      packages: {
        python: {},
        system: Object.fromEntries(
          Array.from({ length: 45 }, (_, i) => [
            `lib${String(i).padStart(2, "0")}`,
            "1",
          ]),
        ),
        commands: [],
      },
    };
    open([many]);
    const user = await openAll();
    expect(names(screen.getByRole("table")).length).toBe(10);
    for (let page = 2; page <= 5; page++)
      await user.click(screen.getByRole("button", { name: "다음" }));
    expect(names(screen.getByRole("table")).length).toBe(5);
    screen.getByText("45개 가운데 41–45");
    await user.type(await searchBox(), "lib");
    expect(names(screen.getByRole("table"))[0]).toBe("lib00");
    screen.getByText("45개 가운데 1–10");
  });

  test("a name with no line written for it is still found; one not there says so by name", async () => {
    open();
    const user = await setupUser();
    const box = await searchBox();
    await user.type(box, "less");
    expect(names(screen.getByRole("table", { name: "찾은 결과" }))).toEqual([
      "less",
    ]);
    await user.clear(box);
    await user.type(box, "terraform");
    expect(screen.getByRole("status").textContent).toBe(
      "'terraform'에 맞는 도구가 없습니다.",
    );
  });

  // "None" is said only of a list that was read.
  test("before any worker reported a list, says that", async () => {
    open([]);
    await screen.findByText("아직 보고된 목록이 없습니다");
    expect(screen.queryByRole("searchbox") === null).toBe(true);
  });

  test("a failed read says it failed", async () => {
    renderAt(PAGE, {
      "GET /v1/auth/me": () => json(200, me()),
      [LIST]: () => apiError(403, "FORBIDDEN", "no", false),
    });
    await screen.findByRole("alert");
    expect(screen.queryByText("아직 보고된 목록이 없습니다") === null).toBe(
      true,
    );
  });

  test("the sidebar keeps the session rules lit: the list has no row of its own", async () => {
    open();
    const nav = await screen.findByRole("navigation", { name: "주요 메뉴" });
    expect(
      within(nav)
        .getByRole("link", { name: "세션 규칙" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  test("a member reads the page at its address, with no sidebar entry", async () => {
    open([NEWER], memberMe());
    await screen.findByText("Excel");
    expect(screen.queryByRole("link", { name: "세션 규칙" }) === null).toBe(
      true,
    );
  });
});

describe("a search answers alike in every console language", () => {
  const tools = toolsOf(NEWER.packages);
  const EXCEL = ["openpyxl", "XlsxWriter"];

  for (const locale of ["ko", "en", "ja"] as const) {
    test(`on screen in ${locale}`, async () => {
      open([NEWER], me(), locale);
      const user = await setupUser();
      const box = await searchBox();
      for (const word of ["엑셀", "excel", "エクセル", "openpyxl"]) {
        await user.clear(box);
        await user.type(box, word);
        expect([word, names(screen.getByRole("table")).sort()]).toEqual([
          word,
          [...EXCEL].sort(),
        ]);
      }
    });
  }

  test("case, surrounding space and character width make no difference", () => {
    for (const word of [" EXCEL ", "Ｅｘｃｅｌ", "ｴｸｾﾙ", "xls", "OpenPyXL"]) {
      expect([
        word,
        findTools(tools, word)
          .map((tool) => tool.name)
          .sort(),
      ]).toEqual([word, [...EXCEL].sort()]);
    }
    // One letter is a part of a name, not the start of a task's word.
    expect(findTools(tools, "x").map((tool) => tool.name)).toEqual([
      "XlsxWriter",
      "openpyxl",
      "pdftotext",
    ]);
    expect(findTools(tools, "w").map((tool) => tool.name)).toEqual([
      "XlsxWriter",
    ]);
  });

  test("each task's words and tools bring that task, the name typed first", () => {
    const full = toolsOf({
      python: {},
      system: {},
      commands: TASKS.flatMap((task) => [...task.tools]),
    });
    for (const task of TASKS) {
      for (const word of [...task.words, ...task.tools]) {
        const found = findTools(full, word).map((tool) => tool.name);
        for (const name of task.tools)
          expect([word, found]).toEqual([word, expect.arrayContaining([name])]);
        if ((task.tools as readonly string[]).includes(word))
          expect(found[0]).toBe(word);
      }
    }
  });

  test("a picture and the worker image are never the same word alone", () => {
    for (const [messages, image] of [
      [runtimePackagesKo, /(?<!worker )이미지/],
      [runtimePackagesEn, /(?<!worker )image/i],
      [runtimePackagesJa, /(?<!worker )イメージ/],
    ] as const) {
      expect(
        Object.entries(messages).filter(([, text]) => image.test(text)),
      ).toEqual([]);
    }
  });
});
