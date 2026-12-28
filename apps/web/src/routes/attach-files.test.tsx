import { describe, expect, test } from "bun:test";
import type { MessageFile, SessionDetail } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import { AGENT_ID, agentServer } from "../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  RECEIPT_ID,
  type Recorded,
} from "../test-support/fake-api.ts";
import {
  workAgent,
  workRoutes,
  workSession,
  workSessionDetail,
} from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within, fireEvent } = await appHarness();

const MB = 1024 * 1024;
const SESSION_ID = "aaaaaaaa-1111-4222-8333-444444444444";

/** The fake server reads every body as JSON, so a file's bytes are some. */
function file(name: string, bytes?: number): File {
  const made = new File(["1"], name);
  if (bytes !== undefined)
    Object.defineProperty(made, "size", { value: bytes });
  return made;
}

type Locale = "ko" | "en" | "ja";

const created = () =>
  json(201, {
    session_id: SESSION_ID,
    turn_id: "1",
    receipt_id: RECEIPT_ID,
    receipt_status: "accepted",
    status: "queued",
  });

function quietStream(request: Request) {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      request.signal.addEventListener("abort", () =>
        controller.error(new DOMException("aborted", "AbortError")),
      );
    },
  });
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

/** Files are kept in the order they came, unless `upload` answers first. */
function uploads(
  upload: (name: string, tries: number) => Response | undefined = () =>
    undefined,
): Routes {
  const tries = new Map<string, number>();
  let next = 0;
  return {
    "POST /v1/files": (request) => {
      const name = decodeURIComponent(request.headers.get("x-file-name") ?? "");
      const tried = (tries.get(name) ?? 0) + 1;
      tries.set(name, tried);
      const id = `f${next++}`;
      const kept: MessageFile = { id, name, bytes: 1 };
      return upload(name, tried) ?? json(201, kept);
    },
  };
}

interface Shown {
  readonly calls: Recorded[];
  /** What holds the message box: the page, or the dialog. */
  readonly root: HTMLElement;
}

interface Screen {
  /** The request the message goes in, and its text's name there. */
  readonly send: string;
  readonly text: "message" | "body";
  open(locale: Locale, routes: Routes): Promise<Shown>;
}

const box = (root: HTMLElement) =>
  waitFor(() => {
    const found = root.querySelector<HTMLElement>("[data-slot=attach-box]");
    if (found === null) throw new Error("no box to attach in");
    return found;
  });

const NEW_CHAT = { ko: "새 대화", en: "New chat", ja: "新しい会話" };

const dmAgent = workAgent("결제 담당");
const session = workSession("매출 정리", "idle");

const SCREENS: Record<string, Screen> = {
  "one-to-one conversation": {
    send: `POST /v1/agents/${dmAgent.id}/dm/messages`,
    text: "body",
    async open(locale, routes) {
      const { api } = renderAt(
        `/dm/${dmAgent.id}`,
        {
          "GET /v1/auth/me": () => json(200, me()),
          ...workRoutes({ agents: [dmAgent] }),
          [`GET /v1/agents/${dmAgent.id}/dm/talk`]: () =>
            json(200, {
              items: [],
              next_cursor: null,
              topic_id: null,
              in_slack: null,
              hidden_topics: [],
              open: false,
              dm_enabled: true,
              rollout_on: true,
            }),
          [`GET /v1/agents/${dmAgent.id}/dm/threads`]: () =>
            json(200, { items: [], next_cursor: null }),
          [this.send]: () =>
            json(201, {
              id: crypto.randomUUID(),
              topic_id: crypto.randomUUID(),
              seq: 1,
              mirror: "not_target",
              not_started: null,
            }),
          ...routes,
        },
        locale,
      );
      await box(document.body);
      return { calls: api.calls, root: document.body };
    },
  },
  session: {
    send: `POST /v1/sessions/${session.id}/messages`,
    text: "message",
    async open(locale, routes) {
      const detail: SessionDetail = {
        ...workSessionDetail(session),
        current_turn_id: null,
        available_actions: ["message", "terminate"],
      };
      const { api } = renderAt(
        `/sessions/${session.id}`,
        {
          "GET /v1/auth/me": () => json(200, me()),
          ...workRoutes({ agents: [dmAgent], sessions: [session] }),
          [`GET /v1/sessions/${session.id}`]: () => json(200, detail),
          [`GET /v1/sessions/${session.id}/pending-requests`]: () =>
            json(200, { answerable: true, items: [] }),
          [`GET /v1/sessions/${session.id}/turns`]: () =>
            json(200, { items: [], next_cursor: null }),
          [`GET /v1/sessions/${session.id}/events`]: quietStream,
          [this.send]: () =>
            json(202, {
              turn_id: "2",
              receipt_id: RECEIPT_ID,
              receipt_status: "accepted",
            }),
          ...routes,
        },
        locale,
      );
      await box(document.body);
      return { calls: api.calls, root: document.body };
    },
  },
  "new conversation": {
    send: "POST /v1/sessions",
    text: "message",
    async open(locale, routes) {
      const { api } = renderAt(
        "/inbox",
        {
          "GET /v1/auth/me": () => json(200, me()),
          ...workRoutes({ agents: [dmAgent] }),
          [this.send]: created,
          ...routes,
        },
        locale,
      );
      const user = await setupUser();
      await user.click(
        await screen.findByRole("button", { name: NEW_CHAT[locale] }),
      );
      const root = await screen.findByRole("dialog");
      await box(root);
      return { calls: api.calls, root };
    },
  },
  "new session": {
    send: "POST /v1/sessions",
    text: "message",
    async open(locale, routes) {
      const server = agentServer({ settingsRepository: "sample-app" });
      const path = `/v1/agents/${AGENT_ID}`;
      const served = server.routes as Routes;
      await served[`PATCH ${path}`]?.(
        new Request(`http://test${path}`, {
          method: "PATCH",
          body: JSON.stringify({ connection_id: "anthropic-main" }),
        }),
      );
      const { api } = renderAt(
        `/agents/${AGENT_ID}`,
        {
          "GET /v1/auth/me": () => json(200, me()),
          ...served,
          [this.send]: created,
          ...routes,
        },
        locale,
      );
      const user = await setupUser();
      const start = await waitFor(() => {
        const found = document.querySelector<HTMLElement>(
          "[data-slot=new-session] button:not([aria-disabled=true])",
        );
        if (found === null) throw new Error("no way to start a session");
        return found;
      });
      await user.click(start);
      const root = await screen.findByRole("dialog");
      await box(root);
      return { calls: api.calls, root };
    },
  },
};

const picker = (root: HTMLElement) =>
  root.querySelector<HTMLInputElement>(
    "[data-slot=attach-box] input[type=file]",
  )!;

const WAYS: Record<string, (root: HTMLElement, files: File[]) => void> = {
  "the + button": (root, files) => {
    const input = picker(root);
    let opened = 0;
    input.click = () => {
      opened += 1;
    };
    fireEvent.click(
      root.querySelector<HTMLElement>("[data-slot=attach-box] > button")!,
    );
    // Straight to the file window, no menu between.
    expect(opened).toBe(1);
    fireEvent.change(input, { target: { files } });
  },
  "a drop": (root, files) => {
    const dataTransfer = { files, types: ["Files"] };
    const target = root.querySelector("[data-slot=attach-box]")!;
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
  },
  "a paste": (root, files) => {
    fireEvent.paste(root.querySelector("[data-slot=attach-box] textarea")!, {
      clipboardData: { files, types: ["Files"], getData: () => "" },
    });
  },
};

const pick = (root: HTMLElement, files: File[]) =>
  fireEvent.change(picker(root), { target: { files } });

const cards = (root: HTMLElement) =>
  [
    ...root.querySelectorAll<HTMLElement>(
      "[data-slot=attach-box] [data-slot=file-card]",
    ),
  ].map((card) => card.textContent ?? "");
const note = (root: HTMLElement) =>
  root.querySelector("[data-slot=attach-note]")?.textContent;
const submit = (root: HTMLElement) =>
  fireEvent.submit(
    root.querySelector("[data-slot=attach-box]")!.closest("form")!,
  );
const write = (root: HTMLElement, value: string) =>
  fireEvent.change(root.querySelector("[data-slot=attach-box] textarea")!, {
    target: { value },
  });
const written = (root: HTMLElement) =>
  root.querySelector<HTMLTextAreaElement>("[data-slot=attach-box] textarea")
    ?.value;
const sentIn = ({ calls }: Shown, screen: Screen) =>
  calls
    .filter(({ method, path }) => `${method} ${path}` === screen.send)
    .map(({ body }) => body as Record<string, unknown>);
const uploaded = ({ calls }: Shown) =>
  calls.filter(({ path }) => path === "/v1/files").length;
const settled = (root: HTMLElement, count: number) =>
  waitFor(() => {
    expect(cards(root)).toHaveLength(count);
    expect(cards(root).some((card) => card.includes("업로드 중"))).toBe(false);
  });

for (const [name, screenOf] of Object.entries(SCREENS)) {
  describe(`files in the ${name}`, () => {
    for (const [way, attach] of Object.entries(WAYS)) {
      test(`${way} attaches files that go with the message`, async () => {
        const shown = await screenOf.open("ko", uploads());
        const { root } = shown;
        attach(root, [file("매출.csv"), file("메모.txt")]);
        await settled(root, 2);
        expect(cards(root)[0]).toContain("매출.csv");
        write(root, "정리해 주세요");
        submit(root);
        await waitFor(() => expect(sentIn(shown, screenOf)).toHaveLength(1));
        expect(sentIn(shown, screenOf)[0]).toMatchObject({
          [screenOf.text]: "정리해 주세요",
          file_ids: ["f0", "f1"],
        });
        // Taken, they are not offered to the next message.
        await waitFor(() => expect(cards(document.body)).toEqual([]));
      });
    }

    test("a file goes alone, and one removed does not", async () => {
      const shown = await screenOf.open("ko", uploads());
      const { root } = shown;
      pick(root, [file("a.csv"), file("b.csv")]);
      await settled(root, 2);
      fireEvent.click(within(root).getByRole("button", { name: "a.csv 빼기" }));
      await settled(root, 1);
      submit(root);
      await waitFor(() => expect(sentIn(shown, screenOf)).toHaveLength(1));
      const [sent] = sentIn(shown, screenOf);
      expect(sent?.[screenOf.text]).toBe("");
      expect(sent?.file_ids).toEqual(["f1"]);
    });

    test("one that failed says why, holds the message back and leaves the rest; tried again, it goes", async () => {
      const shown = await screenOf.open(
        "ko",
        uploads((each, tries) =>
          each === "b.csv" && tries === 1
            ? apiError(503, "STORE_UNAVAILABLE", "store down", true)
            : undefined,
        ),
      );
      const { root } = shown;
      write(root, "정리해 주세요");
      pick(root, [file("a.csv"), file("b.csv")]);
      await settled(root, 2);
      expect(cards(root)[1]).toContain("업로드하지 못했습니다");
      submit(root);
      await waitFor(() =>
        expect(note(root)).toBe(
          "붙이지 못한 파일을 빼거나 다시 시도한 뒤 보내세요.",
        ),
      );
      expect(sentIn(shown, screenOf)).toEqual([]);
      expect(written(root)).toBe("정리해 주세요");
      expect(cards(root)[0]).toContain("a.csv");

      fireEvent.click(
        within(root).getByRole("button", { name: "b.csv 다시 시도" }),
      );
      await waitFor(() =>
        expect(cards(root)[1]).not.toContain("업로드하지 못했습니다"),
      );
      await settled(root, 2);
      submit(root);
      await waitFor(() => expect(sentIn(shown, screenOf)).toHaveLength(1));
      expect(sentIn(shown, screenOf)[0]?.file_ids).toHaveLength(2);
    });

    test("files the server no longer has are to go up again; the text stays", async () => {
      const shown = await screenOf.open("ko", {
        ...uploads(),
        [screenOf.send]: () =>
          apiError(409, "REQUEST_STALE", "gone", false, {
            reason_code: "file_unavailable",
          }),
      });
      const { root } = shown;
      write(root, "정리해 주세요");
      pick(root, [file("a.csv")]);
      await settled(root, 1);
      submit(root);
      await within(root).findByText(
        "붙인 파일을 서버에서 찾지 못했습니다. 다시 시도한 뒤 보내세요.",
      );
      expect(written(root)).toBe("정리해 주세요");
      expect(
        within(root).queryAllByRole("button", { name: "a.csv 다시 시도" }),
      ).toHaveLength(1);
    });
  });
}

const DM = SCREENS["one-to-one conversation"] as Screen;

describe("what a message takes", () => {
  test("a file of 64 MB goes up; one byte more is told before it is sent, naming it", async () => {
    const shown = await DM.open("ko", uploads());
    pick(shown.root, [
      file("꼭 맞음.zip", 64 * MB),
      file("큰 파일.zip", 64 * MB + 1),
    ]);
    await settled(shown.root, 2);
    expect(cards(shown.root)[0]).not.toContain("64MB보다 큽니다");
    expect(cards(shown.root)[1]).toContain("큰 파일.zip");
    expect(cards(shown.root)[1]).toContain("64MB보다 큽니다");
    // Trying the same file again would end the same.
    expect(
      within(shown.root).queryAllByRole("button", { name: /다시 시도/ }),
    ).toHaveLength(0);
    expect(uploaded(shown)).toBe(1);
  });

  test("twenty files are taken; the twenty-first is not, and it says how many go", async () => {
    const shown = await DM.open("ko", uploads());
    pick(
      shown.root,
      Array.from({ length: 21 }, (_, at) => file(`${at + 1}.txt`)),
    );
    await settled(shown.root, 20);
    expect(cards(shown.root).at(-1)).toContain("20.txt");
    expect(note(shown.root)).toBe(
      "한 메시지에 파일을 20개까지 붙일 수 있습니다.",
    );
    await waitFor(() => expect(uploaded(shown)).toBe(20));
  });

  test("text copied with a picture of itself is pasted as text", async () => {
    const { root } = await DM.open("ko", uploads());
    fireEvent.paste(root.querySelector("[data-slot=attach-box] textarea")!, {
      clipboardData: {
        files: [file("image.png")],
        types: ["text/plain", "text/html", "Files"],
        getData: () => "1\t2",
      },
    });
    expect(cards(root)).toEqual([]);
  });

  test("an install that keeps no files says so, with nothing to try again", async () => {
    const { root } = await DM.open("ko", {
      "POST /v1/files": () => apiError(404, "NOT_FOUND", "no such route"),
    });
    pick(root, [file("a.csv")]);
    await settled(root, 1);
    expect(cards(root)[0]).toContain("이 Werft에서는 파일을 받지 않습니다");
    expect(
      within(root).queryAllByRole("button", { name: /다시 시도/ }),
    ).toHaveLength(0);
  });
});

describe("without a mouse, or without seeing it", () => {
  for (const [locale, words] of Object.entries({
    ko: ["파일 붙이기", "붙인 파일", "a.csv 빼기", "a.csv 파일을 붙였습니다."],
    en: ["Attach files", "Attached files", "Remove a.csv", "Attached a.csv."],
    ja: [
      "ファイルを添付",
      "添付したファイル",
      "a.csv を外す",
      "a.csv を添付しました。",
    ],
  }) as [Locale, [string, string, string, string]][]) {
    test(`${locale}: every control has a name, and how an upload ended is said`, async () => {
      const { root } = await DM.open(locale, uploads());
      const [add, list, remove, said] = words;
      expect(
        within(root).getByRole("button", { name: add }).tabIndex,
      ).toBeGreaterThanOrEqual(0);
      pick(root, [file("a.csv")]);
      const taken = await within(root).findByRole("list", { name: list });
      await within(root).findByText(said);
      const away = within(taken).getByRole("button", { name: remove });
      away.focus();
      const user = await setupUser();
      await user.keyboard("{Enter}");
      await waitFor(() => expect(cards(root)).toEqual([]));
      // Focus is not left on a button that went away.
      expect(document.activeElement?.tagName).toBe("TEXTAREA");
    });
  }
});
