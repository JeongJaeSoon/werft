import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { SessionPush } from "@werft-ai/contracts";
import { testCaller, userPrincipal } from "@werft-ai/testkit/callers";
import type {
  AuthorizationPolicy,
  Caller,
} from "../../access-control/index.ts";
import { createSessionPushList } from "./session-push-list.ts";

const WORKSPACE = randomUUID();
const SESSION = randomUUID();
const KEY = testCaller(WORKSPACE);
const PERSON: Caller = {
  ...KEY,
  subject: {
    principal: userPrincipal(randomUUID(), WORKSPACE, "member"),
    surface: { kind: "web" },
  },
};
const LOST: SessionPush = {
  id: randomUUID(),
  session_id: SESSION,
  turn_id: "3",
  repository_id: "app",
  ref: "refs/heads/fix/a#b",
  previous_commit: null,
  commit: null,
  state: "sent",
  reason: null,
  sent_at: "2026-12-27T00:00:00.000Z",
  unconfirmed: true,
};

function pushes(allowed: readonly string[], items: SessionPush[] = [LOST]) {
  const ended: unknown[] = [];
  const service = createSessionPushList({
    authorization: {
      authorize: async ({ action }: { action: string }) =>
        allowed.includes(action)
          ? { outcome: "allow", reason_code: "ok" }
          : { outcome: "deny", reason_code: "role", effective_scopes: [] },
    } as unknown as AuthorizationPolicy,
    records: { list: async () => items },
    looks: {
      endByPerson: async (input) => {
        ended.push(input);
        return "ended";
      },
    },
    catalog: {
      repositories: {
        app: { url: "https://github.example/acme/app.git" } as never,
      },
    },
  });
  return { service, ended };
}

const READER = ["session.read", "session.control"];
const WRITER = ["session.read", "session.submit"];
const URL_OF_LOST = "https://github.example/acme/app/tree/fix/a%23b";

test("an unconfirmed push says where it is on GitHub, and whether the caller may end it: a person who may write in the session", async () => {
  for (const [allowed, caller, endable] of [
    [WRITER, PERSON, true],
    [READER, PERSON, false],
    [WRITER, KEY, false],
  ] as const) {
    const { items } = await pushes(allowed).service.list(caller, SESSION);
    expect(items).toEqual([{ ...LOST, endable, url: URL_OF_LOST }]);
  }
  const { unconfirmed: _, ...known } = LOST;
  const { service } = pushes(WRITER, [
    known,
    { ...LOST, repository_id: "gone" },
    { ...LOST, ref: "refs/tags/v1" },
  ]);
  expect((await service.list(PERSON, SESSION)).items).toMatchObject([
    known,
    { url: null },
    { url: "https://github.example/acme/app/tree/v1" },
  ]);
  expect(
    (await pushes(WRITER, [known]).service.list(PERSON, SESSION)).items,
  ).toEqual([known]);
});

test("whoever may not write in the session ends none", async () => {
  const actor = {
    ...PERSON,
    principal: PERSON.subject.principal,
    caller: PERSON,
  } as never;
  const at = { sessionId: SESSION, pushId: LOST.id };
  const reader = pushes(READER);
  await expect(
    reader.service.end(actor, at, { pushed: true }),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(reader.ended).toEqual([]);
  const writer = pushes(WRITER);
  await writer.service.end(actor, at, { pushed: true });
  expect(writer.ended).toMatchObject([{ pushId: LOST.id, pushed: true }]);
});
