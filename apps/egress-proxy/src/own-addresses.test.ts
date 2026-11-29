import { describe, expect, test } from "bun:test";
import {
  createOwnAddressesHandler,
  OWN_ADDRESSES_PATH,
} from "./own-addresses.ts";

const WORD = "w".repeat(40);

function asking(addresses: () => readonly string[]) {
  const handler = createOwnAddressesHandler({ token: WORD, addresses });
  return (init: { method?: string; authorization?: string | null } = {}) =>
    handler(
      new Request(`http://egress-proxy:3129${OWN_ADDRESSES_PATH}`, {
        method: init.method ?? "GET",
        headers:
          init.authorization === null
            ? {}
            : { authorization: init.authorization ?? `Bearer ${WORD}` },
      }),
    );
}

describe("the proxy's own addresses, as the API asks for them", () => {
  test("under the authorizer's bearer every address is said, each once, as read at that request", async () => {
    const held = ["172.30.0.6", "127.0.0.1", "172.30.0.6"];
    const ask = asking(() => held);
    const first = ask();
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect(await first.json()).toEqual({
      addresses: ["127.0.0.1", "172.30.0.6"],
    });
    // A network joined since: no watch has to have seen it.
    held.push("10.244.46.3", "fd24:2469::3");
    expect(await ask().json()).toEqual({
      addresses: ["10.244.46.3", "127.0.0.1", "172.30.0.6", "fd24:2469::3"],
    });
  });

  test("without that bearer nothing is said, whatever the method", async () => {
    let read = 0;
    const ask = asking(() => {
      read += 1;
      return ["172.30.0.6"];
    });
    for (const authorization of [
      null,
      "",
      WORD,
      `Bearer ${WORD}x`,
      `bearer ${WORD}`,
      `Bearer ${"e".repeat(40)}`,
    ]) {
      for (const method of ["GET", "POST"]) {
        const response = ask({ authorization, method });
        expect([authorization, method, response.status]).toEqual([
          authorization,
          method,
          401,
        ]);
        expect(await response.text()).not.toContain("172.30.0.6");
      }
    }
    expect(read).toBe(0);
  });

  test("it is read, not written: another method is a 405", () => {
    const ask = asking(() => ["172.30.0.6"]);
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect(ask({ method }).status).toBe(405);
    }
  });

  test("addresses that cannot be read are a 503, never an empty list", async () => {
    const response = asking(() => {
      throw new Error("uv_interface_addresses");
    })();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('addresses":');
  });
});
