import { describe, expect, test } from "bun:test";
import {
  missingSlackFeatures,
  type SlackFeatureCatalog,
  slackAppCan,
  slackAppPermissions,
} from "./slack-features.ts";

// One feature of each kind the catalog can hold, so each rule shows alone.
const CATALOG = {
  base: { scopes: ["chat:write"], events: ["app_mention"], required: true },
  always: { scopes: ["im:write", "chat:write"], events: ["message.im"] },
  switched: {
    scopes: ["search:read"],
    events: ["search_done"],
    setting: "search",
  },
  held: { scopes: ["files:read"], events: ["file_shared"], held: true },
} as const satisfies SlackFeatureCatalog;

const missing = (app: Parameters<typeof missingSlackFeatures>[0]) =>
  missingSlackFeatures(app, CATALOG).map(({ feature, scopes }) => [
    feature as string,
    scopes,
  ]);

describe("what an app is asked to hold", () => {
  test("a new app: every feature but a switched-off one and a held one", () => {
    expect(slackAppPermissions({}, CATALOG)).toEqual({
      botScopes: ["chat:write", "im:write"],
      botEvents: ["app_mention", "message.im"],
    });
  });

  test("a setting turned on asks for its feature", () => {
    expect(
      slackAppPermissions({ featureSettings: ["search"] }, CATALOG).botScopes,
    ).toEqual(["chat:write", "im:write", "search:read"]);
  });

  test("a feature turned off keeps what it was granted; a held one is not asked for even then", () => {
    const granted = ["chat:write", "im:write", "search:read", "files:read"];
    expect(slackAppPermissions({ botScopes: granted }, CATALOG)).toEqual({
      botScopes: ["chat:write", "im:write", "search:read"],
      botEvents: ["app_mention", "message.im", "search_done"],
    });
  });
});

describe("what an app lacks", () => {
  test("each feature it needs, with only the scopes not granted", () => {
    expect(missing({ botScopes: ["chat:write"] })).toEqual([
      ["always", ["im:write"]],
    ]);
    expect(missing({ botScopes: [], featureSettings: ["search"] })).toEqual([
      ["base", ["chat:write"]],
      ["always", ["im:write", "chat:write"]],
      ["switched", ["search:read"]],
    ]);
  });

  test("nothing while the grant is not known", () => {
    expect(missing({})).toEqual([]);
    expect(missing({ botScopes: null })).toEqual([]);
  });
});

describe("whether an app can use a feature", () => {
  test("only with every scope granted", () => {
    expect(slackAppCan({ botScopes: ["chat:write"] }, CATALOG.always)).toBe(
      false,
    );
    expect(
      slackAppCan({ botScopes: ["im:write", "chat:write"] }, CATALOG.always),
    ).toBe(true);
    expect(slackAppCan({ botScopes: null }, CATALOG.always)).toBe(false);
  });

  test("never while the feature is held, whatever was granted", () => {
    expect(slackAppCan({ botScopes: ["files:read"] }, CATALOG.held)).toBe(
      false,
    );
  });
});
