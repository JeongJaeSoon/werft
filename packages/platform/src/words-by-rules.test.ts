import { describe, expect, test } from "bun:test";
import { approvalInputHash } from "@werft-ai/runtime-core";
import {
  type CheckedForWorkspace,
  type CompanyRules,
  checkedWith,
  SecretFilterError,
} from "@werft-ai/system";
import { companyRules } from "@werft-ai/testkit/company-rules";
import type { AuthorizationPolicy } from "./access-control/index.ts";
import { callApproved } from "./action/tools/approval.ts";
import { createConversationCallExecutor } from "./conversations/conversation-call-executor.ts";
import { addressAskPart } from "./extensions/builtin/parts/address-ask.ts";
import { progressPart } from "./extensions/builtin/parts/progress.ts";
import { repositoryCommandsPart } from "./extensions/builtin/parts/repository-commands.ts";
import { threadPostPart } from "./extensions/builtin/parts/thread-post.ts";
import { givingTools } from "./handoffs/giving-tools.ts";
import { handoffConfirmation } from "./handoffs/handoff-confirmation.ts";
import { handoffPart } from "./handoffs/handoff-part.ts";
import { ASK_GIVER_TOOL } from "./handoffs/handoff-tool-names.ts";
import { createSessionHandoffService } from "./handoffs/session-handoffs.ts";
import { MASKED } from "./text-checks.ts";

// Where an agent's words are kept or shown, each by the rules of its
// workspace: what a rule that blocks a push finds, and what any other does.

const KEY = "사번-1234";
const PERSONAL = "고객 1700000000";
const BOTH = `담당 ${KEY} ${PERSONAL}`;
const RULES = companyRules(
  { name: "사번", regex: /사번-\d{4}/g },
  { name: "고객 번호", regex: /\d{10}/g, blocksPush: false },
);
const ALL_HIDDEN = "담당 [가린 값: 사번] 고객 [가린 값: 고객 번호]";
const KEY_HIDDEN = `담당 [가린 값: 사번] ${PERSONAL}`;
const BROKEN: CompanyRules = {
  names: new Set(),
  find: () => Promise.reject(new Error("no search")),
};

const SESSION = "11111111-1111-4111-8111-111111111111";
const WORKSPACE = "22222222-2222-4222-8222-222222222222";
const CALL = { sessionId: SESSION, attemptId: "att-1", requestId: "req-1" };

/** The rules, and whose they were asked for. */
function by(rules: CompanyRules = RULES) {
  const asked: unknown[] = [];
  const checked: CheckedForWorkspace = (owner, run, options) => {
    asked.push(owner);
    return checkedWith({ rules, ...options }, run);
  };
  return { asked, checked };
}
const unchecked = by(BROKEN).checked;

describe("[보안] a progress note", () => {
  const write = async (checked: CheckedForWorkspace) => {
    const written: unknown[] = [];
    const { tools } = progressPart(
      {
        write: async (_call, note) => {
          written.push(note);
          return true;
        },
      },
      checked,
    );
    const outcome = await Promise.resolve(
      tools?.[0]?.call({ now: BOTH }, CALL),
    ).catch((error: unknown) => error);
    return { outcome, written };
  };

  test("is kept with what any rule finds hidden", async () => {
    const { asked, checked } = by();
    expect((await write(checked)).written).toMatchObject([{ now: ALL_HIDDEN }]);
    expect(asked).toEqual([{ sessionId: SESSION }]);
  });

  test("is not kept while the rules cannot check it", async () => {
    const { outcome, written } = await write(unchecked);
    expect(outcome).toBeInstanceOf(SecretFilterError);
    expect(written).toEqual([]);
  });
});

test("[보안] the reason a repository's commands ended with is kept with what any rule finds hidden", async () => {
  const kept: unknown[] = [];
  const report = (checked: CheckedForWorkspace) =>
    Promise.resolve(
      repositoryCommandsPart(
        {
          available: async () => true,
          record: async (_grant, said) => {
            kept.push(said);
            return said.outcome;
          },
        },
        checked,
      ).tools?.[0]?.call(
        { repository: "web", outcome: "failed", reason: BOTH },
        CALL,
      ),
    );
  await report(by().checked);
  expect(kept).toMatchObject([{ repository: "web", reason: ALL_HIDDEN }]);
  await expect(report(unchecked)).rejects.toThrow(SecretFilterError);
  expect(kept).toHaveLength(1);
});

test("[보안] why an address is asked for is kept with what any rule finds hidden", async () => {
  const kept: string[] = [];
  const offer = (checked: CheckedForWorkspace) =>
    Promise.resolve(
      addressAskPart({
        store: {
          offer: async ({ host, why }) => {
            kept.push(why);
            return { outcome: "offered", host, port: 443, why };
          },
        },
        authorization: {
          authorize: async () => ({ outcome: "allow" }),
        } as unknown as AuthorizationPolicy,
        turnOf: async () => ({
          workspaceId: WORKSPACE,
          agentId: "33333333-3333-4333-8333-333333333333",
          askers: ["44444444-4444-4444-8444-444444444444"],
          handed: false,
          outsiders: false,
        }),
        consoleOrigin: null,
        checked,
      }).tools?.[0]?.call({ host: "notes.example", why: BOTH }, CALL),
    );
  const { asked, checked } = by();
  expect(JSON.stringify(await offer(checked))).not.toContain(KEY);
  expect(kept).toEqual([ALL_HIDDEN]);
  expect(asked).toEqual([{ workspaceId: WORKSPACE }]);
  await expect(offer(unchecked)).rejects.toThrow(SecretFilterError);
  expect(kept).toHaveLength(1);
});

test("[보안] a post to a thread is told hidden for a rule that blocks a push alone", async () => {
  const posted: unknown[] = [];
  const post = (text: string, checked: CheckedForWorkspace) =>
    Promise.resolve(
      threadPostPart({
        posts: {
          target: async () => ({
            workspaceId: WORKSPACE,
            agentId: "agent-1",
            channelId: "C0ROOM",
            place: "internal",
          }),
          listed: async () => "allow",
          post: async (input: unknown) => {
            posted.push(input);
            return "posted";
          },
        },
        channels: {
          sharing: { sharingOf: async () => "internal" },
          guests: { guestsIn: async () => "absent" },
        },
        checked,
      } as unknown as Parameters<typeof threadPostPart>[0]).tools?.[0]?.call(
        { text },
        CALL,
      ),
    );
  await post(KEY, by().checked);
  await post(PERSONAL, by().checked);
  expect(posted).toMatchObject([
    { text: KEY, hidden: true },
    { text: PERSONAL, hidden: false },
  ]);
  await expect(post("글", unchecked)).rejects.toThrow(SecretFilterError);
  expect(posted).toHaveLength(2);
});

describe("[보안] an answer of a call that serves no session", () => {
  const answer = async (said: unknown, checked: CheckedForWorkspace) => {
    const result = await createConversationCallExecutor({
      calls: {
        issue: async () => ({
          outcome: "issued",
          callId: "call-1",
          token: crypto.randomUUID(),
          expiresAt: new Date(),
        }),
        giveUp: async () => ({ outcome: "timed_out" }),
        countMalformed: async () => {},
      } as never,
      egressUrl: "http://egress-proxy:3129/",
      http: async () => ({
        status: 200,
        headers: new Headers(),
        text: JSON.stringify({
          type: "message",
          role: "assistant",
          content: [{ type: "text", text: JSON.stringify(said) }],
        }),
      }),
      logger: { warn: () => {} },
      checked,
    }).run({
      workspaceId: WORKSPACE,
      connectionId: "conn-1",
      model: "claude-haiku-5",
      maxTokens: 64,
      system: "",
      messages: [{ role: "user", content: "?" }],
      parse: (text: string) => JSON.parse(text) as unknown,
    } as never);
    return result.outcome === "answered" ? result.value : result.outcome;
  };

  test("is given with its words hidden, and what it chose as it chose it", async () => {
    const { asked, checked } = by();
    const chosen = {
      decision: "speak",
      reason: "asked",
      reply_to: "1700000000.000100",
      kind: "1700000000",
    };
    expect(await answer({ ...chosen, summary: BOTH }, checked)).toEqual({
      ...chosen,
      summary: ALL_HIDDEN,
    });
    expect(await answer([BOTH], checked)).toEqual([ALL_HIDDEN]);
    expect(await answer(BOTH, checked)).toBe(ALL_HIDDEN);
    expect(asked[0]).toEqual({ workspaceId: WORKSPACE });
  });

  test("is no answer while the rules cannot check it, or cannot be read", async () => {
    expect(await answer("글", unchecked)).toBe("malformed");
    expect(
      await answer("글", () => Promise.reject(new Error("the store is down"))),
    ).toBe("malformed");
  });
});

describe("[보안] what an agent writes another", () => {
  const RECEIVER = "33333333-3333-4333-8333-333333333333";
  const turn = {
    workspaceId: WORKSPACE,
    agentId: "agent-1",
    sessionId: SESSION,
    sequence: 1,
    giver: { at: "session", sessionId: SESSION, turnSequence: 1 },
    facts: {
      handed: false,
      begunByPerson: true,
      personLinked: true,
      wokenBy: "person",
      place: "other",
      readers: "company",
      readsOpen: true,
    },
    asker: { userId: "user-1", auth: { workspace_id: WORKSPACE } },
    personWroteAt: new Date(),
    toldChannels: null,
  };

  test("is kept with what a rule that blocks a push finds hidden, and what the other works with as it is", async () => {
    const kept: { title?: string; text: string }[] = [];
    const { asked, checked } = by();
    const { answer } = givingTools(
      {
        store: {
          hand: async () => {
            throw new Error("nothing is handed on");
          },
          answer: async (_id, { writing }) => {
            kept.push({ text: writing.text });
            return { outcome: "written" } as never;
          },
        },
        agents: {
          listUsableAgents: async () => {
            throw new Error("no agent is looked for");
          },
        },
        checked,
      },
      {
        turnOf: async () => turn as never,
        givenBy: async () => null,
        requestIdOf: () => "req-1",
      },
    );
    await answer.call({ handoff_id: RECEIVER, answer: BOTH }, null);
    const { tools } = handoffPart({
      store: {
        callingTurn: async () => turn,
        ask: async (_session: string, writing: { text: string }) => {
          kept.push({ text: writing.text });
          return { outcome: "written", state: "asking" };
        },
      } as never,
      agents: {} as never,
      place: {} as never,
      checked,
      updateNotSaved: async () => false,
    });
    const ask = tools?.find(({ name }) => name === ASK_GIVER_TOOL);
    await ask?.call({ question: BOTH }, CALL);
    const text = BOTH.replace(KEY, MASKED);
    expect(kept).toEqual([{ text }, { text }]);
    expect(asked).toEqual([
      { workspaceId: WORKSPACE },
      { workspaceId: WORKSPACE },
    ]);
  });

  test("is asked of nobody with a part that its card would hide", async () => {
    const judged = async (request: string) =>
      JSON.stringify(
        await handoffConfirmation(
          { awaiting: async () => ["user-1"] } as never,
          by().checked,
        ).unasked(CALL, {
          does: "handOff",
          to: { agentId: RECEIVER },
          turn,
          written: { request },
        } as never),
      );
    expect(await judged(KEY)).toContain("text_hidden");
    expect(await judged(PERSONAL)).toContain("handoff_asks_first");
  });

  test("is read by people with what any rule finds hidden, and not at all while they cannot check it", async () => {
    const one = {
      id: RECEIVER,
      title: BOTH,
      giver: { turn_id: "1700000000" },
      messages: [
        { id: "m-1", text: BOTH },
        { id: "m-2", text: null },
      ],
    };
    const read = (rules: CompanyRules | null) =>
      createSessionHandoffService({
        authorization: {
          authorize: async () => ({ outcome: "allow" }),
        } as unknown as AuthorizationPolicy,
        handoffs: {
          ofSession: async () => ({ received: null, given: [one] }) as never,
        },
        company: { rulesOf: async () => rules },
      }).listHandoffs(
        { ownerId: WORKSPACE, actor: null } as never,
        SESSION as never,
      );
    const shown = (text: string) => ({
      given: [
        {
          ...one,
          title: text,
          messages: [
            { id: "m-1", text },
            { id: "m-2", text: null },
          ],
        },
      ],
    });
    expect(await read(null)).toMatchObject(shown(BOTH));
    expect(await read(RULES)).toMatchObject(shown(ALL_HIDDEN));
    expect(JSON.stringify(await read(BROKEN))).not.toContain(KEY);
  });
});

test("[보안] a call runs on the card that hid what a rule that blocks a push finds", async () => {
  const shown: (string | null)[] = [];
  const run = (args: Record<string, unknown>, checked: CheckedForWorkspace) =>
    callApproved(
      {
        store: {
          spendApproval: async ({ shownHash }) => {
            shown.push(shownHash);
            return { kind: "not_needed" };
          },
        },
        authorization: {} as AuthorizationPolicy,
        checked,
      },
      { grant: CALL, tool: "submit_review", args, requestId: "req-1" },
    );
  const args = { number: 7, event: "COMMENT", body: BOTH };
  await run(args, by().checked);
  expect(shown).toEqual([
    approvalInputHash("mcp__github__submit_review", {
      ...args,
      body: KEY_HIDDEN,
    }),
  ]);
  await expect(run(args, unchecked)).rejects.toThrow(SecretFilterError);
  expect(shown).toHaveLength(1);
});
