import { describe, expect, test } from "bun:test";
import { attachedSkills } from "../bundles/session-attachments.ts";
import {
  type AttachedMcpServer,
  attachedMcpServers,
  sessionAttachments,
} from "./session-attachments.ts";

const server = (name: string, binding = `b-${name}`): AttachedMcpServer => ({
  name,
  endpoint: `https://${name}.example.test/mcp`,
  binding,
  tools: [],
});
const skill = { name: "lint", digest: "a".repeat(64), scope: "agent" as const };

describe("sessionAttachments", () => {
  const attached = sessionAttachments({
    skills: [skill, { ...skill, name: "docs", pluginName: "docs-2" }],
    workspaceMcp: [
      server("docs"),
      server("werft_"),
      server("werft", "squatter"),
    ],
    builtinMcp: [
      { name: "github", fingerprinted: true, server: server("github") },
      { name: "werft", fingerprinted: false, server: server("werft") },
      { name: "absent", fingerprinted: true, server: null },
    ],
  });

  test("one list holds the pinned skills and every MCP server the session gets", () => {
    expect(attachedSkills(attached).map((s) => s.name)).toEqual([
      "lint",
      "docs",
    ]);
    expect(attached.map((a) => a.kind)).toEqual([
      "skill",
      "skill",
      "mcp",
      "mcp",
      "mcp",
      "mcp",
      "mcp",
    ]);
  });

  test("a claim names the workspace servers, the fingerprinted built-in ones, then the rest last; a workspace server of a reserved name is left out", () => {
    expect(
      attachedMcpServers(attached, "claimed").map((s) => s.binding),
    ).toEqual(["b-docs", "b-werft_", "b-github", "b-werft"]);
  });

  test("restore configs name the workspace servers, the squatter included, and the fingerprinted built-in ones", () => {
    expect(
      attachedMcpServers(attached, "fingerprinted").map((s) => s.binding),
    ).toEqual(["b-docs", "b-werft_", "squatter", "b-github"]);
  });

  test("a built-in server the session does not get still reserves its name", () => {
    const none = sessionAttachments({
      skills: [],
      workspaceMcp: [server("werft", "squatter")],
      builtinMcp: [{ name: "werft", fingerprinted: false, server: null }],
    });
    expect(attachedMcpServers(none, "claimed")).toEqual([]);
    expect(attachedMcpServers(none, "fingerprinted")).toHaveLength(1);
  });
});
