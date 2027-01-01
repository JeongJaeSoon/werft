import { describe, expect, test } from "bun:test";
import { agentErrorSchema } from "../action/action-broker.ts";
import {
  type ConversationToolKind,
  conversationRefusalError,
} from "../domain/conversation-refusals.ts";
import { GITHUB_REFUSAL_VALUES } from "../github/github-settings.ts";
import {
  type AgentError,
  type AgentErrorType,
  type AgentWho,
  agentError,
  agentErrorJson,
  OUTSIDE_TEXT_CUT,
  OUTSIDE_TEXT_MAX,
  readAgentError,
  withOutsideText,
} from "./agent-error.ts";
import {
  AGENT_ERROR_TYPES,
  AGENT_NEXT_VALUES,
  AGENT_ONLY_ERROR_DEFINITIONS,
  type AgentNext,
  type AgentTelling,
} from "./agent-error-rows.ts";
import { AGENT_TOOL_ERROR_DEFINITIONS } from "./agent-tool-rows.ts";
import {
  API_ERROR_DEFINITIONS,
  ERROR_DEFINITIONS,
  isAgentErrorCode,
} from "./error-definitions.ts";
import { toldErrorSchema } from "./told-error.ts";

const tellings = Object.entries(ERROR_DEFINITIONS).flatMap(
  ([code, { agent }]) => (agent === undefined ? [] : [{ code, agent }]),
);

/** What each kind can leave to do, and who can be the one to do it. */
const FITS: Record<
  AgentErrorType,
  { next: readonly AgentNext[]; who: readonly AgentWho[] }
> = {
  invalid_request: {
    next: ["fix_call", "ask_person", "check_first", "stop"],
    who: ["requester"],
  },
  werft_setting: {
    next: ["ask_person", "fix_call", "retry_later"],
    who: ["workspace_owner", "agent_manager", "requester", "address_opener"],
  },
  werft_server_setting: { next: ["ask_person", "fix_call"], who: ["operator"] },
  no_permission: {
    next: ["ask_person", "stop"],
    who: ["requester", "agent_manager", "agent_team"],
  },
  person_decision: {
    next: AGENT_NEXT_VALUES,
    who: ["requester", "approver", "workspace_owner", "agent_manager"],
  },
  budget: { next: ["ask_person", "retry_later"], who: ["workspace_owner"] },
  werft_rule: { next: AGENT_NEXT_VALUES, who: ["requester", "merger"] },
  service_refused: {
    next: ["ask_person", "fix_call", "retry_later", "stop"],
    who: ["github_admin", "reviewer", "requester"],
  },
  rate_limit: { next: ["retry_later"], who: [] },
  network_error: { next: ["retry_later", "fix_call"], who: [] },
  service_no_answer: {
    next: ["retry_later", "check_first", "fix_call"],
    who: [],
  },
  werft_unavailable: {
    next: ["retry_later", "check_first", "ask_person"],
    who: ["workspace_owner"],
  },
  unexpected_error: { next: ["check_first", "retry_later"], who: [] },
  cause_unknown: {
    next: ["check_first", "retry_later", "ask_person", "stop"],
    who: ["requester", "workspace_owner", "agent_manager"],
  },
  cause_withheld: { next: ["stop", "check_first"], who: [] },
};

describe("what the table tells an agent", () => {
  test("what is refused for a secret says how to write a placeholder", () => {
    for (const { agent } of [
      ERROR_DEFINITIONS.SECRET_FOUND,
      ERROR_DEFINITIONS.PUSH_HOLDS_SECRET,
    ]) {
      expect(agent?.message).toContain("`<your-token>`");
    }
  });

  test("every row says something whole, and what to do next", () => {
    for (const { code, agent } of tellings) {
      expect(agent.message, code).toMatch(/^[A-Z{].*[.}]$/s);
      expect(new Set(agent.next).size, code).toBe(agent.next.length);
      for (const next of agent.next) expect(AGENT_NEXT_VALUES).toContain(next);
    }
  });

  test("a row that sends it to a person names one, and no other row does", () => {
    expect(
      tellings
        .filter(
          ({ agent }) =>
            agent.next.includes("ask_person") !== (agent.who !== undefined),
        )
        .map(({ code }) => code),
    ).toEqual([]);
    expect(
      tellings
        .filter(({ agent }) => agent.where && !agent.who)
        .map(({ code }) => code),
    ).toEqual([]);
  });

  test("every row has one of the kinds, and it stands right after the code", () => {
    expect(
      tellings
        .filter(({ agent }) => !AGENT_ERROR_TYPES.includes(agent.type))
        .map(({ code }) => code),
    ).toEqual([]);
    expect(Object.keys(agentError("SESSION_STOPPED")).slice(0, 3)).toEqual([
      "code",
      "type",
      "message",
    ]);
  });

  test("a row's kind fits what is to be done and who can do it", () => {
    expect(
      tellings
        .filter(
          ({ agent }) =>
            agent.next.some((next) => !FITS[agent.type].next.includes(next)) ||
            (agent.who !== undefined &&
              !FITS[agent.type].who.includes(agent.who)),
        )
        .map(({ code, agent }) => `${code}: ${agent.type}`),
    ).toEqual([]);
  });

  test("[보안] what gives no cause away is of one kind, and nothing else is of it", () => {
    for (const { code, agent } of tellings) {
      expect(agent.type === "cause_withheld", code).toBe(
        agent.reason === "withheld",
      );
    }
    expect(agentError("FORBIDDEN").type).toBe("cause_withheld");
  });

  test("what has a cause nobody knows says so", () => {
    expect(
      tellings
        .filter(
          ({ agent }) =>
            agent.type === "cause_unknown" && agent.reason !== "unknown",
        )
        .map(({ code }) => code),
    ).toEqual([]);
  });

  test("[보안] a channel, session or repository that cannot be seen is of the kind its one answer has", () => {
    const said = (kind: ConversationToolKind, reason: string) => {
      const { code, type } = conversationRefusalError(kind, { reason });
      return [reason, code, type];
    };
    expect([
      said("channel", "not_found"),
      said("channel", "private_elsewhere"),
      said("decision", "unknown_task"),
      said("decision", "unknown_repository"),
      said("repository", "private_repository"),
      said("wait", "not_readable"),
      said("scheduled_work", "not_found"),
      said("channel", "a reason of another release"),
    ]).toEqual([
      ["not_found", "channel_not_found", "invalid_request"],
      ["private_elsewhere", "channel_private_elsewhere", "werft_rule"],
      ["unknown_task", "task_not_open", "invalid_request"],
      ["unknown_repository", "repository_unknown", "invalid_request"],
      ["private_repository", "repository_not_public", "no_permission"],
      ["not_readable", "not_found", "invalid_request"],
      ["not_found", "not_found", "invalid_request"],
      ["a reason of another release", "forbidden", "cause_withheld"],
    ]);
  });

  test("a row without a kind, or of an unknown one, does not compile", () => {
    const row = { message: "No.", next: ["stop"] } as const;
    // @ts-expect-error no `type`
    const none: AgentTelling = row;
    // @ts-expect-error not one of them
    const other: AgentTelling = { ...row, type: "of_another" };
    expect([none, other]).toHaveLength(2);
  });

  test("a code only an agent reads is no API code, and is in the table once", () => {
    const own = [
      ...Object.keys(AGENT_ONLY_ERROR_DEFINITIONS),
      ...Object.keys(AGENT_TOOL_ERROR_DEFINITIONS),
    ];
    expect(own.filter((code) => code in API_ERROR_DEFINITIONS)).toEqual([]);
    expect(new Set(own).size).toBe(own.length);
  });

  test("every reason of the GitHub gate has a row", () => {
    expect(
      GITHUB_REFUSAL_VALUES.filter(
        (reason) => !isAgentErrorCode(reason.toUpperCase()),
      ),
    ).toEqual([]);
  });
});

const GITHUB_NAMES =
  "(in English: Manage agents > this agent > GitHub; in Korean: 에이전트 관리 > 이 에이전트 > GitHub; in Japanese: エージェント管理 > このエージェント > GitHub)";

describe("an error for an agent", () => {
  test("names the person and the screen, and starts of the record's id", () => {
    const id = crypto.randomUUID();
    const agentId = crypto.randomUUID();
    expect(
      agentError("REVIEW_OFF", {
        place: { consoleOrigin: "https://werft.example/", agentId },
        id,
      }),
    ).toEqual({
      code: "review_off",
      type: "werft_setting",
      message:
        "Approving reviews is turned off for this agent in Werft's settings. GitHub was not asked.",
      who: "a manager of this agent (in English Agent manager, in Korean 에이전트 관리자, in Japanese エージェント管理者) or a workspace owner (in English Owner, in Korean 오너, in Japanese オーナー)",
      where: `https://werft.example/agents/${agentId}?tab=github ${GITHUB_NAMES}`,
      next: "ask_person",
      id: `e_${id.slice(0, 8)}`,
    });
  });

  test("without the console's address, or the agent, says the way there", () => {
    const menu = `Werft console ${GITHUB_NAMES}`;
    expect(agentError("REVIEW_OFF").where).toBe(menu);
    expect(
      agentError("REVIEW_OFF", {
        place: { consoleOrigin: "https://werft.example" },
      }).where,
    ).toBe(menu);
  });

  test("the place that makes it picks the next step, and who goes with it", () => {
    const later = agentError("NO_FORGE", {
      next: "retry_later",
      retryAfter: 30,
    });
    expect(later).toMatchObject({
      next: "retry_later",
      retry_after: 30,
      reason: "unknown",
    });
    expect(later.who).toBeUndefined();
    expect(later.where).toBeUndefined();
    expect(
      agentError("NO_FORGE", { retryAfter: 30 }).retry_after,
    ).toBeUndefined();
  });

  test("a value is put in as it is", () => {
    expect(
      agentError("BASE_NOT_FOUND", { fill: { base: "$&-{base}" } }).message,
    ).toBe(
      "No pull request was opened: the repository has no branch named $&-{base} to merge into.",
    );
  });

  test("does not compile with a gap, or a code without words for an agent", () => {
    // @ts-expect-error the message names a branch
    agentError("BASE_NOT_FOUND");
    // @ts-expect-error not one of the row's
    agentError("REVIEW_OFF", { next: "retry_later" });
    // @ts-expect-error a row with no words for an agent
    expect(() => agentError("SLACK_RECONNECT_REQUIRED")).toThrow();
  });
});

describe("an error handed on by another part of Werft", () => {
  const told = agentError("RELEASE_TOO_NEW", {
    fill: {
      package: "p",
      version: "2",
      date: "d",
      days: 7,
      from: "f",
      note: "",
    },
    retryAfter: "f",
    id: crypto.randomUUID(),
  });

  test("is read as it was made, and without what it does not name", () => {
    expect(readAgentError(JSON.parse(JSON.stringify(told)))).toEqual(told);
    expect(readAgentError({ ...told, added_later: "x", who: 3 })).toEqual(told);
  });

  test("is read from a release before `type` and from one after with another", () => {
    const { type: _, ...before } = told;
    expect(readAgentError(before)).toEqual(before);
    const after = { ...told, type: "added_later" };
    expect(readAgentError(after)).toEqual(after);
    expect(readAgentError({ ...told, type: 3 })).toEqual(before);
    expect(toldErrorSchema.parse({ error: before, names: [] }).error).toEqual(
      before,
    );
    expect(agentErrorSchema.parse(told)).toEqual(told as never);
    expect(agentErrorSchema.parse(before)).toEqual(before as never);
  });

  test("is no error for an agent when it does not say what to do in a way known here", () => {
    for (const value of [
      null,
      "text",
      {},
      { ...told, next: "something_new" },
      { ...told, message: undefined },
      { ...told, code: 403 },
    ]) {
      expect(readAgentError(value)).toBeNull();
    }
  });
});

describe("another service's own words", () => {
  const error: AgentError = agentError("GITHUB_REFUSED", {
    fill: { status: 403 },
  });

  test("are masked before they are cut", () => {
    const secret = "s".repeat(20);
    const text = `${"가".repeat(OUTSIDE_TEXT_MAX - 5)}${secret} end`;
    const said = withOutsideText(error, text, (whole) =>
      whole.replace(secret, "[masked]"),
    ).outside_text;
    expect(said).toBe(
      `${"가".repeat(200)}${OUTSIDE_TEXT_CUT}${"가".repeat(88)}[masked] end`,
    );
  });

  test("keep their start and their end when they are long, and are whole up to the limit", () => {
    const said = (text: string) =>
      withOutsideText(error, text, (whole) => whole).outside_text;
    const whole = "나".repeat(OUTSIDE_TEXT_MAX);
    expect(said(whole)).toBe(whole);
    expect(said(`시작${whole}끝`)).toBe(
      `시작${"나".repeat(198)}${OUTSIDE_TEXT_CUT}${"나".repeat(99)}끝`,
    );
  });

  test("are a page's words alone, masked again once its marks are out", () => {
    const page =
      "<!DOCTYPE html><html><head><style>b{}</style><script>let a = 1 < 2</script></head>" +
      "<body><h1>502 Bad&nbsp;Gateway</h1><!-- x --><p>key: sec<b>ret</b></p></body></html>";
    expect(
      withOutsideText(error, page, (text) =>
        text.replace("sec ret", "[masked]"),
      ).outside_text,
    ).toBe("502 Bad Gateway key: [masked]");
    const code = "expected <T> but got a < b";
    expect(withOutsideText(error, code, (text) => text).outside_text).toBe(
      code,
    );
  });

  test("are left out when there are none", () => {
    for (const text of [null, undefined, " \n"]) {
      expect(withOutsideText(error, text, (whole) => whole)).toEqual(error);
    }
  });

  test("are read under one key, with the rest", () => {
    expect(
      JSON.parse(
        agentErrorJson(withOutsideText(error, "no", (whole) => whole)),
      ),
    ).toEqual({ error: { ...error, outside_text: "no" } });
  });
});
