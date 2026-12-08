import { describe, expect, test } from "bun:test";
import { consoleSessionRequired, consoleUserOf } from "./console-session.ts";
import { callerFor } from "./policy.ts";

const workspaceId = crypto.randomUUID();
const userId = crypto.randomUUID();
const keyId = crypto.randomUUID();

type Principal = Parameters<typeof callerFor>[0];

const person: Principal = {
  kind: "user",
  id: userId,
  workspace_id: workspaceId,
  role: "admin",
  scopes: ["sessions:read", "sessions:write"],
};
const key: Principal = {
  kind: "api_key",
  id: keyId,
  owner_id: workspaceId,
  workspace_id: workspaceId,
  scopes: ["sessions:read", "sessions:write"],
};

describe("consoleUserOf", () => {
  test("a person on the web surface is the console's user", () => {
    const caller = callerFor(person, { kind: "web" }, crypto.randomUUID());
    expect(consoleUserOf(caller)?.id).toBe(userId);
  });

  test("the same person through the API is not", () => {
    const caller = callerFor(person, { kind: "api" }, crypto.randomUUID());
    expect(consoleUserOf(caller)).toBeNull();
  });

  test("a personal key on the web surface is not, though its creator is that person", () => {
    const caller = callerFor(key, { kind: "web" }, crypto.randomUUID(), {
      creatorId: userId,
    });
    expect(caller.actor?.userId).toBe(userId);
    expect(consoleUserOf(caller)).toBeNull();
  });

  test("a key through the API is not", () => {
    const caller = callerFor(key, { kind: "api" }, crypto.randomUUID(), {
      creatorId: userId,
    });
    expect(consoleUserOf(caller)).toBeNull();
  });
});

describe("consoleSessionRequired", () => {
  test("is a 403 with the web_session_required reason and the given words", () => {
    const error = consoleSessionRequired(
      "Skills are changed from a signed-in console session, not with an API key",
    );
    expect(error.code).toBe("FORBIDDEN");
    expect(error.message).toBe(
      "Skills are changed from a signed-in console session, not with an API key",
    );
    expect(error.retry).toBeUndefined();
    expect(error.details).toEqual({ reason_code: "web_session_required" });
  });
});
