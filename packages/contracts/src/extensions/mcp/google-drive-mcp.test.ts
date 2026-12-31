import { describe, expect, test } from "bun:test";
import {
  GOOGLE_DRIVE_MCP,
  isGoogleMcp,
  mcpPartsOf,
  mcpPartUrl,
} from "./google-drive-mcp.ts";

describe("the servers a registered address stands for", () => {
  test("Drive's address stands for Docs, Sheets and Slides too, and for no other", () => {
    expect(mcpPartsOf(GOOGLE_DRIVE_MCP.url)).toEqual({
      docs: "https://docsmcp.googleapis.com/mcp/v1",
      sheets: "https://sheetsmcp.googleapis.com/mcp/v1",
      slides: "https://slidesmcp.googleapis.com/mcp/v1",
    });
    expect(mcpPartUrl(GOOGLE_DRIVE_MCP.url, "docs")).toBe(
      GOOGLE_DRIVE_MCP.parts.docs,
    );
    expect(mcpPartUrl(GOOGLE_DRIVE_MCP.url, undefined)).toBe(
      GOOGLE_DRIVE_MCP.url,
    );
    expect(mcpPartUrl(GOOGLE_DRIVE_MCP.url, "calendar")).toBeNull();
    expect(mcpPartUrl(GOOGLE_DRIVE_MCP.url, "constructor")).toBeNull();
  });

  test("each of the four is Google's", () => {
    const { url, parts } = GOOGLE_DRIVE_MCP;
    expect([url, ...Object.values(parts)].map(isGoogleMcp)).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });

  test.each([
    "https://drivemcp.googleapis.com.example.test/mcp/v1",
    "https://drivemcp.googleapis.com/mcp/v2",
    "https://drivemcp.googleapis.com/mcp/v1?to=other",
    "http://drivemcp.googleapis.com/mcp/v1",
    "https://drivemcp.googleapis.com:8443/mcp/v1",
    "https://mcp.example.test/mcp/v1",
    "not a url",
  ])("%s stands for itself alone", (url) => {
    expect(isGoogleMcp(url)).toBe(false);
    expect(mcpPartsOf(url)).toEqual({});
    expect(mcpPartUrl(url, "docs")).toBeNull();
    expect(mcpPartUrl(url, undefined)).toBe(url);
  });
});
