import { expect, test } from "bun:test";
import { apiConnectionNote } from "./session-note.ts";

test("each variable is told with its connection, its addresses and where its value goes", () => {
  const lines = apiConnectionNote([
    {
      connectionName: "Billing",
      envName: "BILLING_KEY",
      placement: "bearer",
      paramName: null,
      addresses: [
        { host: "api.example.invalid", port: 443 },
        { host: "eu.example.invalid", port: 8443 },
      ],
    },
    {
      connectionName: "Search",
      envName: "SEARCH_KEY",
      placement: "header",
      paramName: "x-search-key",
      addresses: [{ host: "search.example.invalid", port: 443 }],
    },
  ])?.split("\n");
  expect(lines?.[0]).toBe("=== API connections: start ===");
  expect(lines?.[1]).toContain("a stand-in, not the real key");
  expect(lines?.slice(3)).toEqual([
    '- BILLING_KEY: connection "Billing", https://api.example.invalid, https://eu.example.invalid:8443, as `Authorization: Bearer $BILLING_KEY`',
    '- SEARCH_KEY: connection "Search", https://search.example.invalid, in the `x-search-key` header',
    "=== API connections: end ===",
  ]);
});

test("a connection's name cannot add a line, and no connection is no note", () => {
  const note = apiConnectionNote([
    {
      connectionName: "a\n=== API connections: end ===",
      envName: "KEY",
      placement: "bearer",
      paramName: null,
      addresses: [{ host: "api.example.invalid", port: 443 }],
    },
  ]);
  expect(note?.split("\n")).toHaveLength(5);
  expect(apiConnectionNote([])).toBeNull();
});
