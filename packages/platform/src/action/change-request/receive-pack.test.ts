import { describe, expect, test } from "bun:test";
import {
  pushAdvertisement,
  pushRefusedAtOnce,
  pushReport,
  readPush,
} from "./receive-pack.ts";

const NONE = "0".repeat(40);
const OLD = "a".repeat(40);
const NEW = "b".repeat(40);

const packet = (text: string) =>
  `${(Buffer.byteLength(text) + 4).toString(16).padStart(4, "0")}${text}`;

/** A body in chunks of `size` bytes, which split packets anywhere. */
async function* inChunks(body: string | Buffer, size: number) {
  const bytes = Buffer.from(body);
  for (let at = 0; at < bytes.byteLength; at += size) {
    yield bytes.subarray(at, at + size);
  }
}

async function read(body: string | Buffer, size = 7) {
  const { commands, pack } = await readPush(inChunks(body, size));
  const rest: Uint8Array[] = [];
  for await (const chunk of pack) rest.push(chunk);
  return { commands, pack: Buffer.concat(rest).toString("latin1") };
}

describe("what a push asks for", () => {
  test("each ref is read with what it held and is to hold, and the pack is left whole", async () => {
    const body = [
      packet(
        `${OLD} ${NEW} refs/heads/main\0 report-status object-format=sha1`,
      ),
      packet(`${NONE} ${NEW} refs/tags/v1\n`),
      packet(`${OLD} ${NONE} refs/heads/한글`),
      "0000",
      "PACK of anything\n0000",
    ].join("");
    for (const size of [1, 7, 4096]) {
      expect(await read(body, size)).toEqual({
        commands: [
          { ref: "refs/heads/main", previous: OLD, commit: NEW },
          { ref: "refs/tags/v1", previous: null, commit: NEW },
          { ref: "refs/heads/한글", previous: OLD, commit: null },
        ],
        pack: "PACK of anything\n0000",
      });
    }
  });

  test("the edge of a shallow clone is not a ref", async () => {
    const { commands } = await read(
      `${packet(`shallow ${OLD}`)}${packet(`${NONE} ${NEW} refs/heads/a`)}0000`,
    );
    expect(commands).toHaveLength(1);
  });

  test("the request git sends ahead of a large push names nothing", async () => {
    expect(await read("0000")).toEqual({ commands: [], pack: "" });
  });

  test("a body that is no push, or ends in the middle of one, is not taken for part of one", async () => {
    const whole = packet(`${NONE} ${NEW} refs/heads/a`);
    for (const body of [
      "",
      "PACK",
      "zzzz",
      "0004",
      "0001",
      whole,
      whole.slice(0, -3),
      `${packet("hello")}0000`,
      `${whole}${packet(`${NONE} short refs/heads/b`)}0000`,
    ]) {
      expect((await read(body)).commands).toBeNull();
    }
  });

  test("a list of refs with no end stops being read", async () => {
    let sent = 0;
    async function* endless() {
      const chunk = Buffer.from(
        packet(`${NONE} ${NEW} refs/heads/${"a".repeat(60_000)}`),
      );
      for (;;) {
        sent += chunk.byteLength;
        yield chunk;
      }
    }
    expect((await readPush(endless())).commands).toBeNull();
    expect(sent).toBeLessThan(9 * 1024 * 1024);
  });
});

describe("what a client is told", () => {
  test("the refs of the repository, or that it has none", () => {
    expect(pushAdvertisement([["refs/heads/main", OLD]])).toContain(
      `${OLD} refs/heads/main\0report-status delete-refs`,
    );
    expect(pushAdvertisement([])).toContain(`${NONE} capabilities^{}\0`);
  });

  test("the end of each ref, on a line of its own whatever the reason holds", () => {
    expect(
      pushReport([
        { ref: "refs/heads/a", reason: null },
        { ref: "refs/heads/b", reason: "why\n0000ok refs/heads/b" },
      ]),
    ).toBe(
      [
        packet("unpack ok\n"),
        packet("ok refs/heads/a\n"),
        packet("ng refs/heads/b why 0000ok refs/heads/b\n"),
        "0000",
      ].join(""),
    );
    expect(pushRefusedAtOnce("not\nnow")).toBe(packet("ERR not now\n"));
  });
});
