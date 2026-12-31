import { expect, test } from "bun:test";
import { agentError } from "@werft-ai/contracts/agent-error";
import type { StatusStopped } from "../ports/status-store.ts";
import { asTold, namedAddressOf } from "./named-address.ts";

const refused = (host: string) =>
  agentError("ADDRESS_NOT_ALLOWED", { fill: { host } });

test("the address an error names, with its port or each it leaves out, as the message has it", () => {
  for (const [host, inMessage, addresses, text] of [
    ["a.example", "a.example", ["a.example:443", "a.example:80"], "a.example"],
    ["a.example", "a.example:8443", ["a.example:8443"], "a.example:8443"],
    ["a.example", "A.Example", ["a.example:443", "a.example:80"], "A.Example"],
    ["fd00::1", "[fd00::1]:8443", ["fd00::1:8443"], "[fd00::1]:8443"],
  ] as const) {
    expect(namedAddressOf(refused(inMessage), [host])).toEqual({
      addresses: [...addresses],
      text,
    });
  }
  expect(namedAddressOf(refused("this address"), ["a.example"])).toBe(
    undefined,
  );
  expect(namedAddressOf(refused("a.example"), [])).toBeUndefined();
  // What another error is about is no address, though it looks like one.
  const release = agentError("RELEASE_TOO_NEW", {
    fill: {
      package: "socket.io",
      version: "9.9.9",
      date: "today",
      days: 7,
      from: "later",
      note: "",
    },
  });
  expect(namedAddressOf(release, ["socket.io"])).toBeUndefined();
  const direct = agentError("PACKAGE_HOST_DIRECT", {
    fill: { host: "registry.example", uv: "" },
  });
  expect(namedAddressOf(direct, ["registry.example"])?.text).toBe(
    "registry.example",
  );
});

test("an address not told is in no field of what was stopped, and an error that names none is left as it is", () => {
  const host = "a.example";
  const stopped = (over: Partial<StatusStopped> = {}): StatusStopped => ({
    error: { ...refused(host), outside_text: `GET https://${host}/path?q=1` },
    at: new Date(0),
    still: true,
    names: { addresses: [`${host}:443`], text: host },
    request: { address: `${host}:443`, state: "waiting", decidedAt: null },
    ...over,
  });
  const none = asTold(stopped(), new Map([["b.example:443", "b"]]));
  expect(none.stopped.request).toEqual({
    address: null,
    state: "waiting",
    decidedAt: null,
  });
  const { names: _, ...shown } = none.stopped;
  expect(JSON.stringify(shown)).not.toContain(host);
  expect(none.sources).toEqual([]);

  const told = asTold(stopped(), new Map([[`${host}:443`, "a"]]));
  expect(told).toEqual({ stopped: stopped(), sources: ["a"] });

  const { names: _n, request: _r, ...plain } = stopped();
  expect(asTold(plain, new Map())).toEqual({ stopped: plain, sources: [] });
});
