import { expect, test } from "bun:test";
import {
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import {
  type SurfaceCardClaim,
  type SurfaceOutboxEntry,
  type SurfaceUnansweredTurn,
  WORKER_OWNERSHIP_LOST_REASON,
} from "@werft-ai/platform";
import { slackNoticeNow } from "./slack-notice-over.ts";
import { enqueueSlackTurnAnswers } from "./slack-outbox-enqueue.ts";
import { slackOwnershipLostNotice } from "./slack-prompts.ts";

const SESSION = "00000000-0000-4000-8000-000000000001";

const turn = (
  turnId: number,
  over: Partial<SurfaceUnansweredTurn>,
): SurfaceUnansweredTurn => ({
  sessionLinkId: "link-1",
  sessionId: SESSION,
  workspaceId: "workspace-1",
  agentId: "agent-1",
  slackAppId: "app-1",
  installationId: "installation-1",
  channelId: "C0OPS",
  threadTs: "100.000100",
  locale: "ko",
  turnId,
  sources: null,
  state: "failed",
  requesterSlackUserId: "U0ASKER",
  events: [],
  ...over,
});

async function rowsFor(turns: SurfaceUnansweredTurn[]) {
  const rows: SurfaceOutboxEntry[] = [];
  await enqueueSlackTurnAnswers({
    outbox: {
      unansweredTurns: async () => turns,
      enqueue: async (entry) => {
        rows.push(entry);
        return "enqueued" as const;
      },
    },
    consoleOrigin: "https://console.example",
    limit: 10,
  });
  return rows;
}

const buttons = (blocks: unknown[] | undefined) =>
  (blocks ?? []).flatMap((block) => {
    const { type, elements } = block as {
      type: string;
      elements?: { action_id?: string; value?: string; url?: string }[];
    };
    return type === "actions" ? (elements ?? []) : [];
  });

test("a turn its worker's lost lease ended is told as the turn's one failure notice, with the button that goes on from it", async () => {
  const [row, plain] = await rowsFor([
    turn(3, { terminalReason: WORKER_OWNERSHIP_LOST_REASON }),
    turn(4, {}),
  ]);
  // The key every failed turn's notice has: the outbox takes it once.
  expect(row?.kind).toBe("failure_notice");
  expect(row?.dedupeKey).toBe("failure:link-1:3");
  expect(row?.body.text).toBe(
    "작업이 중간에 끊겼어요. 서버 연결이 잠시 끊겼어요. 마지막 저장 지점 뒤에 한 일은 확인이 필요해요.",
  );
  expect(row?.body.text).not.toContain(SLACK_NOTICE_MESSAGES.ko.failed);
  const [go, open] = buttons(row?.body.blocks);
  expect(go?.action_id).toBe(SLACK_INTERACTION_ACTIONS.turnContinue);
  expect(JSON.parse(go?.value ?? "")).toEqual({ s: SESSION, r: "3" });
  expect(JSON.stringify(row?.body.blocks)).toContain("이어서 하기");
  expect(open?.url).toBe(`https://console.example/sessions/${SESSION}`);
  // Any other failed turn keeps the plain notice, with no button.
  expect(plain?.body.text).toBe(SLACK_NOTICE_MESSAGES.ko.failed);
  expect(plain?.body.blocks).toBeUndefined();
});

const texts = (blocks: unknown[] | undefined) =>
  (blocks ?? []).map((block) => {
    const { type, text, elements } = block as {
      type: string;
      text?: { text: string };
      elements?: { text?: string }[];
    };
    return type === "actions"
      ? "actions"
      : `${type}: ${text?.text ?? elements?.[0]?.text}`;
  });

test.each([
  [
    "ko",
    "하던 턴이 끊겼습니다.",
    "마지막 저장 뒤에 한 일은 남아 있을 수 있습니다.",
    "이어서 하기",
  ],
  [
    "en",
    "The turn was cut off.",
    "Work done after the last save may still be there.",
    "Continue",
  ],
  [
    "ja",
    "作業中のターンが途切れました。",
    "最後の保存の後に行った作業は残っている場合があります。",
    "続きから進める",
  ],
] as const)(
  "a turn whose worker went away is told with no cause, what may remain beside the button, and the same button (%s)",
  async (locale, said, beside, label) => {
    const [row] = await rowsFor([
      turn(3, { terminalReason: "worker_gone", locale }),
    ]);
    expect(row?.kind).toBe("failure_notice");
    expect(row?.dedupeKey).toBe("failure:link-1:3");
    expect(row?.body.text).toBe(`${said} ${beside}`);
    expect(texts(row?.body.blocks)).toEqual([
      `section: 🛑 ${said}`,
      `context: ${beside}`,
      "actions",
    ]);
    const [go, open] = buttons(row?.body.blocks) as {
      action_id?: string;
      value?: string;
      url?: string;
      text?: { text: string };
    }[];
    expect(go?.action_id).toBe(SLACK_INTERACTION_ACTIONS.turnContinue);
    expect(go?.text?.text).toBe(label);
    expect(JSON.parse(go?.value ?? "")).toEqual({ s: SESSION, r: "3" });
    expect(open?.url).toBe(`https://console.example/sessions/${SESSION}`);
  },
);

const OUTSIDE = {
  ko: {
    beside:
      "마지막 저장 뒤에 한 일은 남아 있을 수 있습니다. 이어서 하면, push나 댓글처럼 바깥에 이미 한 일이 있는지 먼저 확인하라고 에이전트에게 알립니다.",
    alone:
      "이어서 하면, push나 댓글처럼 바깥에 이미 한 일이 있는지 먼저 확인할게요.",
  },
  en: {
    beside:
      "Work done after the last save may still be there. If you continue, the agent is told to check first for anything it already did outside, such as a push or a comment.",
    alone:
      "If you continue, I will first check for anything I already did outside, such as a push or a comment.",
  },
  ja: {
    beside:
      "最後の保存の後に行った作業は残っている場合があります。続けると、push やコメントなど、外部ですでに行ったことがないか先に確認するよう、エージェントに伝えます。",
    alone:
      "続ける場合は、push やコメントなど、外部ですでに行ったことがないか先に確認します。",
  },
};

test.each([
  ["worker_gone", {}, "beside"],
  ["worker_gone", { cutTurnRetry: "gave_up" }, "beside"],
  [WORKER_OWNERSHIP_LOST_REASON, {}, "alone"],
  ["storage_unavailable", {}, "alone"],
] as const)(
  "a cut-off turn that may have done something outside says beside its button that this is looked for first (%s %j)",
  async (terminalReason, over, which) => {
    for (const locale of ["ko", "en", "ja"] as const) {
      const [row] = await rowsFor([
        turn(3, { ...over, terminalReason, locale, reachedOutside: true }),
      ]);
      const [said, beside, actions] = texts(row?.body.blocks);
      expect([beside, actions]).toEqual([
        `context: ${OUTSIDE[locale][which]}`,
        "actions",
      ]);
      expect(`section: 🛑 ${row?.body.text}`).toBe(
        `${said} ${OUTSIDE[locale][which]}`,
      );
    }
  },
);

test.each([
  ["worker_ownership_lost", "ownershipLost"],
  ["worker_gone", "workerGone"],
  ["storage_unavailable", "storageUnavailable"],
] as const)(
  "once its work goes on, the notice of a turn ended for %s keeps its words, says so where its buttons were, and has none",
  async (terminalReason, said) => {
    const [row] = await rowsFor([turn(3, { terminalReason, locale: "ko" })]);
    if (row?.body.tells === undefined) throw new Error("no notice");
    const after = await slackNoticeNow(
      { ...row, channelId: "C0ROOM1" } as unknown as SurfaceCardClaim,
      row.body.tells,
      { standing: "went_on" },
    );
    if (after === "keep") throw new Error("the notice was left as it was");
    expect(after.text).toContain(SLACK_NOTICE_MESSAGES.ko[said]);
    expect(after.text).toEndWith("이어서 하고 있어요");
    expect(texts(after.blocks).at(-1)).toBe("context: 이어서 하고 있어요");
    expect(buttons(after.blocks)).toEqual([]);
  },
);

test.each([
  [
    "ko",
    "저장 서버에 닿지 못해 이번 요청을 끝내지 못했어요. 이 요청에서 바뀐 파일은 저장되지 않았어요. [이어서 하기]를 누르면 이 요청부터 다시 해요.",
    "이어서 하기",
  ],
  [
    "en",
    "Couldn't reach the storage server, so this request didn't finish. Files changed in it weren't saved. Press [Continue] to pick it up again from this request.",
    "Continue",
  ],
  [
    "ja",
    "保存サーバーに接続できず、この依頼を完了できませんでした。この依頼で変更したファイルは保存されていません。[続きから進める]を押すと、この依頼からやり直します。",
    "続きから進める",
  ],
] as const)(
  "a turn its worker ended for a storage server it could not reach says so, names the button under it, and carries the same button (%s)",
  async (locale, said, label) => {
    const [row] = await rowsFor([
      turn(3, { terminalReason: "storage_unavailable", locale }),
    ]);
    expect(row?.kind).toBe("failure_notice");
    expect(row?.dedupeKey).toBe("failure:link-1:3");
    expect(row?.body.text).toBe(said);
    // The words name the button by the label it carries.
    expect(said).toContain(`[${label}]`);
    expect(texts(row?.body.blocks)).toEqual([`section: 🛑 ${said}`, "actions"]);
    const [go, open] = buttons(row?.body.blocks) as {
      action_id?: string;
      value?: string;
      url?: string;
      text?: { text: string };
    }[];
    expect(go?.action_id).toBe(SLACK_INTERACTION_ACTIONS.turnContinue);
    expect(go?.text?.text).toBe(label);
    expect(JSON.parse(go?.value ?? "")).toEqual({ s: SESSION, r: "3" });
    expect(open?.url).toBe(`https://console.example/sessions/${SESSION}`);
  },
);

test("each cut-off reason gets its own notice: the lost lease and the gone worker the button, an emergency stop's turn none", async () => {
  const read = async (terminalReason: string) => {
    const [row] = await rowsFor([turn(3, { terminalReason })]);
    return [
      row?.body.text,
      buttons(row?.body.blocks).map((button) => button.action_id),
    ];
  };
  expect(await read("worker_ownership_lost")).toEqual([
    "작업이 중간에 끊겼어요. 서버 연결이 잠시 끊겼어요. 마지막 저장 지점 뒤에 한 일은 확인이 필요해요.",
    ["turn.continue", "prompt.open_web"],
  ]);
  expect(await read("worker_gone")).toEqual([
    "하던 턴이 끊겼습니다. 마지막 저장 뒤에 한 일은 남아 있을 수 있습니다.",
    ["turn.continue", "prompt.open_web"],
  ]);
  // The stop itself told the thread (markCutTurnsTold); a turn of it that
  // reached here all the same gets the plain line and nothing to press.
  expect(await read("emergency_stopped")).toEqual([
    SLACK_NOTICE_MESSAGES.ko.failed,
    [],
  ]);
});

test("how the turn ended decides its notice: a budget refusal recorded before the lease went does not take the button away", async () => {
  // A later refusal would go to the person who asked alone; this does not.
  const [row] = await rowsFor([
    turn(3, {
      terminalReason: WORKER_OWNERSHIP_LOST_REASON,
      budgetRefusal: { owner: "user", first: false },
    }),
  ]);
  expect(row?.kind).toBe("failure_notice");
  expect(row?.surfaceUserId).toBeNull();
  expect(row?.body.text).toBe(SLACK_NOTICE_MESSAGES.ko.ownershipLost);
  expect(buttons(row?.body.blocks)[0]?.action_id).toBe(
    SLACK_INTERACTION_ACTIONS.turnContinue,
  );
});

test("a cut-off turn run again by itself is told in one line, with nothing to press and no one called", async () => {
  const [row] = await rowsFor([
    turn(3, {
      terminalReason: "worker_gone",
      cutTurnRetry: "again",
      workspaceToolsSkipped: "requester",
    }),
  ]);
  expect(row?.kind).toBe("failure_notice");
  expect(row?.dedupeKey).toBe("failure:link-1:3");
  expect(row?.body.text).toBe(SLACK_NOTICE_MESSAGES.ko.cutTurnRetrying);
  expect(row?.body.blocks).toBeUndefined();
  expect(row?.body.mention_user_ids).toBeUndefined();
  // A progress line, which a muted thread is not sent.
  expect(row?.body.progress_only).toBe(true);
});

test.each([
  [
    "ko",
    "하던 턴이 끊겨 다시 시도했지만 이어 가지 못했습니다.",
    "마지막 저장 뒤에 한 일은 남아 있을 수 있습니다.",
  ],
  [
    "en",
    "The turn was cut off, and trying again did not get it going.",
    "Work done after the last save may still be there.",
  ],
  [
    "ja",
    "作業中のターンが途切れ、再試行しましたが続けられませんでした。",
    "最後の保存の後に行った作業は残っている場合があります。",
  ],
] as const)(
  "the last run of it says the retries ended, beside the same button (%s)",
  async (locale, said, beside) => {
    const [row] = await rowsFor([
      turn(5, {
        terminalReason: WORKER_OWNERSHIP_LOST_REASON,
        cutTurnRetry: "gave_up",
        locale,
      }),
    ]);
    expect(row?.body.text).toBe(`${said} ${beside}`);
    expect(texts(row?.body.blocks)).toEqual([
      `section: 🛑 ${said}`,
      `context: ${beside}`,
      "actions",
    ]);
    expect(buttons(row?.body.blocks)[0]?.action_id).toBe(
      SLACK_INTERACTION_ACTIONS.turnContinue,
    );
    expect(row?.body.mention_user_ids).toEqual(["U0ASKER"]);
  },
);

const SAID = [
  {
    type: "assistant",
    payload: { type: "assistant", text: "It is 1,204." },
  },
] as unknown as SurfaceUnansweredTurn["events"];

const ANSWERED = {
  terminalReason: "worker_gone",
  cutTurnRetry: "gave_up",
  answeredUnsaved: true,
  events: SAID,
} as const satisfies Partial<SurfaceUnansweredTurn>;

test.each([
  [
    "ko",
    "답은 나왔지만 작업 기록을 저장하지 못했습니다.",
    "이 답에서 말한 파일이나 바뀐 파일은 남지 않았을 수 있습니다. 다시 하면 이 요청을 처음부터 다시 합니다.",
    "처음부터 다시 하기",
  ],
  [
    "en",
    "The answer came, but the work behind it wasn't saved.",
    "Files it names or changed may not have been kept. Running it again starts this request from the beginning.",
    "Run again",
  ],
  [
    "ja",
    "回答は出ましたが、作業の記録を保存できませんでした。",
    "この回答で触れたファイルや変更したファイルは残っていない場合があります。やり直すと、この依頼を最初から実行します。",
    "最初からやり直す",
  ],
] as const)(
  "a turn cut off once it had answered is answered first, and then told that its work was not saved, with a plain button that runs it again (%s)",
  async (locale, said, beside, again) => {
    const [reply, notice, ...rest] = await rowsFor([
      turn(3, { ...ANSWERED, locale }),
    ]);
    expect(rest).toEqual([]);
    expect(reply?.kind).toBe("reply");
    expect(reply?.body.text).toBe("It is 1,204.");
    expect(notice?.kind).toBe("failure_notice");
    expect(notice?.dedupeKey).toBe("failure:link-1:3");
    expect(notice?.body.text).toBe(`${said} ${beside}`);
    expect(texts(notice?.body.blocks)).toEqual([
      `section: 🛑 ${said}`,
      `context: ${beside}`,
      "actions",
    ]);
    const [press] = buttons(notice?.body.blocks);
    expect(press).toMatchObject({
      action_id: SLACK_INTERACTION_ACTIONS.turnContinue,
      text: { text: again },
    });
    expect(press).not.toHaveProperty("style");
    // Whoever asked is called once, by the answer.
    expect(reply?.body.mention_user_ids).toEqual(["U0ASKER"]);
    expect(notice?.body.mention_user_ids).toBeUndefined();
  },
);

test("the answer of such a turn is the very post a turn that ended well has, so each check of one is a check of the other, and it goes once", async () => {
  const notes = {
    workspaceToolsSkipped: "requester",
    sources: { messages: [] },
  } as unknown as Partial<SurfaceUnansweredTurn>;
  const [late] = await rowsFor([turn(3, { ...ANSWERED, ...notes })]);
  const [done] = await rowsFor([
    turn(3, { state: "completed", events: SAID, ...notes }),
  ]);
  expect(done?.dedupeKey).toBe("reply:link-1:3");
  expect(done?.body.text).not.toBe("It is 1,204.");
  expect(late).toEqual(done as SurfaceOutboxEntry);
});

test.each([
  [
    "ko",
    "답은 나왔지만 작업 기록을 저장하지 못했습니다. 답은 웹에서 볼 수 있습니다. 이 답에서",
  ],
  [
    "en",
    "The answer came, but the work behind it wasn't saved. You can read the answer on the web. Files it",
  ],
  [
    "ja",
    "回答は出ましたが、作業の記録を保存できませんでした。 回答はウェブで確認できます。この回答で",
  ],
] as const)(
  "where its answer is not to be told, the notice alone is, says where the answer is, and calls whoever asked (%s)",
  async (locale, says) => {
    const [row, ...rest] = await rowsFor([
      turn(3, { ...ANSWERED, events: [], locale }),
    ]);
    expect(rest).toEqual([]);
    expect(row?.body.text).toStartWith(says);
    expect(buttons(row?.body.blocks)[1]?.url).toBe(
      `https://console.example/sessions/${SESSION}`,
    );
    expect(row?.body.mention_user_ids).toEqual(["U0ASKER"]);
  },
);

test.each([
  [
    "ko",
    "게스트가 마지막으로 저장한 루틴의 작업이에요",
    "멤버로 확인되지 않은 사람이 마지막으로 저장한 루틴의 작업이에요",
  ],
  [
    "en",
    "Work of a routine a guest last saved",
    "Work of a routine last saved by someone not confirmed to be a member",
  ],
  [
    "ja",
    "ゲストが最後に保存したルーティンの作業です",
    "メンバーと確認できていない人が最後に保存したルーティンの作業です",
  ],
] as const)(
  "a routine's cut-off run names the routine and whose it is above the button (%s)",
  async (locale, guest, unconfirmed) => {
    const cut = { terminalReason: "worker_gone", locale } as const;
    const [before] = await rowsFor([turn(3, cut)]);
    for (const [by, whose] of [
      ["guest", guest],
      ["unconfirmed", unconfirmed],
    ] as const) {
      const named = async (name: string | null) =>
        (await rowsFor([turn(3, { ...cut, outsideRoutine: { name, by } })]))[0];
      const row = await named("아침 정리");
      const line = `'아침 정리' · ${whose}`;
      const [said, ...rest] = texts(before?.body.blocks);
      expect(texts(row?.body.blocks)).toEqual([
        said ?? "",
        `section: ${line}`,
        ...rest,
      ]);
      expect(row?.body.text).toBe(`${before?.body.text}\n${line}`);
      expect(buttons(row?.body.blocks)).toEqual(buttons(before?.body.blocks));
      // One no longer found has no name to give.
      expect(texts((await named(null))?.body.blocks)).toContain(
        `section: ${whose}`,
      );
    }
  },
);

test("a routine's name is shown as written: it calls no one and links nowhere", async () => {
  const name = "<!channel> <@U0OTHER> <https://evil.example|여기> & <#C0OPS>";
  const [row] = await rowsFor([
    turn(3, {
      terminalReason: "worker_gone",
      cutTurnRetry: "gave_up",
      outsideRoutine: { name, by: "guest" },
    }),
  ]);
  const block = (row?.body.blocks ?? []).find((each) =>
    JSON.stringify(each).includes("U0OTHER"),
  );
  // Slack reads no control in plain text.
  expect(block).toMatchObject({
    type: "section",
    text: { type: "plain_text", text: expect.stringContaining(name) },
  });
  const text = row?.body.text ?? "";
  expect(text).toContain("&lt;!channel&gt; &lt;@U0OTHER&gt;");
  expect(text).toContain("&amp;");
  expect(text).not.toMatch(/[<>]/);
  expect(row?.body.mention_user_ids).toEqual(["U0ASKER"]);
});

test("a link that is not safe to show is left out, and the button stays", () => {
  const notice = slackOwnershipLostNotice({
    locale: "en",
    sessionId: SESSION,
    turnId: 3,
    linkUrl: "javascript:alert(1)",
  });
  expect(buttons(notice.blocks).map((button) => button.action_id)).toEqual([
    SLACK_INTERACTION_ACTIONS.turnContinue,
  ]);
});
