import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { keptAddress, readAddress } from "./input-rules.ts";

const word = randomUUID();
const login = ["someone", word].join(":");

test("[보안] of an address given whole only the host and its port are kept", () => {
  for (const [given, kept] of [
    ["api.example.com", "api.example.com"],
    ["  https://API.Example.com/ ", "api.example.com"],
    ["http://api.example.com", "api.example.com"],
    ["https://api.example.com:8443/v1", "api.example.com:8443"],
    [`https://${login}@api.example.com/v1`, "api.example.com"],
    [`${login}@api.example.com`, "api.example.com"],
    [`https://${login}@x@api.example.com`, "api.example.com"],
    [`https://api.example.com?key=${word}`, "api.example.com"],
    [`https://api.example.com#${word}`, "api.example.com"],
    [`https://api.example.com/@${word}.example.org`, "api.example.com"],
    [`https://api.example.com\\@${word}.example.org`, "api.example.com"],
  ] as const)
    expect([given, keptAddress(given)]).toEqual([given, kept]);
});

test("[보안] nothing is kept of an address cut to something that is no host", () => {
  for (const given of [
    "https://",
    `https://${login}/more@api.example.com`,
    `https://${login}#more@api.example.com`,
    `https://localhost/${word}`,
    `ftp://api.example.com/${word}`,
  ])
    expect([given, keptAddress(given)]).toEqual([given, ""]);
});

test("what is typed stays as typed while there is nothing to drop", () => {
  for (const given of ["api", "api.exa", "https:", "api.example.com:"])
    expect(keptAddress(given)).toBe(given);
});

test("an address is a full host name with the port written there", () => {
  expect(readAddress("api.example.com")).toEqual({
    host: "api.example.com",
    port: undefined,
  });
  expect(readAddress("api.example.com:8443")?.port).toBe(8443);
  for (const given of [
    "",
    "api",
    "api.example.com:",
    "api.example.com:0",
    "api.example.com:65536",
    "api.example.com/v1",
    `${"a".repeat(63)}.`.repeat(4) + "com",
  ])
    expect([given, readAddress(given)]).toEqual([given, null]);
});
