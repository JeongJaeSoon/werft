import { describe, expect, test } from "bun:test";
import {
  GITHUB_FAILURE_WORDS,
  PUSH_INTENT_REFUSAL_VALUES,
  USER_LOCALE_VALUES,
  WORKFLOWS_PUSH_REASON_VALUES,
} from "@werft-ai/contracts";
import { PULL_REQUEST_STAGE_ERRORS } from "../action/ports/pull-request-drain.ts";
import {
  ACTION_NOTICE_RESULTS,
  type ActionNotice,
} from "../ports/action-notice.ts";
import { actionNoticeText } from "./action-notice.ts";

const base = {
  repository: "app",
  branch: "agent/s-1",
  commit: "a".repeat(40),
  number: 12,
  reason: "head_moved",
} satisfies Omit<ActionNotice, "result">;

describe("action notices", () => {
  test("every result has words in every language, naming what it reports", () => {
    for (const locale of USER_LOCALE_VALUES) {
      for (const result of ACTION_NOTICE_RESULTS) {
        const text = actionNoticeText(locale, { ...base, result });
        expect(text).toContain("app");
        if (
          result === "opened" ||
          result === "pr_updated" ||
          result === "pr_closed"
        ) {
          expect(text).toContain("12");
        }
        if (result === "pushed" || result === "pr_updated") {
          expect(text).toContain("aaaaaaa");
        }
      }
    }
  });

  test("no failure shows its code: each says why in words, and only a cause nobody checked says it was not found", () => {
    // Codes a notice carries that say no more than that it broke off.
    const uncaused = ["push_failed", "forge_failed", "intent_invalid"];
    const ended = [
      ...PUSH_INTENT_REFUSAL_VALUES.map((code) => ["push_cancelled", code]),
      ...[
        "catalog_changed",
        "checkpoint_unavailable",
        "default_branch",
        "github_refused",
        "github_settings_unsupported",
        "internal_registry_address",
        "lease_expired",
        "no_push_credential",
        "non_fast_forward",
        "push_failed",
        "remote_rejected",
        "unrelated_history",
        "attribution_mismatch",
      ].map((code) => ["push_failed", code]),
      ...PULL_REQUEST_STAGE_ERRORS.filter(
        (code) => code !== "target_refused",
      ).map((code) => ["pr_failed", code]),
    ] as Array<[ActionNotice["result"], string]>;
    for (const locale of USER_LOCALE_VALUES) {
      const say = (result: ActionNotice["result"], reason: string) =>
        actionNoticeText(locale, { ...base, result, reason });
      for (const [result, code] of ended) {
        const text = say(result, code);
        expect(text).toMatch(/^.*app agent\/s-1\n.{12,}$/);
        expect(text).not.toContain(code);
        expect(text.split("\n")[1] === say(result, "").split("\n")[1]).toBe(
          uncaused.includes(code),
        );
        // Only the remote's own refusal speaks of the archive and access.
        expect(/archived|アーカイブ/.test(text)).toBe(
          code === "remote_rejected",
        );
      }
    }
  });

  test("a push GitHub refused for a workflow file says what to ask for in place of the code", () => {
    const failed = { ...base, result: "push_failed" } as const;
    for (const locale of USER_LOCALE_VALUES) {
      const texts = WORKFLOWS_PUSH_REASON_VALUES.map((reason) =>
        actionNoticeText(locale, { ...failed, reason }),
      );
      expect(new Set(texts).size).toBe(texts.length);
      for (const [index, text] of texts.entries()) {
        expect(text).toContain("app agent/s-1\n");
        expect(text).not.toContain("push_failed");
        expect(text).toMatch(/workflow/i);
        expect(text).not.toContain(WORKFLOWS_PUSH_REASON_VALUES[index]);
      }
    }
    expect(actionNoticeText("ko", { ...failed, reason: "workflows_off" })).toBe(
      'push하지 못했어요: app agent/s-1\nworkflow 파일을 push하려면 Werft에서 "workflow 파일 수정과 CI 결과 보기"를 켜야 해요. 워크스페이스 어드민에게 에이전트 GitHub 설정에서 켜 달라고 요청하세요.',
    );
    expect(
      actionNoticeText("ko", {
        ...failed,
        reason: "workflows_permission_missing",
      }),
    ).toContain(
      "GitHub App에 Workflows 권한이 필요해요. 워크스페이스 어드민에게 요청하세요.",
    );
  });

  test("workflows off names the switch that is off: the agent's settings, the workspace ceiling, or both (94S-2453)", () => {
    const ko = (reason: (typeof WORKFLOWS_PUSH_REASON_VALUES)[number]) =>
      actionNoticeText("ko", { ...base, result: "push_failed", reason });
    // The agent's settings alone: the words it had before.
    expect(ko("workflows_off")).toContain("에이전트 GitHub 설정에서 켜 달라고");
    expect(ko("workflows_off")).not.toContain("상한");
    expect(ko("workflows_ceiling_off")).toBe(
      'push하지 못했어요: app agent/s-1\nworkflow 파일을 push하려면 워크스페이스 GitHub 상한에서 "workflow 파일 수정과 CI 결과 보기"를 켜야 해요. 이 상한은 워크스페이스 어드민만 바꿀 수 있으니 그분들에게 요청하세요.',
    );
    expect(ko("workflows_ceiling_off")).not.toContain("에이전트 GitHub 설정");
    expect(ko("workflows_both_off")).toBe(
      'push하지 못했어요: app agent/s-1\nworkflow 파일을 push하려면 워크스페이스 GitHub 상한과 에이전트 GitHub 설정에서 "workflow 파일 수정과 CI 결과 보기"를 둘 다 켜야 해요. 워크스페이스 어드민에게 상한부터 켜 달라고 요청하세요.',
    );
    for (const locale of ["en", "ja"] as const) {
      const text = (reason: (typeof WORKFLOWS_PUSH_REASON_VALUES)[number]) =>
        actionNoticeText(locale, { ...base, result: "push_failed", reason });
      expect(text("workflows_ceiling_off")).toMatch(/workspace admin|管理者/);
      expect(text("workflows_both_off")).toMatch(/workspace admin|管理者/);
      expect(text("workflows_off")).not.toMatch(/ceiling|上限|owner/);
    }
  });

  test("a push held back for a file's name names it as code, and says a moved one counts and a person can push it", () => {
    const say = (locale: "ko" | "en" | "ja", files?: string[]) =>
      actionNoticeText(locale, {
        ...base,
        result: "push_failed",
        reason: "secret_found",
        ...(files === undefined ? {} : { files }),
      });
    const files = ["apps/server.pem", "[a](https://x.test)`*b*`/id_rsa"];
    const named = "`apps/server.pem`, `[a](https://x.test)?*b*?/id_rsa`";
    expect(say("ko", files)).toEndWith(
      `저장소에 이미 있던 것을 옮기거나 권한만 바꿨어도 막아요. 필요하면 사람이 직접 push할 수 있어요.\n막은 파일: ${named}`,
    );
    expect(say("en", files)).toEndWith(
      `was only moved or had its permissions changed. If it is needed, a person can push it themselves.\nFiles: ${named}`,
    );
    expect(say("ja", files)).toEndWith(
      `移動したり権限を変えたりしただけでも止めます。必要な場合は、人が直接pushできます。\n止めたファイル: ${named}`,
    );
    expect(say("ko", [])).toBe(say("ko"));
    expect(say("ko")).not.toContain("막은 파일:");
  });

  // Slack notices speak 해요체; tests/korean-copy.test.ts (합니다체) covers
  // the console's screens, not the thread.
  test("every Korean thread notice is in 해요체", () => {
    const reasons = Object.keys(GITHUB_FAILURE_WORDS.en);
    for (const result of ACTION_NOTICE_RESULTS) {
      for (const reason of reasons) {
        const text = actionNoticeText("ko", { ...base, result, reason });
        expect(text).toMatch(/요[.:]?/);
        expect(text).not.toMatch(/(니다|십시오)/);
      }
    }
  });

  test("the languages differ, and an unknown reader reads English", () => {
    const notice = { ...base, result: "opened" } as const;
    const en = actionNoticeText("en", notice);
    expect(actionNoticeText("ko", notice)).not.toBe(en);
    expect(actionNoticeText("ja", notice)).not.toBe(en);
    expect(actionNoticeText(null, notice)).toBe(en);
    expect(actionNoticeText(undefined, notice)).toBe(en);
  });
});
