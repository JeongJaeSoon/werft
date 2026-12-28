import { describe, expect, test } from "bun:test";
import { mcpBrandOf } from "@werft-ai/contracts";
import { OUTSIDE_IMAGE_MAX_BYTES } from "../../outside-image.ts";
import {
  OutboundRefusedError,
  type OutboundRequest,
} from "../../ports/outbound-http.ts";
import type { ServerIcon } from "./remote.ts";
import { iconView, serverIcon } from "./server-icon.ts";

const SERVER = "https://mcp.example.com/v1/mcp";
const PNG = Buffer.concat([
  Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
  Buffer.alloc(24),
]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');

const named = (src: string, mimeType: string | null = null): ServerIcon => ({
  src,
  mimeType,
});

/** Reads the icons with a server that answers every request with `answer`. */
async function read(
  icons: readonly ServerIcon[],
  answer: { status: number; bytes?: Uint8Array } | Error = {
    status: 200,
    bytes: PNG,
  },
  allowed = true,
  url = SERVER,
) {
  const requests: OutboundRequest[] = [];
  const icon = await serverIcon(
    {
      allowsUrl: () => allowed,
      http: async (request) => {
        requests.push(request);
        if (answer instanceof Error) throw answer;
        return { ...answer, headers: new Headers(), text: "" };
      },
    },
    { url, icons },
  );
  return { icon, requests };
}

describe("the icon an MCP server names for itself", () => {
  test("is fetched once from the server's own origin, with no credential, a short deadline and a bound on its size", async () => {
    const { icon, requests } = await read([
      named("https://mcp.example.com/icon.png", "image/png"),
      named("https://mcp.example.com/large.png", "image/png"),
    ]);
    expect(icon).toEqual({ contentType: "image/png", bytes: PNG });
    expect(requests).toEqual([
      {
        url: "https://mcp.example.com/icon.png",
        method: "GET",
        timeoutMs: 5000,
        maxBodyBytes: 256 * 1024,
      },
    ]);
  });

  test("another origin, plain http, a user name in the address and an address the server's network refuses are never asked", async () => {
    for (const src of [
      "https://cdn.example.com/icon.png",
      "https://mcp.example.com:8443/icon.png",
      "http://mcp.example.com/icon.png",
      "https://someone@mcp.example.com/icon.png",
      `https://:${crypto.randomUUID()}@mcp.example.com/icon.png`,
      "file:///etc/hostname",
      "not an address",
    ]) {
      expect([src, await read([named(src)])]).toEqual([
        src,
        { icon: null, requests: [] },
      ]);
    }
    expect(
      await read([named("https://mcp.example.com/icon.png")], undefined, false),
    ).toEqual({ icon: null, requests: [] });
    // A server on the private network may itself be at plain http.
    expect(
      await read(
        [named("http://mcp.internal/icon.png")],
        undefined,
        true,
        "http://mcp.internal/mcp",
      ),
    ).toEqual({ icon: null, requests: [] });
  });

  test("a redirect is not followed, and bytes that are no PNG, JPEG or WebP are not kept whatever they are called", async () => {
    const at = [named("https://mcp.example.com/icon", "image/png")];
    const redirected = await read(at, { status: 302, bytes: PNG });
    expect(redirected.icon).toBeNull();
    expect(redirected.requests).toHaveLength(1);
    expect((await read(at, { status: 200, bytes: SVG })).icon).toBeNull();
    expect(
      (
        await read(at, {
          status: 200,
          bytes: Buffer.concat([PNG, Buffer.alloc(OUTSIDE_IMAGE_MAX_BYTES)]),
        })
      ).icon,
    ).toBeNull();
  });

  test("one named as SVG is passed over for one we show", async () => {
    const { icon, requests } = await read([
      named("https://mcp.example.com/icon.svg", "image/svg+xml"),
      named("https://mcp.example.com/icon.png", "image/png"),
    ]);
    expect(icon?.contentType).toBe("image/png");
    expect(requests.map(({ url }) => url)).toEqual([
      "https://mcp.example.com/icon.png",
    ]);
  });

  test("one inside the answer is read by its bytes, and nothing is sent", async () => {
    const inline = (bytes: Buffer, type = "image/png") =>
      read([named(`data:${type};base64,${bytes.toString("base64")}`)]);
    expect(await inline(PNG)).toEqual({
      icon: { contentType: "image/png", bytes: PNG },
      requests: [],
    });
    expect((await inline(SVG)).icon).toBeNull();
    expect(
      (
        await inline(
          Buffer.concat([PNG, Buffer.alloc(OUTSIDE_IMAGE_MAX_BYTES)]),
        )
      ).icon,
    ).toBeNull();
    expect((await read([named("data:image/png,plain")])).icon).toBeNull();
  });

  test("one that cannot be had now says so, apart from there being none", async () => {
    const down = new OutboundRefusedError("unreachable", "not answered");
    expect(
      (await read([named("https://mcp.example.com/icon.png")], down)).icon,
    ).toBeUndefined();
    expect((await read([])).icon).toBeNull();
  });
});

describe("what a server is drawn with", () => {
  test("a logo goes by the exact host over https, never by a name or an address like it", () => {
    expect(mcpBrandOf("https://drivemcp.googleapis.com/mcp/v1")).toBe(
      "google_drive",
    );
    expect(mcpBrandOf("https://api.githubcopilot.com/mcp/")).toBe("github");
    expect(mcpBrandOf("https://mcp.slack.com/mcp")).toBe("slack");
    for (const url of [
      "http://mcp.slack.com/mcp",
      "https://mcp.slack.com.example.com/mcp",
      "https://a.mcp.slack.com/mcp",
      "https://mcp.slack.com:8443/mcp",
      "https://example.com/mcp.slack.com",
      "https://sheetsmcp.googleapis.com/mcp/v1",
      "not an address",
    ]) {
      expect([url, mcpBrandOf(url)]).toEqual([url, null]);
    }
  });

  test("a logo comes before the server's own icon, and neither leaves it out", () => {
    expect(
      iconView({ url: "https://mcp.slack.com/mcp", iconVersion: "v1" }),
    ).toEqual({ icon: { kind: "brand", brand: "slack" } });
    expect(iconView({ url: SERVER, iconVersion: "v1" })).toEqual({
      icon: { kind: "own", version: "v1" },
    });
    expect(iconView({ url: SERVER, iconVersion: null })).toEqual({});
  });
});
