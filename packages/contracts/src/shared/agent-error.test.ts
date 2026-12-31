import { describe, expect, test } from "bun:test";
import { GITHUB_REFUSAL_VALUES } from "../github/github-settings.ts";
import {
  type AgentError,
  agentError,
  agentErrorJson,
  OUTSIDE_TEXT_MAX,
  readAgentError,
  withOutsideText,
} from "./agent-error.ts";
import {
  AGENT_NEXT_VALUES,
  AGENT_ONLY_ERROR_DEFINITIONS,
} from "./agent-error-rows.ts";
import { AGENT_TOOL_ERROR_DEFINITIONS } from "./agent-tool-rows.ts";
import {
  API_ERROR_DEFINITIONS,
  ERROR_DEFINITIONS,
  isAgentErrorCode,
} from "./error-definitions.ts";

const tellings = Object.entries(ERROR_DEFINITIONS).flatMap(
  ([code, { agent }]) => (agent === undefined ? [] : [{ code, agent }]),
);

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
    expect(said).toBe(`${"가".repeat(OUTSIDE_TEXT_MAX - 5)}[mask`);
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
