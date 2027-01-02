import { describe, expect, test } from "bun:test";
import type { SessionDetail } from "@werft-ai/contracts";
import { json, me, memberMe } from "../test-support/fake-api.ts";
import { workSession, workSessionDetail } from "../test-support/fake-work.ts";
import { appHarness } from "../test-support/render-app.tsx";

const { cleanup, renderAt, screen } = await appHarness();

const base = workSessionDetail(workSession("웹훅 고치기", "idle"));
const pausing = (
  over: Partial<SessionDetail> = {},
  reason:
    | "checkpoint_unavailable"
    | "mirror_error"
    | "long_turn"
    | "pending_request" = "checkpoint_unavailable",
): SessionDetail => ({
  ...base,
  admission_state: "pausing",
  available_actions: ["resume", "terminate"],
  attention: { code: "PAUSE_BLOCKED", reason },
  ...over,
});
const closing = (
  over: Partial<SessionDetail> = {},
  reason:
    | "checkpoint_unavailable"
    | "execution_pending" = "checkpoint_unavailable",
): SessionDetail => ({
  ...base,
  admission_state: "closing",
  available_actions: ["terminate"],
  attention: { code: "CLOSE_BLOCKED", reason },
  ...over,
});
const owner = () => {
  const who = me();
  return {
    ...who,
    permissions: [
      ...who.permissions.filter((one) => one !== "session.execution_revoke"),
      "session.execution_revoke" as const,
    ],
  };
};

const open = (
  session: () => SessionDetail,
  who = owner(),
  locale: "ko" | "ja" = "ko",
) =>
  renderAt(
    `/sessions/${base.id}`,
    {
      "GET /v1/auth/me": () => json(200, who),
      [`GET /v1/sessions/${base.id}`]: () => json(200, session()),
    },
    locale,
  );
const band = () =>
  document.querySelector<HTMLElement>("[data-status=session-stuck-save]");
/** What the page says of it, once the page is there. */
async function said(
  session: SessionDetail,
  who = owner(),
  locale: "ko" | "ja" = "ko",
) {
  open(() => session, who, locale);
  await screen.findByRole("heading", { level: 1 });
  const text = band()?.textContent ?? null;
  cleanup();
  return text;
}

describe("저장하지 못해 끝나지 않는 일시 정지와 닫기", () => {
  test("일시 정지: 오너에게는 저장 공간을 보라고 하고, 긴급 정지하면 무엇이 남지 않는지 말한다", async () => {
    expect(await said(pausing())).toBe(
      "작업을 저장하지 못해 일시 정지가 끝나지 않고 있습니다. 저장은 계속 다시 시도합니다. 서버의 저장 공간을 확인해 보세요. 기다릴 수 없으면 [긴급 정지]로 바로 멈출 수 있습니다. 그러면 마지막으로 저장한 뒤에 바꾼 파일과 나눈 이야기는 에이전트에게 남지 않습니다.",
    );
  });

  test("일시 정지: 긴급 정지할 수 없는 사람에게는 권하지 않고 오너에게 알리라고 한다", async () => {
    expect(await said(pausing(), memberMe())).toBe(
      "작업을 저장하지 못해 일시 정지가 끝나지 않고 있습니다. 저장은 계속 다시 시도합니다. 계속 이러면 오너에게 알려 주세요.",
    );
  });

  test("닫기: 메뉴에 있는 [세션 종료]를 말하고, 없는 [긴급 정지]는 오너에게도 말하지 않는다", async () => {
    const close = "작업을 저장하지 못해 세션을 닫지 못하고 있습니다.";
    const end =
      "기다릴 수 없으면 [세션 종료]로 바로 닫을 수 있습니다. 그러면 마지막으로 저장한 뒤에 바꾼 파일은 남지 않을 수 있습니다.";
    const retrying = "저장은 계속 다시 시도합니다.";
    expect(await said(closing())).toBe(
      `${close} ${retrying} 서버의 저장 공간을 확인해 보세요. ${end}`,
    );
    const member = `${close} ${retrying} 계속 이러면 오너에게 알려 주세요.`;
    expect(await said(closing(), memberMe())).toBe(`${member} ${end}`);
    // Who may not end it is told of no button.
    expect(await said(closing({ controllable: false }), memberMe())).toBe(
      member,
    );
    expect(await said(closing({ available_actions: [] }), memberMe())).toBe(
      member,
    );
  });

  test("기록의 일부를 잃은 실행은 다시 저장해 본다고 하지 않는다", async () => {
    const text = await said(pausing({}, "mirror_error"));
    expect(text).toContain("일시 정지가 끝나지 않고 있습니다.");
    expect(text).not.toContain("다시 시도");
  });

  const held = (
    checkpoint_pending_reason: string | null,
    kind?: string,
  ): Partial<SessionDetail> => ({
    durability: {
      ...base.durability,
      checkpoint_pending_reason,
      checkpoint_pending_cause:
        kind === undefined ? null : { kind, path: null },
    },
  });

  test("켜 둔 프로그램 때문이면 그렇다고 하고, 저장 공간을 보라고 하지 않는다", async () => {
    const program =
      "작업을 저장하지 못해 일시 정지가 끝나지 않고 있습니다. 에이전트가 켜 둔 프로그램이 아직 돌고 있습니다. 그 프로그램이 끝나야 저장됩니다. 저장은 계속 다시 시도합니다.";
    const session = pausing(held("background_writer"));
    expect(await said(session)).toBe(
      `${program} 기다릴 수 없으면 [긴급 정지]로 바로 멈출 수 있습니다. 그러면 마지막으로 저장한 뒤에 바꾼 파일과 나눈 이야기는 에이전트에게 남지 않습니다.`,
    );
    expect(await said(session, memberMe())).toBe(
      `${program} 계속 이러면 오너에게 알려 주세요.`,
    );
  });

  test("저장 공간은 까닭이 거기 있거나 모를 때만 말한다", async () => {
    const storage = "저장 공간";
    for (const over of [
      held("publish_failed", "storage"),
      held("publish_failed", "a_later_kind"),
      held("publish_failed"),
      held("turn_in_flight"),
    ])
      expect(await said(pausing(over))).toContain(storage);
    for (const over of [
      held("publish_failed", "merge_conflict"),
      held("workspace_too_large"),
    ])
      expect(await said(pausing(over))).not.toContain(storage);
  });

  test("다시 해 보지 않는 저장은 다시 시도한다고 하지 않는다", async () => {
    expect(await said(pausing(held("workspace_too_large")))).not.toContain(
      "다시 시도",
    );
  });

  test("일본어는 문장 사이를 띄우지 않는다", async () => {
    expect(await said(pausing(), memberMe(), "ja")).toBe(
      "作業を保存できず、一時停止が完了していません。保存は引き続き再試行します。続くようならオーナーに知らせてください。",
    );
  });

  test("저장 때문이 아니면 말하지 않는다", async () => {
    for (const session of [
      pausing({}, "long_turn"),
      pausing({}, "pending_request"),
      closing({}, "execution_pending"),
      pausing({ attention: null }),
      base,
    ])
      expect(await said(session)).toBeNull();
  });

  test("긴급 정지한 뒤에는 그 띠만 있다", async () => {
    const stopped = pausing({
      execution_revocation: {
        at: "2026-12-24T03:00:00.000Z",
        by: "owner",
        reason: "stop_other",
        execution_gone: false,
      },
    });
    expect(await said(stopped)).toBeNull();
  });
});
