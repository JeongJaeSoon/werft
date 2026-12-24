import { describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { Photo, PhotoSource } from "@werft-ai/platform";
import { createGooglePhotoSync } from "./google-photo.ts";
import { GOOGLE_ISSUER } from "./oidc/index.ts";
import { createProviderRequest } from "./oidc/provider-http.ts";

const PICTURE = "https://lh3.googleusercontent.com/a/photo=s96-c";
const PUBLIC = [{ address: "142.250.0.1", family: 4 }];

const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const JPEG = Buffer.from("ffd8ffe0", "hex");
const WEBP = Buffer.from("RIFF\x10\x00\x00\x00WEBPVP8 ", "latin1");
const image = (magic: Buffer, size = 64) =>
  Buffer.concat([magic, randomBytes(size - magic.length)]);

/** A sync over a photo server that answers as `respond` says. */
function harness(
  respond: (init: RequestInit) => Response | Promise<Response>,
  options: { addresses?: typeof PUBLIC; deadline?: AbortSignal } = {},
) {
  const sent: string[] = [];
  const timeouts: number[] = [];
  const saved: { source: PhotoSource; photo: Photo | null }[] = [];
  const warnings: unknown[] = [];
  const sync = createGooglePhotoSync({
    profiles: {
      syncPhoto: async (source, photo) => {
        saved.push({ source, photo });
      },
    },
    request: createProviderRequest({
      lookup: async () => options.addresses ?? PUBLIC,
      deadline: (timeoutMs) => {
        timeouts.push(timeoutMs);
        return options.deadline ?? AbortSignal.timeout(timeoutMs);
      },
      fetch: (async (url: URL, init: RequestInit) => {
        sent.push(String(url));
        return respond(init);
      }) as unknown as typeof fetch,
    }),
    logger: {
      warn: (_: string, fields: unknown) => warnings.push(fields),
    } as never,
  });
  const userId = randomUUID();
  const signIn = (picture?: unknown, issuer = GOOGLE_ISSUER) =>
    sync(userId, {
      issuer,
      subject: "1001",
      email: null,
      emailVerified: null,
      name: null,
      claims: picture === undefined ? {} : { picture },
    });
  return { signIn, sent, saved, timeouts, warnings, userId };
}

describe("the photo of a Google sign-in", () => {
  test.each([
    ["image/png", PNG],
    ["image/jpeg", JPEG],
    ["image/webp", WEBP],
  ] as const)(
    "a %s is stored as what its bytes are",
    async (contentType, magic) => {
      const bytes = image(magic);
      const h = harness(
        () => new Response(bytes, { headers: { "Content-Type": "text/html" } }),
      );
      await h.signIn(PICTURE);
      expect(h.sent).toEqual(["https://142.250.0.1/a/photo=s96-c"]);
      expect(h.saved).toEqual([
        {
          source: { userId: h.userId, issuer: GOOGLE_ISSUER, subject: "1001" },
          photo: { contentType, bytes },
        },
      ]);
    },
  );

  test.each([
    ["another host", "https://example.com/a/photo"],
    [
      "a customer's machine at Google",
      "https://1.2.3.4.bc.googleusercontent.com/",
    ],
    [
      "a host that only starts like Google's",
      "https://lh3.googleusercontent.com.example.com/a",
    ],
    [
      "a host that only ends like Google's",
      "https://xlh3.googleusercontent.com/a",
    ],
    ["plain http", "http://lh3.googleusercontent.com/a/photo"],
    ["another port", "https://lh3.googleusercontent.com:8443/a/photo"],
    ["credentials in the address", "https://a:b@lh3.googleusercontent.com/a"],
    ["an internal address", "https://169.254.169.254/latest/meta-data"],
    ["no address", "photo.png"],
    ["something that is no text", { url: PICTURE }],
  ])(
    "a claim that names %s is not fetched, and the stored photo stays",
    async (_, picture) => {
      const h = harness(() => new Response(image(PNG)));
      await h.signIn(picture);
      expect(h.sent).toEqual([]);
      expect(h.saved).toEqual([]);
      expect(h.warnings).toEqual([
        { user_id: h.userId, reason: "address_not_allowed" },
      ]);
    },
  );

  test.each(["10.0.0.5", "127.0.0.1", "169.254.169.254", "::1", "fd00::1"])(
    "Google's name resolving to %s is not fetched",
    async (address) => {
      const family = address.includes(":") ? 6 : 4;
      const h = harness(() => new Response(image(PNG)), {
        addresses: [...PUBLIC, { address, family }],
      });
      await h.signIn(PICTURE);
      expect(h.sent).toEqual([]);
      expect(h.saved).toEqual([]);
    },
  );

  test("a redirect is not followed, even with a photo in its body", async () => {
    const redirects: unknown[] = [];
    const h = harness((init) => {
      redirects.push(init.redirect);
      return new Response(image(PNG), {
        status: 302,
        headers: { Location: "https://example.com/photo.png" },
      });
    });
    await h.signIn(PICTURE);
    expect(redirects).toEqual(["manual"]);
    expect(h.sent).toHaveLength(1);
    expect(h.saved).toEqual([]);
  });

  test.each([
    ["an SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ["a page", Buffer.from("<!doctype html><script>1</script>")],
    ["a GIF", Buffer.from("GIF89a..........")],
    ["another RIFF file", Buffer.from("RIFF\x10\x00\x00\x00WAVEfmt ")],
    ["nothing", Buffer.alloc(0)],
  ])("%s is not stored, whatever it is declared as", async (_, body) => {
    const h = harness(
      () => new Response(body, { headers: { "Content-Type": "image/png" } }),
    );
    await h.signIn(PICTURE);
    expect(h.saved).toEqual([]);
    expect(h.warnings).toEqual([{ user_id: h.userId, reason: "not_an_image" }]);
  });

  test("256 KiB is taken; a longer body is dropped while it is read, whatever length it declares", async () => {
    const most = image(PNG, 256 * 1024);
    const whole = harness(() => new Response(most));
    await whole.signIn(PICTURE);
    expect(whole.saved).toHaveLength(1);

    const over = harness(() => new Response(image(PNG, 256 * 1024 + 1)));
    await over.signIn(PICTURE);
    expect(over.saved).toEqual([]);

    let chunks = 0;
    const endless = harness(
      () =>
        new Response(
          new ReadableStream({
            pull(controller) {
              chunks += 1;
              controller.enqueue(image(PNG, 64 * 1024));
            },
          }),
          { headers: { "Content-Length": "64" } },
        ),
    );
    await endless.signIn(PICTURE);
    expect(endless.saved).toEqual([]);
    expect(chunks).toBeLessThan(10);
  });

  test("a body that stalls ends at the deadline of five seconds", async () => {
    const deadline = new AbortController();
    const h = harness(
      (init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(image(PNG));
              init.signal?.addEventListener("abort", () =>
                controller.error(init.signal?.reason),
              );
              queueMicrotask(() => deadline.abort(new Error("time is up")));
            },
          }),
        ),
      { deadline: deadline.signal },
    );
    await h.signIn(PICTURE);
    expect(h.timeouts).toEqual([5_000]);
    expect(h.saved).toEqual([]);
  });

  test("a photo server that fails leaves the stored photo", async () => {
    for (const respond of [
      () => new Response(image(PNG), { status: 404 }),
      () => new Response(image(PNG), { status: 503 }),
      () => {
        throw new TypeError("connection refused");
      },
    ]) {
      const h = harness(respond);
      await h.signIn(PICTURE);
      expect(h.sent).toHaveLength(1);
      expect(h.saved).toEqual([]);
      expect(JSON.stringify(h.warnings)).not.toContain("googleusercontent");
    }
  });

  test("an account Google gives no photo for deletes the one it gave", async () => {
    const h = harness(() => new Response(image(PNG)));
    await h.signIn();
    expect(h.sent).toEqual([]);
    expect(h.saved).toEqual([
      {
        source: { userId: h.userId, issuer: GOOGLE_ISSUER, subject: "1001" },
        photo: null,
      },
    ]);
  });

  test("another provider's picture is not read, and its silence deletes nothing", async () => {
    const h = harness(() => new Response(image(PNG)));
    await h.signIn(PICTURE, "https://idp.example.com");
    await h.signIn(undefined, "https://idp.example.com");
    expect(h.sent).toEqual([]);
    expect(h.saved).toEqual([]);
  });

  test("four are fetched at once, 32 wait, and the rest are skipped", async () => {
    let answer = () => {};
    const open = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const h = harness(async () => {
      await open;
      return new Response(image(PNG));
    });
    const all = Array.from({ length: 40 }, () => h.signIn(PICTURE));
    await Bun.sleep(1);
    expect(h.sent).toHaveLength(4);
    answer();
    await Promise.all(all);
    expect(h.saved).toHaveLength(36);
  });
});
