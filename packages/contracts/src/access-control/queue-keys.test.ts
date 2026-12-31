import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  queueKeysOf,
  queueOwnerKeySchema,
  queueSourceKeySchema,
} from "./queue-keys.ts";

const SESSION = randomUUID();
const AGENT = randomUUID();
const USER = randomUUID();
const KEY = randomUUID();
const KEY_AGENT = randomUUID();
const INSTALLATION = randomUUID();
const ROUTINE = randomUUID();

type Case = {
  kind: string | null;
  id: string | null;
  auth: unknown;
  agent?: string | null;
};

const keys = ({
  kind,
  id,
  auth,
  agent = AGENT,
}: Case): { owner: string; source: string } =>
  queueKeysOf({
    requesterKind: kind,
    requesterId: id,
    requesterAuth: auth,
    sessionId: SESSION,
    sessionAgentId: agent,
  });

const web = { method: "web_session", web_session_id: randomUUID() };
const slackLink = {
  method: "slack_link",
  installation_id: INSTALLATION,
  linked_account_id: randomUUID(),
  linked_account_revision: 1,
};
const personalKey = { method: "personal_key", api_key_id: KEY };
const pushDecision = (root?: unknown) => ({
  method: "push_decision",
  push_request_id: randomUUID(),
  decision: "approve",
  ...(root === undefined ? {} : { root }),
});
const webRoot = {
  requester_kind: "user",
  requester_id: USER,
  requester_auth: web,
  via: [],
};
const waitWoke = (root: unknown) => ({
  method: "wait",
  wait_id: randomUUID(),
  root,
});

describe("queue keys", () => {
  test("queueKeysOf, every case", () => {
    const table: [string, Case, string, string][] = [
      ["web", { kind: "user", id: USER, auth: web }, `user:${USER}`, "chat"],
      [
        "Slack",
        { kind: "user", id: USER, auth: slackLink },
        `user:${USER}`,
        "chat",
      ],
      [
        "no login",
        { kind: "user", id: USER, auth: null },
        `user:${USER}`,
        "chat",
      ],
      [
        "a task a proposal's [Start] opened: the presser's, in chat",
        { kind: "user", id: USER, auth: slackLink },
        `user:${USER}`,
        "chat",
      ],
      [
        "personal key",
        { kind: "user", id: USER, auth: personalKey },
        `user:${USER}`,
        `key:${KEY}`,
      ],
      [
        "a continuing turn, carrying the parked turn's requester",
        {
          kind: "user",
          id: USER,
          auth: {
            ...slackLink,
            carried_from: { turn: "1", reason: "continuation" },
          },
        },
        `user:${USER}`,
        "chat",
      ],
      [
        "a start_fresh rerun, carrying the first run's requester as it was",
        { kind: "user", id: USER, auth: personalKey },
        `user:${USER}`,
        `key:${KEY}`,
      ],
      [
        "agent key",
        {
          kind: "api_key",
          id: KEY,
          auth: { method: "agent_key", agent_id: KEY_AGENT },
        },
        `agent:${KEY_AGENT}`,
        `key:${KEY}`,
      ],
      [
        "operator key",
        { kind: "api_key", id: KEY, auth: { method: "service_key" } },
        `agent:${AGENT}`,
        `key:${KEY}`,
      ],
      [
        "operator key, no agent",
        {
          kind: "api_key",
          id: KEY,
          auth: { method: "service_key" },
          agent: null,
        },
        `key:${KEY}`,
        `key:${KEY}`,
      ],
      [
        "Slack bot",
        {
          kind: "slack_bot",
          id: "UBOT",
          auth: {
            method: "slack_bot",
            installation_id: INSTALLATION,
            agent_id: AGENT,
          },
        },
        `agent:${AGENT}`,
        "chat",
      ],
      [
        "Slack bot, no agent",
        { kind: "slack_bot", id: "UBOT", auth: null, agent: null },
        `session:${SESSION}`,
        "chat",
      ],
      [
        "no login at all",
        { kind: null, id: null, auth: { method: "unauthenticated" } },
        `agent:${AGENT}`,
        "chat",
      ],
      [
        "no login at all, no agent",
        {
          kind: null,
          id: null,
          auth: { method: "unauthenticated" },
          agent: null,
        },
        `session:${SESSION}`,
        "chat",
      ],
      [
        "a push follow-up of a web turn: the pushing turn's owner",
        {
          kind: "agent",
          id: AGENT,
          auth: pushDecision({
            requester_kind: "user",
            requester_id: USER,
            requester_auth: web,
            via: [],
          }),
        },
        `user:${USER}`,
        "chat",
      ],
      [
        "push follow-up of a personal key's turn",
        {
          kind: "agent",
          id: AGENT,
          auth: pushDecision({
            requester_kind: "user",
            requester_id: USER,
            requester_auth: personalKey,
            via: [],
          }),
        },
        `user:${USER}`,
        `key:${KEY}`,
      ],
      [
        "push follow-up, asking turn not found",
        { kind: "agent", id: AGENT, auth: pushDecision() },
        `agent:${AGENT}`,
        "chat",
      ],
      [
        "a turn a wait woke, armed by a web turn: the agent's own, not the person's",
        { kind: "agent", id: AGENT, auth: waitWoke(webRoot) },
        `agent:${AGENT}`,
        "chat",
      ],
      [
        "a turn a wait woke, armed by a personal key's turn: still the agent's, in chat",
        {
          kind: "agent",
          id: AGENT,
          auth: waitWoke({ ...webRoot, requester_auth: personalKey }),
        },
        `agent:${AGENT}`,
        "chat",
      ],
      [
        "a routine's run: its agent's, in the routine's line",
        { kind: "routine", id: ROUTINE, auth: null },
        `agent:${AGENT}`,
        `routine:${ROUTINE}`,
      ],
      [
        "a routine's run with a credential this release does not know",
        { kind: "routine", id: ROUTINE, auth: { method: "routine" } },
        `agent:${AGENT}`,
        `routine:${ROUTINE}`,
      ],
      [
        "a push follow-up of a routine's run: the routine's",
        {
          kind: "agent",
          id: AGENT,
          auth: pushDecision({
            requester_kind: "routine",
            requester_id: ROUTINE,
            requester_auth: null,
            via: [],
          }),
        },
        `agent:${AGENT}`,
        `routine:${ROUTINE}`,
      ],
      [
        "a run of a person's own routine: the agent's, in the routine's line",
        {
          kind: "agent",
          id: AGENT,
          auth: {
            method: "person_routine",
            routine_id: ROUTINE,
            root: webRoot,
          },
        },
        `agent:${AGENT}`,
        `routine:${ROUTINE}`,
      ],
      [
        "a routine's run, no agent",
        { kind: "routine", id: ROUTINE, auth: null, agent: null },
        `session:${SESSION}`,
        "chat",
      ],
      [
        "a routine's run with no id",
        { kind: "routine", id: null, auth: null },
        `session:${SESSION}`,
        "chat",
      ],
      [
        "nothing recorded",
        { kind: null, id: null, auth: null },
        `session:${SESSION}`,
        "chat",
      ],
      [
        "a person with no id",
        { kind: "user", id: null, auth: web },
        `session:${SESSION}`,
        "chat",
      ],
      [
        "a key with no credential",
        { kind: "api_key", id: KEY, auth: null },
        `session:${SESSION}`,
        "chat",
      ],
      [
        "a key named by a person's credential",
        { kind: "api_key", id: KEY, auth: personalKey },
        `session:${SESSION}`,
        "chat",
      ],
      [
        "a key that is no key id",
        {
          kind: "api_key",
          id: "legacy owner",
          auth: { method: "service_key" },
        },
        `session:${SESSION}`,
        "chat",
      ],
    ];
    expect(table.map(([name, row]) => [name, keys(row)])).toEqual(
      table.map(([name, , owner, source]) => [name, { owner, source }]),
    );
  });

  test("an owner or source of another shape does not parse", () => {
    for (const owner of [
      `user:${USER}`,
      `agent:${AGENT}`,
      `key:${KEY}`,
      `session:${SESSION}`,
    ]) {
      expect(queueOwnerKeySchema.safeParse(owner).success).toBe(true);
    }
    for (const owner of [
      "",
      "user:",
      "owner:x",
      `user:${USER} `,
      "user:a b",
      `user:${"a".repeat(65)}`,
      USER,
    ]) {
      expect(queueOwnerKeySchema.safeParse(owner).success).toBe(false);
    }
    for (const source of ["chat", `key:${KEY}`, "routine:r-1"]) {
      expect(queueSourceKeySchema.safeParse(source).success).toBe(true);
    }
    for (const source of [
      "",
      "chats",
      "key:abc",
      `key:${KEY.toUpperCase()}`,
      `user:${USER}`,
      "routine:",
    ]) {
      expect(queueSourceKeySchema.safeParse(source).success).toBe(false);
    }
  });

  test("a requester it cannot read is its session's own owner, and the input is still taken", () => {
    const own = { owner: `session:${SESSION}`, source: "chat" };
    for (const row of [
      // A kind a later release writes.
      { kind: "watch", id: "w-1", auth: { method: "watch", run_id: "x" } },
      { kind: "watch", id: "w-1", auth: null },
      // A credential of a shape this release does not know.
      { kind: "user", id: USER, auth: { method: "passkey" } },
      { kind: "user", id: USER, auth: "web_session" },
      { kind: "api_key", id: KEY, auth: { method: "agent_key" } },
    ]) {
      expect(() => keys(row)).not.toThrow();
      expect(keys(row)).toEqual(own as ReturnType<typeof keys>);
    }
  });

  test("a wait credential this release cannot read leaves the woken turn its session's own, as a release before it reads every wait", () => {
    const own = { owner: `session:${SESSION}`, source: "chat" };
    for (const auth of [
      { method: "wait", root: webRoot },
      { method: "wait", wait_id: "not-a-guid", root: webRoot },
      { method: "wait", wait_id: randomUUID() },
    ]) {
      expect(keys({ kind: "agent", id: AGENT, auth })).toEqual(
        own as ReturnType<typeof keys>,
      );
    }
  });
});
