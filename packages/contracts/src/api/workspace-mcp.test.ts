import { describe, expect, test } from "bun:test";
import {
  createWorkspaceMcpServerRequestSchema,
  discoverWorkspaceMcpServerRequestSchema,
  isStorableIdentifier,
} from "./workspace-mcp.ts";

const NUL = String.fromCharCode(0);
const LONE_HIGH = "😀".charAt(0);
const LONE_LOW = "😀".charAt(1);
const BASE = "https://mcp.example.com/v1/mcp";

describe("isStorableIdentifier", () => {
  test("text PostgreSQL keeps whole passes, an emoji pair included", () => {
    expect(isStorableIdentifier("")).toBe(true);
    expect(isStorableIdentifier("read:issues")).toBe(true);
    expect(isStorableIdentifier("https://a.example/😀?x=é")).toBe(true);
  });

  test("a control character, NUL first, and a surrogate standing alone are refused", () => {
    expect(isStorableIdentifier(`a${NUL}b`)).toBe(false);
    expect(isStorableIdentifier("a\nb")).toBe(false);
    expect(isStorableIdentifier(`a${LONE_HIGH}b`)).toBe(false);
    expect(isStorableIdentifier(`a${LONE_LOW}b`)).toBe(false);
    expect(isStorableIdentifier(`${LONE_LOW}${LONE_HIGH}`)).toBe(false);
  });
});

describe("a workspace MCP server's url", () => {
  const registrations = (url: string) => [
    { name: "tracker", url, auth_kind: "none" },
    { name: "tracker", url, auth_kind: "oauth" },
    { name: "tracker", url, auth_kind: "bearer", token: "example-token-1" },
  ];

  test("an ordinary url registers and is discovered", () => {
    for (const body of registrations(BASE)) {
      expect(
        createWorkspaceMcpServerRequestSchema.safeParse(body).success,
      ).toBe(true);
    }
    expect(
      discoverWorkspaceMcpServerRequestSchema.safeParse({ url: BASE }).success,
    ).toBe(true);
  });

  test("a NUL or a lone surrogate in the url is refused by registration and discovery", () => {
    for (const url of [
      `${BASE}?a=${NUL}`,
      `https://mcp.example.com/${NUL}`,
      `${BASE}?a=${LONE_HIGH}`,
      `${BASE}?a=${LONE_LOW}`,
    ]) {
      for (const body of registrations(url)) {
        expect(
          createWorkspaceMcpServerRequestSchema.safeParse(body).success,
        ).toBe(false);
      }
      expect(
        discoverWorkspaceMcpServerRequestSchema.safeParse({ url }).success,
      ).toBe(false);
    }
  });
});
