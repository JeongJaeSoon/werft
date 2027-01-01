import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { SENT_TEXT_FIELDS, sentError, sentFields } from "./sent-fields.ts";

const SAID = "what the user wrote";

describe("[보안] a line's fields on their way out", () => {
  test("a field nobody named stays on stdout, whatever it holds", () => {
    expect(
      sentFields({
        log_tail: SAID,
        reason: "one-word",
        channel_name: "a-channel",
        display_name: "Someone",
        email: "someone@example.invalid",
        path: "/v1/users/someone",
        url: "https://example.invalid/a?b=c",
        nested: { kind: "word", count: 1 },
        list: ["one"],
        error: { kind: "Error", message: SAID },
        [SAID]: 1,
      }),
    ).toEqual({});
  });

  test("a named field, an id or a time goes only with a value of its own shape", () => {
    const names = [
      ...Object.values(SENT_TEXT_FIELDS).flat(),
      "user_id",
      "session_ids",
      "expires_at",
    ];
    for (const value of [
      SAID,
      [SAID],
      "someone@example.invalid",
      "/repos/a/b/c?token=d",
      "https://example.invalid/a?b=c",
    ])
      for (const name of names)
        expect([name, sentFields({ [name]: value })]).toEqual([name, {}]);
    expect(sentFields({ user_id: "someone", host: "a.example/b" })).toEqual({});
  });

  test("an error's names go only while they are names", () => {
    const names = {
      kind: SAID,
      code: SAID,
      type: SAID,
      category: SAID,
      source: SAID,
      source_code: SAID,
    };
    expect(
      sentError({ ...names, message: SAID, causes: [names], stack: SAID }),
    ).toEqual({ "error.type": "Error", "exception.type": "Error" });
  });

  test("a repository's name, a host and another service's ids go", () => {
    const user = randomUUID();
    const fields = {
      repository_id: "acme/billing",
      host: "api.example.invalid:443",
      to_host: "[2001:db8::1]",
      channel_id: "C0ABC1234",
      slack_user_id: "U0ABC1234",
      user_id: user,
      session_ids: [user],
      ended_turn_ids: [1, 2],
      route_template: "/v1/sessions/:id/turns",
      status: 401,
      dry_run: true,
    };
    expect(sentFields(fields)).toEqual(
      Object.fromEntries(
        Object.entries(fields).map(([name, value]) => [`werft.${name}`, value]),
      ),
    );
  });
});
