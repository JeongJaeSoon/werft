import { expect, test } from "bun:test";
import type {
  AuthorizationRequest,
  AuthorizationSubject,
} from "@werft-ai/contracts";
import type { AuthorizationPolicy } from "../access-control/index.ts";
import { callApproved } from "../action/tools/approval.ts";
import type { GitHubMcpStore } from "../github/ports/github-mcp.ts";
import type { DeliveredAnswer } from "../sessions/ports/pending-requests.ts";
import { standingAnswers } from "./answer-recheck.ts";

// An allow is judged again as what was given: one call, or every later one.

const SESSION = "11111111-1111-4111-8111-111111111111";
const SUBJECT = {
  principal: {
    kind: "user",
    id: "22222222-2222-4222-8222-222222222222",
    workspace_id: "33333333-3333-4333-8333-333333333333",
    role: "member",
    scopes: ["sessions:approve"],
  },
  surface: { kind: "web" },
} satisfies AuthorizationSubject;

/** A policy that lets a giver allow the one call alone. */
function onceOnly() {
  const asked: AuthorizationRequest["resource"][] = [];
  const policy: AuthorizationPolicy = {
    authorize: async ({ resource }) => {
      asked.push(resource);
      const lasting = "lasting" in resource && resource.lasting === true;
      return {
        outcome: lasting ? "deny" : "allow",
        reason_code: lasting ? "member_approval_only" : "ok",
        effective_scopes: [],
        policy_version: "test",
        decision_id: crypto.randomUUID(),
      };
    },
  };
  return { policy, asked };
}

test("an allow handed to the worker is judged again as lasting only when it was given so", async () => {
  const { policy, asked } = onceOnly();
  const answer = (
    request_id: string,
    set: { remember?: "session" } = {},
  ): DeliveredAnswer => ({
    sequence: 1,
    answer: { kind: "permission", request_id, decision: "allow", ...set },
    inputHash: "a".repeat(64),
    allow: { ownerScope: "owner-a", subject: SUBJECT },
  });
  const handed = await standingAnswers(
    policy,
    SESSION,
    [answer("req_once"), answer("req_kept", { remember: "session" })],
    async () => {
      throw new Error("neither is of a call auto mode refused");
    },
  );
  expect(asked).toHaveLength(2);
  expect(handed.map(({ answer }) => answer)).toMatchObject([
    { request_id: "req_once", decision: "allow" },
    { request_id: "req_kept", decision: "deny" },
  ]);
});

test("a choice an MCP server keeps is judged again with the account it is kept on", async () => {
  const { policy, asked } = onceOnly();
  const options = [
    { value: "ALLOW_ONCE", label: "Allow once" },
    { value: "ALLOW_TOOL_ALWAYS", label: "Always allow" },
  ];
  const handed = await standingAnswers(
    policy,
    SESSION,
    options.map(({ value }) => ({
      sequence: 1,
      answer: {
        kind: "permission",
        request_id: value,
        decision: "allow",
        choice: value,
      },
      inputHash: "a".repeat(64),
      allow: {
        ownerScope: "owner-a",
        subject: SUBJECT,
        confirm: {
          server: "google-drive",
          message: "Edit the file?",
          options,
          key: "confirm",
          field: "approval_choice",
          state_sha256: null,
          contents: [],
          account: { owner: "agent" },
          mark: "mark",
          google: true,
          call_sha256: "a".repeat(64),
        },
      },
    })),
    async () => {
      throw new Error("neither is of a call auto mode refused");
    },
  );
  expect(asked[0]).not.toHaveProperty("lasting_account");
  expect(asked[1]).toMatchObject({
    lasting: true,
    lasting_account: { owner: "agent" },
  });
  expect(handed.map(({ answer }) => answer)).toMatchObject([
    { decision: "allow" },
    { decision: "deny" },
  ]);
});

test("a call that runs on an allow is judged as lasting only when the allow was kept", async () => {
  const { policy, asked } = onceOnly();
  const allow = { requestId: "req_1", subject: SUBJECT };
  const run = (
    approval: Awaited<ReturnType<GitHubMcpStore["spendApproval"]>>,
  ) =>
    callApproved(
      { store: { spendApproval: async () => approval }, authorization: policy },
      {
        grant: { sessionId: SESSION, attemptId: SESSION },
        tool: "merge_pull_request",
        args: {},
        requestId: "toolu_1",
      },
    );
  expect(await run({ kind: "spent", ownerScope: "owner-a", allow })).toBeNull();
  expect(
    await run({ kind: "kept", ownerScope: "owner-a", allows: [allow] }),
  ).toEqual({ reason_code: "approval_missing" });
  expect(asked).toHaveLength(2);
});
