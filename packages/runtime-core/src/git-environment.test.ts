import { expect, test } from "bun:test";
import { assertGitEnvironment } from "./git-environment.ts";

test.each([
  "http.ftp://relay.example/repository/.extraHeader",
  "http.https://wrong.example/unrelated/.extraHeader",
  "http.https://first.example@wrong.example/repository/.extraHeader",
  "http.http://127.0.0.1:9000/repository/.extraHeader",
])(
  "the engine Git environment refuses an authorization header key: %s",
  (key) => {
    expect(() =>
      assertGitEnvironment({
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: key,
        GIT_CONFIG_VALUE_0: "Authorization: Bearer fixture",
      }),
    ).toThrow("not a git setting it may set");
  },
);
