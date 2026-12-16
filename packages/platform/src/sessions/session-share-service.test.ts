import { describe, expect, test } from "bun:test";
import { startShareOf } from "./session-share-service.ts";

describe("startShareOf: how a new session starts shared", () => {
  test("a person signed in to the console has the choice sent remembered, private or workspace", () => {
    expect(startShareOf({ body: { share_scope: "private" } }, true)).toEqual({
      shareScope: "private",
      rememberShareScope: "private",
    });
    expect(startShareOf({ body: { share_scope: "workspace" } }, true)).toEqual({
      rememberShareScope: "workspace",
    });
  });

  test("an API key's choice opens the session so and is not remembered", () => {
    expect(startShareOf({ body: { share_scope: "private" } }, false)).toEqual({
      shareScope: "private",
    });
    expect(startShareOf({ body: { share_scope: "workspace" } }, false)).toEqual(
      {},
    );
  });

  test("nothing sent opens it workspace-wide and remembers nothing, whoever sends it", () => {
    expect(startShareOf({ body: {} }, true)).toEqual({});
    expect(startShareOf({ body: {} }, false)).toEqual({});
  });

  test("the place's own scope comes before the body's", () => {
    expect(
      startShareOf({ shareScope: "private_channel", body: {} }, false),
    ).toEqual({ shareScope: "private_channel" });
    expect(startShareOf({ shareScope: "private", body: {} }, false)).toEqual({
      shareScope: "private",
    });
  });

  test("a body's workspace or private never wins over the place's scope, for a key or a person", () => {
    for (const place of ["private", "private_channel"] as const) {
      for (const sent of ["workspace", "private"] as const) {
        for (const signedIn of [false, true]) {
          expect({
            place,
            sent,
            signedIn,
            scope: startShareOf(
              { shareScope: place, body: { share_scope: sent } },
              signedIn,
            ).shareScope,
          }).toEqual({ place, sent, signedIn, scope: place });
        }
      }
    }
  });
});
