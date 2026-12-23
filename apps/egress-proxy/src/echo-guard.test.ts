import { expect, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { createEchoGuard } from "./echo-guard.ts";
import { createResponseRewriter } from "./response.ts";

const key = `not-a-real-key-${crypto.randomUUID()}`;
const bytes = (text: string) => new TextEncoder().encode(text);
const sent = (text: string) => ({ bytes: Buffer.from(text) });
const cut = { error: "response echoed a key" };

test("[보안] bytes that may begin a key are held until the rest tells", () => {
  const guard = createEchoGuard([key]);
  expect(guard.release(bytes("plain "), false)).toEqual(sent("plain "));
  expect(guard.release(bytes(key.slice(0, 9)), false)).toEqual(sent(""));
  expect(guard.release(bytes(" end."), false)).toEqual(
    sent(`${key.slice(0, 9)} end.`),
  );
  expect(guard.release(bytes(`ab ${key.slice(0, 9)}`), false)).toEqual(
    sent("ab "),
  );
  expect(guard.release(bytes(key.slice(9)), false)).toEqual(cut);
});

test("an answer that ends is handed whole, whatever its tail looks like", () => {
  const tail = key.slice(0, 9);
  expect(createEchoGuard([key]).release(bytes(tail), true)).toEqual(sent(tail));
});

test("[보안] a key the chunk framing splits is held from its first byte", () => {
  const guard = createEchoGuard([key]);
  const chunk = (data: string) => `${data.length.toString(16)}\r\n${data}\r\n`;
  const release = (data: string, before = "") => {
    const framed = chunk(data);
    return guard.release(bytes(`${before}${framed}`), false, {
      framed: framed.length,
      runs: [{ at: framed.indexOf("\r\n") + 2, data: bytes(data) }],
    });
  };
  expect(release(`ab${key.slice(0, 9)}`, "head ")).toEqual(
    sent("head b\r\nab"),
  );
  expect(release(key.slice(9))).toEqual(cut);
});

/** The answer's bytes as the client gets them, cut at `cuts`. */
function through(answer: string, cuts: number[]) {
  const rewriter = createResponseRewriter(16_384, {
    headOnly: false,
    secrets: [key],
  });
  const all = bytes(answer);
  const marks = [...new Set([...cuts, all.length])].sort((a, b) => a - b);
  let out = "";
  let from = 0;
  let most = 0;
  for (const to of marks) {
    const result = rewriter.push(all.slice(from, to));
    from = to;
    if ("error" in result) return { out, most, error: result.error };
    out += new TextDecoder().decode(result.bytes);
    // What has arrived of the body and not yet left.
    most = Math.max(most, to - out.length);
  }
  out += new TextDecoder().decode(rewriter.close());
  return { out, most };
}

const HEAD = "HTTP/1.1 200 OK\r\n\r\n";
const CLIENT_HEAD = "HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n";

test("[보안] however an answer is cut, no key passes and everything else does", () => {
  const filler = fc.array(fc.constantFrom("a", "n", "o", "t", "-", " "), {
    maxLength: 200,
  });
  assertProperty(
    fc.property(
      filler,
      fc.integer({ min: 0, max: key.length }),
      fc.array(fc.integer({ min: HEAD.length, max: 300 }), { maxLength: 12 }),
      (words, taken, cuts) => {
        const body = `${words.join("")}${key.slice(0, taken)}`;
        const got = through(HEAD + body, [HEAD.length, ...cuts]);
        if (body.includes(key)) {
          expect(got.error).toBe("response echoed a key");
          expect(got.out).not.toContain(key.slice(0, 16));
        } else {
          expect(got.out).toBe(CLIENT_HEAD + body);
        }
      },
    ),
  );
});

test("[보안] a chunked answer that splits a key between chunks is cut", () => {
  const chunk = (data: string) => `${data.length.toString(16)}\r\n${data}\r\n`;
  const head = "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n";
  const got = through(
    `${head}${chunk(key.slice(0, 9))}${chunk(key.slice(9))}0\r\n\r\n`,
    [],
  );
  expect(got.error).toBe("response echoed a key");
});

test("closing an answer that carried no key, or has a framed body, hands over nothing", () => {
  const plain = createResponseRewriter(16_384, { headOnly: false });
  plain.push(bytes(`${HEAD}hello`));
  expect(plain.close()).toHaveLength(0);
  const short = createResponseRewriter(16_384, {
    headOnly: false,
    secrets: [key],
  });
  short.push(
    bytes(`HTTP/1.1 200 OK\r\ncontent-length: 40\r\n\r\n${key.slice(0, 9)}`),
  );
  // Cut off short of its length: what was held stays held.
  expect(short.close()).toHaveLength(0);
});

test("a large answer is not held back beyond about a key's length", () => {
  const body = "n".repeat(1 << 20);
  const cuts = Array.from({ length: 16 }, (_, i) => HEAD.length + i * 65_536);
  const got = through(HEAD + body, cuts);
  expect(got.out).toBe(CLIENT_HEAD + body);
  // The client's head is longer than the upstream's by the close it adds.
  expect(got.most).toBeLessThan(key.length);
});
