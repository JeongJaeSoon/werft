import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import type { TurnSummary } from "@werft-ai/contracts";
import { setupUser } from "@werft-ai/ui/test-support/dom";
import type { Watch } from "../components/watched-wait.tsx";
import {
  json,
  me,
  memberMe,
  memberPage,
  USER_ID,
} from "../test-support/fake-api.ts";
import {
  followUp,
  wait,
  waitEvent,
  watchServer,
} from "../test-support/fake-watches.ts";
import { workSession, workSessionDetail } from "../test-support/fake-work.ts";
import { appHarness, type Routes } from "../test-support/render-app.tsx";

const { renderAt, screen, waitFor, within } = await appHarness();

const OTHER_ID = crypto.randomUUID();
const SESSION = workSession("결제 웹훅 고치기", "idle");
const PATH = `/sessions/${SESSION.id}`;
const OTHERS = { kind: "user", user_id: OTHER_ID } as const;

const turn = (id: string, over: Partial<TurnSummary> = {}): TurnSummary => ({
  turn_id: id,
  session_id: SESSION.id,
  status: "completed",
  message: `지시 ${id}`,
  channel: "web",
  created_by: { user_id: USER_ID, display_name: "Owner" },
  requester: null,
  routine: null,
  slack_permalink: null,
  slack_channel: null,
  source_deleted_at: null,
  terminal_reason: null,
  error_code: null,
  prepended_turn_id: null,
  checkpoint_revision: null,
  context: null,
  timing: null,
  created_at: `2026-12-14T0${id}:30:00.000Z`,
  started_at: null,
  ended_at: null,
  ...over,
});

const routes = (
  list: (request: Request) => Response,
  over: Routes = {},
): Routes => ({
  "GET /v1/auth/me": () => json(200, me()),
  "GET /v1/members": () =>
    json(200, memberPage({ items: [], next_cursor: null })),
  "GET /v1/watches": list,
  [`GET ${PATH.replace("/sessions", "/v1/sessions")}`]: () =>
    json(200, workSessionDetail(SESSION)),
  [`GET /v1/sessions/${SESSION.id}/turns`]: () =>
    json(200, {
      items: [
        turn("1"),
        turn("4", {
          created_by: null,
          requester: {
            kind: "agent",
            id: crypto.randomUUID(),
            auth_method: "wait",
            carried: false,
          },
        }),
      ],
      next_cursor: null,
    }),
  [`GET /v1/sessions/${SESSION.id}/pending-requests`]: () =>
    json(200, { answerable: true, items: [] }),
  [`GET /v1/sessions/${SESSION.id}/events`]: (request: Request) =>
    new Promise<Response>((_, reject) =>
      request.signal.addEventListener("abort", () =>
        reject(new DOMException("aborted", "AbortError")),
      ),
    ),
  ...over,
});

const cards = () => screen.findByRole("region", { name: "추적 중인 작업" });

/** The log's lines of what is watched: the state, then the words under it. */
const logLines = async () => {
  await screen.findByRole("tab", { name: "활동" });
  return [
    ...document.querySelectorAll<HTMLElement>("[data-slot=session-record-row]"),
  ].map((row) => {
    // The first of a day carries the day's heading.
    const day = row.querySelector("h3")?.textContent ?? "";
    return (row.textContent ?? "").slice(day.length);
  });
};

describe("what a session watches", () => {
  // The screen adds the year to a date outside this one.
  beforeEach(() => setSystemTime(new Date("2026-12-20T09:00:00.000Z")));
  afterEach(() => setSystemTime());

  test("the chat ends with each open line: when it goes on, who asked and the ways out", async () => {
    renderAt(PATH, routes(watchServer([followUp({}, SESSION.id), wait()])));
    const [first, second] = within(await cards()).getAllByRole("article");
    expect(first?.textContent).toContain("지켜보는 중");
    expect(first?.textContent).toContain("다음 리마인드 12월 17일 09:00");
    expect(first?.textContent).toContain("PR 리뷰가 달렸는지 본다");
    expect(first?.textContent).toContain("요청한 사람 Owner · Slack 스레드");
    expect(second?.textContent).toContain("PR #491 · CI가 끝나면");
    expect(second?.textContent).toContain("12월 21일까지");
    expect(
      within(first as HTMLElement)
        .getByRole("link", { name: "추적 중인 작업" })
        .getAttribute("href"),
    ).toBe("/my-sessions?tab=watching");
  });

  test.each([
    ["not due yet", {}],
    [
      "due while it was stopped",
      {
        state: "held",
        end_reason: "work_stopped",
        held_at: "2026-12-17T00:00:00.000Z",
      },
    ],
  ] as const)(
    "a follow-up whose work was stopped, %s, says it goes with the next message, and can be turned off",
    async (_, over) => {
      renderAt(
        PATH,
        routes(
          watchServer([followUp({ ...over, work_stopped: true }, SESSION.id)]),
        ),
      );
      const [card] = within(await cards()).getAllByRole("article");
      const words = card?.textContent ?? "";
      expect(words).toContain("멈춤다시 말하면 그 말과 함께 전합니다");
      expect(words).toContain("PR 리뷰가 달렸는지 본다");
      expect(words).not.toContain("지켜보는 중");
      expect(words).not.toContain("다음 리마인드");
      expect(
        within(card as HTMLElement).getAllByRole("button", { name: /끄기/ }),
      ).toHaveLength(1);
    },
  );

  test("a follow-up that ended as the stopped session closed stays: why, what and when, with nothing to turn off", async () => {
    const over = { state: "dropped", ended_at: "2026-12-16T03:00:00.000Z" };
    renderAt(
      PATH,
      routes(
        watchServer(
          [],
          [
            followUp(
              { ...over, end_reason: "work_closed" } as never,
              SESSION.id,
            ),
            followUp(
              { ...over, end_reason: "restarted", note: null } as never,
              SESSION.id,
            ),
          ],
        ),
      ),
    );
    const [card, ...others] = within(await cards()).getAllByRole("article");
    expect(others).toEqual([]);
    const words = card?.textContent ?? "";
    expect(words).toContain("PR 리뷰가 달렸는지 본다");
    expect(words).toContain(
      "12월 16일 · 멈춘 뒤 다시 말하기 전에 세션이 닫혀 끝났습니다 · 다시 보기로 한 때 12월 17일 09:00",
    );
    expect(words).not.toContain("다시 말하면");
    expect(
      within(card as HTMLElement).queryByRole("button", { name: /끄기/ }),
    ).toBeNull();
  });

  test("turning a follow-up off asks first and ends it; without the right there is no button", async () => {
    const mine = followUp({}, SESSION.id);
    const theirs = followUp(
      { asked_by: OTHERS, note: "배포를 본다" },
      SESSION.id,
    );
    let open: Watch[] = [mine, theirs];
    let ended: Watch[] = [];
    const cancel = `POST /v1/agents/${mine.agent_id}/follow-ups/${mine.follow_up.id}/cancel`;
    const { api } = renderAt(
      PATH,
      routes((request) => watchServer(open, ended)(request), {
        "GET /v1/auth/me": () => json(200, memberMe()),
        [cancel]: () => {
          const off = {
            ...mine.follow_up,
            state: "cancelled" as const,
            end_reason: "cancelled_by_person" as const,
            ended_at: "2026-12-16T03:00:00.000Z",
            note: null,
          };
          open = [theirs];
          ended = [{ ...mine, follow_up: off }];
          return json(200, {
            follow_up: { ...off, withheld: false },
            receipt_id: crypto.randomUUID(),
          });
        },
      }),
    );
    const box = await cards();
    // The other person's line is another's to turn off, and in their list.
    const other = within(box).getByRole("article", { name: "배포를 본다" });
    expect(within(other).queryByRole("button")).toBeNull();
    expect(
      within(other).queryByRole("link", { name: "추적 중인 작업" }),
    ).toBeNull();

    const user = await setupUser();
    await user.click(within(box).getByRole("button", { name: /끄기/ }));
    const dialog = await screen.findByRole("dialog", {
      name: "이 일을 더 지켜보지 않을까요?",
    });
    const posted = () => api.calls.filter((call) => call.method === "POST");
    expect(posted()).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "끄기" }));
    await waitFor(() => expect(posted()).toHaveLength(1));
    // It stays, ended, under the note the server no longer has.
    await waitFor(() =>
      expect(
        within(box).getByRole("article", { name: "PR 리뷰가 달렸는지 본다" })
          .textContent,
      ).toContain("꺼짐12월 16일 · 사람이 껐습니다"),
    );
    expect(within(box).queryByRole("button", { name: /끄기/ })).toBeNull();
  });

  test("a pull request that is the session's work says so, lists what came in, newest first, and its auto-replies turn off", async () => {
    const own = wait({
      session_id: SESSION.id,
      follows: true,
      note: null,
      target: { ...wait().wait.target, kind: "pr_review" },
      events: [
        waitEvent({
          kind: "pr_review",
          state: "delivered",
          turn_id: "4",
          review: { author: "mona", state: "CHANGES_REQUESTED" },
        }),
        waitEvent({
          state: "dropped",
          drop_reason: "not_own_commit",
          checks: { failed_count: 1, failed: ["unit"] },
        }),
        waitEvent({
          state: "dropped",
          drop_reason: "nothing_to_do",
          checks: { failed_count: 0, failed: [] },
        }),
        waitEvent({ kind: "pr_review", comment: { author: "hubot" } }),
      ],
    });
    let open: Watch[] = [own];
    let ended: Watch[] = [];
    renderAt(
      PATH,
      routes((request) => watchServer(open, ended)(request), {
        [`POST /v1/waits/${own.wait.id}/cancel`]: () => {
          const off = {
            ...own.wait,
            state: "ended" as const,
            end_reason: "cancelled_by_person",
            ended_at: "2026-12-16T03:00:00.000Z",
          };
          open = [];
          ended = [{ type: "wait", wait: off }];
          return json(200, { wait: off, receipt_id: crypto.randomUUID() });
        },
      }),
    );
    const box = await cards();
    const card = within(box).getByRole("article", {
      name: "PR #491 · 이 PR 담당",
    });
    const lines = () =>
      within(within(card).getByRole("list", { name: "받은 이벤트" }))
        .getAllByRole("listitem")
        .map((line) =>
          (line.textContent ?? "").replace(/^.*\d\d:\d\d12월 14일/, ""),
        );
    const recent = [
      "댓글이 달림 (hubot)다음 턴에서 함께 봄",
      "CI 끝남: 모두 통과넘기지 않음 · 고칠 것이 없음",
      "CI 끝남: 실패 1 (unit)넘기지 않음 · 다른 사람이 올린 commit",
    ];
    expect(lines()).toEqual(recent);
    const user = await setupUser();
    await user.click(
      within(card).getByRole("button", { name: "이전 소식 1개 더 보기" }),
    );
    expect(lines()).toEqual([
      ...recent,
      "리뷰가 달림: 수정 요청 (mona)이어서 일함",
    ]);

    await user.click(
      within(card).getByRole("button", { name: "PR #491 자동 응답 끄기" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "이 PR의 자동 응답을 끌까요?",
    });
    expect(dialog.textContent).toContain("세션은 멈추지 않고");
    await user.click(
      within(dialog).getByRole("button", { name: "자동 응답 끄기" }),
    );
    await within(box).findByText("자동 응답을 껐습니다.");
    expect(
      within(box).queryByRole("button", { name: /자동 응답 끄기/ }),
    ).toBeNull();
  });

  /** A pull request whose auto-replies were turned off, and may be on again. */
  const offReplies = (over: Parameters<typeof wait>[0] = {}) =>
    wait({
      session_id: SESSION.id,
      follows: true,
      note: null,
      target: { ...wait().wait.target, kind: "pr_review" },
      state: "ended",
      end_reason: "cancelled_by_person",
      ended_at: "2026-12-16T03:00:00.000Z",
      can_turn_on: true,
      ...over,
    });

  test.each([
    ["on again", true, "자동 응답을 켰습니다"],
    ["over by then", false, "지금은 켤 수 없는 PR입니다"],
  ] as const)(
    "a pull request whose auto-replies are off stays on the card as off, and one press has them %s",
    async (_, turnsOn, said) => {
      const was = offReplies();
      let open: Watch[] = [];
      let ended: Watch[] = [was];
      const path = `/v1/waits/${was.wait.id}/turn-on`;
      const { api } = renderAt(
        PATH,
        routes((request) => watchServer(open, ended)(request), {
          [`POST ${path}`]: () => {
            const { can_turn_on: _can, ...over } = was.wait;
            ended = [{ type: "wait", wait: over }];
            const on = {
              ...over,
              state: "waiting" as const,
              end_reason: null,
              ended_at: null,
            };
            if (turnsOn) open = [{ type: "wait", wait: on }];
            return json(200, {
              wait: turnsOn ? on : over,
              receipt_id: turnsOn ? crypto.randomUUID() : null,
            });
          },
        }),
      );
      const box = await cards();
      const card = within(box).getByRole("article", {
        name: "PR #491 · 이 PR 담당",
      });
      expect(card.textContent).toContain("꺼짐12월 16일 · 사람이 끔");
      await (await setupUser()).click(
        within(card).getByRole("button", { name: "PR #491 자동 응답 켜기" }),
      );
      const posted = api.calls.filter((call) => call.method === "POST");
      expect(posted).toHaveLength(1);
      await screen.findByText(new RegExp(said));
      const [now, ...more] = within(await cards()).queryAllByRole("article");
      expect(more).toHaveLength(0);
      if (!turnsOn) {
        expect(now === undefined).toBe(true);
        return;
      }
      expect(now?.textContent).toContain("기다리는 중");
      expect(
        within(now as HTMLElement).getByRole("button", {
          name: "PR #491 자동 응답 끄기",
        }),
      ).toBeTruthy();
    },
  );

  test("auto-replies that cannot be turned on now stay off, and the press hears that", async () => {
    const was = offReplies();
    renderAt(
      PATH,
      routes(watchServer([], [was]), {
        [`POST /v1/waits/${was.wait.id}/turn-on`]: () =>
          json(200, { wait: was.wait, receipt_id: null }),
      }),
    );
    const [card] = within(await cards()).getAllByRole("article");
    const button = within(card as HTMLElement).getByRole("button", {
      name: "PR #491 자동 응답 켜기",
    });
    await (await setupUser()).click(button);
    await screen.findByText(
      "지금은 이 PR의 자동 응답을 켤 수 없습니다. 할 일이 있으면 세션에 적어 주세요.",
    );
    expect(card?.textContent).toContain("꺼짐");
  });

  test("a reader who may not turn another's auto-replies off sees that they are off, and no button", async () => {
    renderAt(
      PATH,
      routes(watchServer([], [offReplies({ asked_by: OTHERS })]), {
        "GET /v1/auth/me": () => json(200, memberMe()),
      }),
    );
    const [card] = within(await cards()).getAllByRole("article");
    expect(card?.textContent).toContain("꺼짐");
    expect(within(card as HTMLElement).queryAllByRole("button")).toHaveLength(
      0,
    );
  });

  test("a wait set again after a restart is on the card at once, with no turn between", async () => {
    const armed = wait({ session_id: SESSION.id });
    const { expires_at: until, target } = armed.wait;
    let open: Watch[] = [];
    renderAt(
      PATH,
      routes((request) => watchServer(open)(request), {
        [`GET /v1/sessions/${SESSION.id}/restarts`]: () =>
          json(200, {
            can_rearm: true,
            items: [
              {
                at: "2026-12-16T03:00:00.000Z",
                by: { user_id: USER_ID, name: "Owner" },
                through_turn_id: "4",
                closed: false,
                stopped_turn: false,
                requests_cancelled: 0,
                items: [
                  {
                    type: "wait",
                    id: armed.wait.id,
                    until,
                    block: open.length > 0 ? "rearmed" : null,
                    target: {
                      kind: target.kind,
                      repository: target.repository,
                      pull_request_number: target.pull_request_number,
                    },
                  },
                ],
              },
            ],
          }),
        [`POST /v1/sessions/${SESSION.id}/rearm`]: () => {
          open = [armed];
          return json(200, { block: null, receipt_id: crypto.randomUUID() });
        },
      }),
    );
    const again = await screen.findByRole("button", { name: /다시 걸기$/ });
    expect(screen.queryByRole("region", { name: "추적 중인 작업" })).toBeNull();
    await (await setupUser()).click(again);
    expect((await cards()).textContent).toContain("PR #491 · CI가 끝나면");
  });

  test("a follow-up of an agent the reader is no longer told of is shown, with no way to turn it off", async () => {
    const mine = { ...followUp({}, SESSION.id), agent_id: null };
    renderAt(PATH, routes(watchServer([mine])));
    const [card] = within(await cards()).getAllByRole("article");
    expect(card?.textContent).toContain("PR 리뷰가 달렸는지 본다");
    expect(within(card as HTMLElement).queryAllByRole("button")).toHaveLength(
      0,
    );
  });

  test("a follow-up that woke is a reminder in the chat, by when it did; one turned off is not", async () => {
    // The server keeps no note of one that ended.
    const ended = (over: Parameters<typeof followUp>[0]) =>
      followUp({ note: null, ...over }, SESSION.id);
    renderAt(
      PATH,
      routes(
        watchServer(
          [],
          [
            ended({
              state: "woken",
              ended_at: "2026-12-15T01:30:00.000Z",
              woken_turn_id: crypto.randomUUID(),
            }),
            ended({
              state: "cancelled",
              end_reason: "cancelled_by_person",
              ended_at: "2026-12-16T00:00:00.000Z",
            }),
          ],
        ),
      ),
    );
    const reminded = await waitFor(() => {
      const lines = [
        ...document.querySelectorAll("[data-slot=session-reminded]"),
      ].map((line) => line.textContent);
      expect(lines).toHaveLength(1);
      return lines[0];
    });
    expect(reminded).toBe("리마인드 · 12월 15일 10:30스레드를 다시 보기");
  });

  test.each([
    ["fix_limit", "세 번 고쳐도 실패해 멈춤"],
    ["commit_limit", "같은 commit의 실패를 이미 두 번 봄"],
  ] as const)(
    "the log says of checks waited for no more why (%s), and not that the work is done",
    async (reason, why) => {
      renderAt(
        `${PATH}?tab=activity`,
        routes(
          watchServer(
            [],
            [
              wait({
                state: "ended",
                end_reason: "done",
                ended_at: "2026-12-16T03:00:00.000Z",
                note: null,
                events: [
                  waitEvent({
                    state: "dropped",
                    drop_reason: reason,
                    checks: { failed_count: 1, failed: ["integration"] },
                  }),
                ],
              }),
            ],
          ),
        ),
      );
      const line = await waitFor(async () => {
        const [ended] = (await logLines()).filter((one) =>
          one.startsWith("지켜보는 중"),
        );
        expect(ended).toBeDefined();
        return ended;
      });
      expect(line).toContain(`12월 16일 · ${why}`);
      expect(line).not.toContain("할 일을 마침");
    },
  );

  test("the log says of each line its state, when it was set, when and why it ended, and its own asker", async () => {
    renderAt(
      `${PATH}?tab=activity`,
      routes(
        watchServer(
          [
            wait({
              state: "held",
              held_reason: "same_failure",
              held_at: "2026-12-15T03:00:00.000Z",
            }),
          ],
          [
            wait({
              state: "ended",
              end_reason: "done",
              ended_at: "2026-12-16T03:00:00.000Z",
              created_at: "2026-12-14T05:00:00.000Z",
              note: null,
              asked_by: { kind: "slack_user" },
              events: [
                waitEvent({
                  state: "delivered",
                  turn_id: "4",
                  checks: { failed_count: 1, failed: ["integration"] },
                }),
              ],
            }),
          ],
        ),
      ),
    );
    // The open and the ended are two lists, read apart.
    await waitFor(async () => {
      const lines = await logLines();
      expect(
        lines.filter((line) => line.startsWith("지켜보는 중")),
      ).toHaveLength(2);
    });
    const lines = await logLines();
    const of = (tag: string) => lines.filter((line) => line.startsWith(tag));
    const [ended, held] = of("지켜보는 중");
    expect(held).toContain("멈춤 · 같은 실패 세 번");
    expect(held).toContain("12월 15일부터");
    expect(held).toContain("건 때 12월 14일 12:00");
    expect(held).toContain("Owner");
    expect(ended).toContain("끝남");
    expect(ended).toContain("12월 16일 · 할 일을 마침");
    // Who asked is not a person Werft knows: nobody's name is put there.
    expect(ended).not.toContain("Owner");
    expect(of("이어서 함").join()).toContain("PR #491의 CI가 끝나 이어서 함");
    // The chat's line for the same turn says it too.
    expect(
      [...document.querySelectorAll("[data-slot=session-inserted]")].map(
        (line) => line.textContent,
      ),
    ).toEqual([expect.stringContaining("PR #491의 CI가 끝나 이어서 함")]);
    expect(lines.join()).not.toContain("리마인드");
  });

  test("where the server refuses the list there is no card, no line and no word of it", async () => {
    renderAt(
      `${PATH}?tab=activity`,
      routes(() =>
        json(404, {
          error: { code: "NOT_FOUND", message: "x", request_id: "r" },
        }),
      ),
    );
    await waitFor(async () => expect(await logLines()).not.toEqual([]));
    expect(screen.queryByRole("region", { name: "추적 중인 작업" })).toBeNull();
    expect(document.body.textContent).not.toContain("지켜보는 중");
  });
});
