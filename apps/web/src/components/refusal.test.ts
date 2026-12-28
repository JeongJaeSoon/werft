import { describe, expect, test } from "bun:test";
import { setupDom } from "@werft-ai/ui/test-support/dom";

await setupDom();
// After the DOM: the route modules pull in the UI.
const { ApiError } = await import("@werft-ai/client");
const { translate } = await import("../i18n/i18n.tsx");
const { reasonCode, reasonKey } = await import("./refusal.ts");
const { agentRefusal } = await import("./agent-refusal.ts");
const { newSessionRefusal } = await import(
  "../routes/agent-detail/new-session.tsx"
);
const { changeRefusal } = await import("../routes/achievement-rule-checks.ts");
const { failureText } = await import("../routes/workspace-github-new-app.tsx");
const { keyRefusal } = await import(
  "../routes/workspace-github-app-dialogs.tsx"
);
const { skillRefusalText } = await import("../routes/settings-skills.tsx");
const { repositoryRefusalText } = await import(
  "../routes/skill-repositories-data.ts"
);

const t = (
  key: Parameters<typeof translate>[1],
  vars?: Record<string, string | number>,
) => translate("ko", key, vars);

const refused = (status: number, code: string, details: unknown) =>
  new ApiError(status, code as "REVISION_CONFLICT", "server words", {
    details,
  });
const because = (status: number, code: string, reason: string) =>
  refused(status, code, { reason_code: reason });

/** What every screen wrote before the one helper. */
const castCopy = (error: { details: unknown }) =>
  (error.details as { reason_code?: unknown } | null)?.reason_code;

// Every screen read the same way names this refusal, whatever it was.
const CONFLICT = "다른 곳에서 먼저 바꿨습니다 — 다시 불러온 뒤 시도하세요.";

describe("reasonCode", () => {
  test("화면마다 쓰던 캐스트와 같은 입력에 같은 값을 낸다", () => {
    const details: unknown[] = [
      null,
      undefined,
      {},
      { reason_code: "name_taken" },
      { reason_code: 7 },
      { reason_code: null },
      { other: "x" },
      "text",
      0,
      ["reason_code"],
    ];
    for (const one of details) {
      const error = refused(409, "REVISION_CONFLICT", one);
      expect(reasonCode(error)).toBe(castCopy(error));
    }
    expect(reasonCode(because(409, "REVISION_CONFLICT", "name_taken"))).toBe(
      "name_taken",
    );
    // ApiError keeps a missing body as null.
    expect(reasonCode(refused(409, "REVISION_CONFLICT", undefined))).toBe(
      undefined,
    );
  });
});

describe("reasonKey", () => {
  const reasons = { name_taken: "achievementRules.nameTaken" } as const;

  test("표에 있는 이유만 그 문구 key를 낸다", () => {
    expect(
      reasonKey(because(409, "REVISION_CONFLICT", "name_taken"), reasons),
    ).toBe("achievementRules.nameTaken");
    expect(
      reasonKey(because(409, "REVISION_CONFLICT", "other"), reasons),
    ).toBeNull();
    expect(reasonKey(refused(409, "REVISION_CONFLICT", null), reasons)).toBe(
      null,
    );
    expect(
      reasonKey(refused(409, "REVISION_CONFLICT", { reason_code: 1 }), reasons),
    ).toBeNull();
  });

  test("Object의 이름(constructor, toString)은 표에 없는 이유로 본다", () => {
    for (const name of ["constructor", "toString", "__proto__"]) {
      expect(
        reasonKey(because(409, "REVISION_CONFLICT", name), reasons),
      ).toBeNull();
    }
  });
});

// One refusal each screen names and one it does not.
describe("화면별 거절 문구", () => {
  test("에이전트와 새 세션: 예산이 0이면 누가 정하는지 말하고, 모르는 이유는 공통 문구", () => {
    const refusals = (reason: string) => {
      const error = because(409, "AGENT_NOT_RUNNABLE", reason);
      return [
        agentRefusal(t, error, "admin"),
        newSessionRefusal(error, t, "ko"),
      ];
    };
    for (const line of refusals("agent_budget_zero")) {
      expect(line).toBe(
        "월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 어드민이 예산을 정하면 쓸 수 있습니다.",
      );
    }
    for (const line of refusals("something_else")) {
      expect(line).toContain("이 에이전트는 지금 쓸 수 없습니다");
    }
  });

  test("성과 규칙: 이름이 겹치면 그 문구, 모르는 이유는 공통 문구", () => {
    expect(
      changeRefusal(
        t,
        because(409, "REVISION_CONFLICT", "name_taken"),
        "admin",
      ),
    ).toBe("같은 이름이 이미 있습니다.");
    expect(
      changeRefusal(
        t,
        because(409, "REVISION_CONFLICT", "limit_reached"),
        "admin",
        "type",
      ),
    ).toBe(
      "보관하지 않은 성과 종류는 50개까지입니다. 종류 하나를 보관한 뒤 다시 하세요.",
    );
    // The server's reason wins over the 403 sentence.
    expect(
      changeRefusal(t, because(403, "FORBIDDEN", "name_taken"), "member"),
    ).toBe("같은 이름이 이미 있습니다.");
    expect(
      changeRefusal(
        t,
        because(409, "REVISION_CONFLICT", "something_else"),
        "admin",
      ),
    ).toBe(CONFLICT);
  });

  test("새 GitHub App: 거절된 code는 그 문구, 모르는 이유는 공통 문구", () => {
    expect(
      failureText(t, because(400, "BAD_REQUEST", "code_rejected"), "admin"),
    ).toBe(
      "GitHub가 이 요청을 받지 않았습니다(만료되었거나 이미 쓰였습니다). 다시 시작하세요.",
    );
    expect(
      failureText(t, because(400, "BAD_REQUEST", "toString"), "admin"),
    ).toBe("입력을 확인하고 다시 보내세요.");
  });

  test("GitHub App 연결: 같은 App은 그 문구, 저장소가 꺼졌으면 저장소 문구, 모르는 이유는 공통 문구", () => {
    expect(
      keyRefusal(t, because(409, "ALREADY_EXISTS", "same_app"), "admin"),
    ).toBe(
      "이미 다른 역할로 연결된 App입니다. 작성용과 리뷰 승인용은 다른 App이어야 합니다.",
    );
    expect(
      keyRefusal(
        t,
        because(503, "BACKEND_UNAVAILABLE", "secret_store_off"),
        "admin",
      ),
    ).toBe(
      "비밀 저장소를 사용할 수 없습니다. 운영자에게 저장소 설정을 확인해 달라고 요청하세요.",
    );
    expect(
      keyRefusal(t, because(409, "REVISION_CONFLICT", "constructor"), "admin"),
    ).toBe(CONFLICT);
  });

  test("스킬 목록: 승인되지 않은 버전은 그 문구, 모르는 이유는 공통 문구", () => {
    expect(
      skillRefusalText(
        t,
        because(409, "REVISION_CONFLICT", "not_approved"),
        "admin",
      ),
    ).toBe("승인된 버전만 지정할 수 있습니다.");
    expect(
      skillRefusalText(
        t,
        because(409, "REVISION_CONFLICT", "something_else"),
        "admin",
      ),
    ).toBe(CONFLICT);
  });

  test("스킬 저장소: 소유자가 바뀌었으면 그 문구, 모르는 이유는 공통 문구", () => {
    expect(
      repositoryRefusalText(
        t,
        because(409, "REVISION_CONFLICT", "owner_changed"),
        "admin",
        "ko",
      ),
    ).toBe(
      "저장소 소유자가 추가할 때와 다릅니다. 저장소를 제거한 뒤 다시 추가합니다.",
    );
    expect(
      repositoryRefusalText(
        t,
        because(409, "REVISION_CONFLICT", "something_else"),
        "admin",
        "ko",
      ),
    ).toBe(CONFLICT);
  });
});
