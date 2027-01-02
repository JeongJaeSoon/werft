#!/usr/bin/env bun
/**
 * The only way out of an install's container (fetched-files-install.ts):
 * a proxy that reads what goes through and says on stdout, a line of JSON
 * each, which file came from which address.
 *
 * It follows redirects itself, so an address is the one the tool asked for
 * and the bytes are those at the end of it. It lets reads through and
 * nothing else.
 *
 *   bun fetched-files-proxy.ts <folder of ca.crt and ca.key> <port>
 */
import { createHash } from "node:crypto";
import { connect, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { AS_IT_IS, isLater, PACKAGE_HOSTS } from "./fetched-files.ts";

export type Note =
  | {
      url: string;
      sha256: string;
      sha512: string;
      bytes: number;
      /** What it says, when it is short: it may be a checksum. */
      text?: string;
    }
  // Nobody can say what this install would have asked for with an answer.
  | { url: string; unanswered: string };

const SHORT = 64 * 1024;
/** What one install may download; the largest so far takes six. */
const MOST_NOTES = 50;
/**
 * Node hangs up on a connection that has something to read before its request
 * is written (`hasPendingRead`), and an answer from next door can be there by
 * then. One from the host itself never is.
 */
const AS_IF_FAR_MS = 100;
const NOT_PASSED_ON = [
  "host",
  "connection",
  "proxy-connection",
  "proxy-authorization",
  // A whole file is what has a hash.
  "range",
  "if-range",
];

/** The answer to a tool's request, noted once its last byte went through. */
export async function answer(
  request: Request,
  url: string,
  note: (note: Note) => void,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("reads only\n", { status: 403 });
  }
  const headers = new Headers(request.headers);
  for (const name of NOT_PASSED_ON) headers.delete(name);
  const isPackage = PACKAGE_HOSTS.includes(new URL(url).hostname);
  if (!isPackage) {
    for (const [name, value] of Object.entries(AS_IT_IS)) {
      headers.set(name, value);
    }
  }
  const unanswered = (why: unknown) =>
    note({ url, unanswered: String(why).slice(0, 200) });

  let response: Response;
  try {
    response = await fetch(url, {
      method: request.method,
      headers,
      decompress: false,
    });
  } catch (error) {
    unanswered(error);
    return new Response(null, { status: 502 });
  }
  if (isLater(response.status)) unanswered(response.status);
  const given = new Headers(response.headers);
  for (const name of ["connection", "transfer-encoding"]) given.delete(name);
  const { status, body } = response;
  const encoding = given.get("content-encoding") ?? "identity";
  if (
    isPackage ||
    request.method === "HEAD" ||
    status !== 200 ||
    body === null ||
    encoding !== "identity"
  ) {
    return new Response(body, { status, headers: given });
  }

  const [sha256, sha512] = [createHash("sha256"), createHash("sha512")];
  let bytes = 0;
  const short: Uint8Array[] = [];
  async function* counted(from: ReadableStream<Uint8Array>) {
    let end: unknown = "the tool went away";
    try {
      for await (const piece of from) {
        sha256.update(piece);
        sha512.update(piece);
        bytes += piece.byteLength;
        if (bytes <= SHORT) short.push(piece);
        yield piece;
      }
      end = null;
    } catch (error) {
      end = error;
      throw error;
    } finally {
      if (end !== null) unanswered(end);
    }
    note({
      url,
      sha256: sha256.digest("hex"),
      sha512: sha512.digest("hex"),
      bytes,
      ...(bytes <= SHORT ? { text: Buffer.concat(short).toString() } : {}),
    });
  }
  // Bun takes an async iterator for a body; its types do not say so.
  return new Response(counted(body) as unknown as ReadableStream, {
    status,
    headers: given,
  });
}

/** Ends TLS for a host with a certificate the folder's authority signs. */
async function serve(host: string, ca: string, note: (note: Note) => void) {
  const at = join(tmpdir(), crypto.randomUUID());
  await Bun.write(`${at}.ext`, `subjectAltName=DNS:${host}\n`);
  await $`openssl req -newkey rsa:2048 -nodes -subj /CN=fetched-files -keyout ${at}.key -out ${at}.csr`.quiet();
  await $`openssl x509 -req -in ${at}.csr -CA ${ca}/ca.crt -CAkey ${ca}/ca.key -CAserial ${at}.srl -CAcreateserial -days 2 -extfile ${at}.ext -out ${at}.crt`.quiet();
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    tls: { key: Bun.file(`${at}.key`), cert: Bun.file(`${at}.crt`) },
    fetch: (request) => {
      const { pathname, search } = new URL(request.url);
      return answer(
        request,
        new URL(`https://${host}${pathname}${search}`).href,
        note,
      );
    },
  });
}

export function listen(
  ca: string,
  port: number,
  say: (note: Note) => void,
): Server {
  const note = atMostNotes(say);
  const hosts = new Map<string, ReturnType<typeof serve>>();
  return createServer((client) => {
    client.on("error", () => client.destroy());
    let head = Buffer.alloc(0);
    const read = async (piece: Buffer) => {
      head = Buffer.concat([head, piece]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) {
        if (head.byteLength > SHORT) client.destroy();
        return;
      }
      client.off("data", read);
      client.pause();
      const host = /^CONNECT ([a-z0-9.-]+):443 HTTP/i
        .exec(head.toString("latin1"))?.[1]
        ?.toLowerCase();
      if (host === undefined) {
        client.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n");
        return;
      }
      const serving = hosts.get(host) ?? serve(host, ca, note);
      hosts.set(host, serving);
      const inner = connect((await serving).port ?? 0, "127.0.0.1", () => {
        client.write("HTTP/1.1 200 Connection established\r\n\r\n");
        inner.write(head.subarray(end + 4));
        client.pipe(inner);
        setTimeout(() => inner.pipe(client), AS_IF_FAR_MS);
      });
      inner.on("error", () => client.destroy());
      client.on("close", () => inner.destroy());
    };
    client.on("data", read);
  }).listen(port);
}

/** Says the first notes, and once that there were more: unanswered, all of it. */
export function atMostNotes(say: (note: Note) => void, most = MOST_NOTES) {
  let said = 0;
  return (note: Note) => {
    said += 1;
    if (said <= most) say(note);
    else if (said === most + 1) {
      say({ url: "", unanswered: `more than ${most} downloads` });
    }
  };
}

if (import.meta.main) {
  const [ca = "", port] = process.argv.slice(2);
  const say = (note: Note) => console.log(JSON.stringify(note));
  listen(ca, Number(port), say);
}
