import { describe, expect, test } from "bun:test";
import { createKeptAnswers } from "./conditional-reads.ts";

const AT = "https://api.github.com/repos/acme/api/pulls/7";

/** GitHub, which answers 304 to a read that names what it holds now. */
function world(maxChars?: number) {
  const held = new Map([[AT, "one"]]);
  const statuses: number[] = [];
  let refused = false;
  let unchanged = 0;
  const answers = createKeptAnswers(maxChars);
  const send = answers.through(
    async (url, init) => {
      const body = held.get(url) ?? "";
      const etag = `"${body.slice(0, 20)}"`;
      const same = new Headers(init.headers).get("if-none-match") === etag;
      const status = refused ? 404 : same ? 304 : 200;
      statuses.push(status);
      return new Response(status === 200 ? body : null, {
        status,
        headers: { etag, link: "<next>", "x-ratelimit-remaining": "9" },
      });
    },
    () => {
      unchanged += 1;
    },
  );
  const read = async (url = AT) => {
    const response = await send(url, { headers: { accept: "json" } });
    return [response.status, await response.text()];
  };
  return {
    held,
    statuses,
    read,
    send,
    refuse: () => {
      refused = true;
    },
    unchanged: () => unchanged,
  };
}

describe("a read asked again", () => {
  test("is answered as before for nothing until what GitHub holds changes", async () => {
    const { held, statuses, read, unchanged, send } = world();
    expect(await read()).toEqual([200, "one"]);
    expect(await read()).toEqual([200, "one"]);
    expect((await send(AT, {})).headers.get("link")).toBe("<next>");
    expect(statuses).toEqual([200, 304, 304]);
    held.set(AT, "two");
    expect(await read()).toEqual([200, "two"]);
    expect(await read()).toEqual([200, "two"]);
    expect(unchanged()).toBe(3);
  });

  test("gives nothing kept to a token GitHub refuses", async () => {
    const { read, refuse } = world();
    await read();
    refuse();
    expect(await read()).toEqual([404, ""]);
  });

  test("keeps no more than it may, the longest unread gone first", async () => {
    const { held, statuses, read } = world(80);
    const other = (n: number) => `${AT}${n}`;
    for (let n = 0; n < 9; n += 1) held.set(other(n), `${n}`.repeat(10));
    for (let n = 0; n < 9; n += 1) await read(other(n));
    statuses.length = 0;
    await read(other(8));
    await read(other(0));
    expect(statuses).toEqual([304, 200]);
  });
});
