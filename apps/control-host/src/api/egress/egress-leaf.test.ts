import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import {
  expectRefusal,
  recordingLogger,
} from "../../testing/listener-refusal.ts";
import { createEgressLeafHandler, EGRESS_LEAF_PATH } from "./egress-leaf.ts";

const BEARER = randomBytes(24).toString("hex");
const URL_OF = `http://authorizer.internal${EGRESS_LEAF_PATH}`;
const NOT_AFTER = new Date("2026-12-15T09:00:00.000Z");
const CERTIFICATE = randomBytes(64);

const publicKey = () =>
  generateKeyPairSync("ec", { namedCurve: "P-256" })
    .publicKey.export({ format: "der", type: "spki" })
    .toString("base64");

type Sign = Parameters<typeof createEgressLeafHandler>[0]["sign"];

function setup(
  sign: Sign = async () => ({ certificate: CERTIFICATE, notAfter: NOT_AFTER }),
  deadlineMs?: number,
) {
  const asked: Parameters<Sign>[0][] = [];
  const { logger, records } = recordingLogger();
  const handler = createEgressLeafHandler({
    sign: async (input) => {
      asked.push(input);
      return sign(input);
    },
    logger,
    token: BEARER,
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
  });
  return { asked, handler, records };
}

const post = (
  body: unknown,
  auth = `Bearer ${BEARER}`,
  headers: Record<string, string> = {},
) =>
  new Request(URL_OF, {
    method: "POST",
    headers: {
      authorization: auth,
      "content-type": "application/json",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("the proxy's ask for a leaf certificate", () => {
  test("answers the signed certificate and its end, for the host and key asked", async () => {
    const { asked, handler, records } = setup();
    const key = publicKey();
    const response = await handler(
      post({ host: "api.example.com", public_key: key }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      certificate: CERTIFICATE.toString("base64"),
      not_after: NOT_AFTER.toISOString(),
    });
    expect(asked).toEqual([
      { host: "api.example.com", publicKey: Buffer.from(key, "base64") },
    ]);
    const line = records.at(-1);
    expect([line?.message, Object.keys(line?.fields ?? {}).sort()]).toEqual([
      "Leaf signed",
      ["answer_ms", "host", "not_after"],
    ]);
  });

  test("[보안] without the proxy's bearer nothing is signed", async () => {
    const { asked, handler, records } = setup();
    const question = { host: "api.example.com", public_key: publicKey() };
    for (const auth of ["", "Bearer wrong", `Basic ${BEARER}`, BEARER]) {
      await expectRefusal(
        await handler(post(question, auth)),
        records,
        401,
        "UNAUTHORIZED",
      );
    }
    expect(asked).toEqual([]);
  });

  test("a question of any other shape is refused and never reaches the signer", async () => {
    const { asked, handler } = setup();
    const key = publicKey();
    for (const body of [
      "not json",
      {},
      { host: "api.example.com" },
      { public_key: key },
      { host: "", public_key: key },
      { host: "a".repeat(254), public_key: key },
      { host: "api.example.com", public_key: "" },
      { host: "api.example.com", public_key: "not base64!" },
      { host: "api.example.com", public_key: key, port: 443 },
      { host: ["api.example.com"], public_key: key },
    ]) {
      expect([body, (await handler(post(body))).status]).toEqual([body, 400]);
    }
    expect(asked).toEqual([]);
  });

  test("[보안] a host or key the signer signs nothing for is 400, with nothing of a certificate", async () => {
    const { handler, records } = setup(async () => null);
    const response = await handler(
      post({ host: "*.example.com", public_key: publicKey() }),
    );
    await expectRefusal(response, records, 400, "BAD_REQUEST");
  });

  test("a body over 4 KiB is refused unread", async () => {
    const { asked, handler } = setup();
    const question = { host: "api.example.com", public_key: publicKey() };
    expect(
      (await handler(post(question, undefined, { "content-length": "4097" })))
        .status,
    ).toBe(413);
    expect(
      (await handler(post({ ...question, host: "a".repeat(5000) }))).status,
    ).toBe(413);
    expect(asked).toEqual([]);
  });

  test("only POST", async () => {
    const { handler } = setup();
    const response = await handler(
      new Request(URL_OF, { headers: { authorization: `Bearer ${BEARER}` } }),
    );
    expect(response.status).toBe(405);
  });

  test("[보안] a signer that fails or is slow is 503 with retry-after; the log says why and the answer does not", async () => {
    const cases: [Sign, string][] = [
      [
        async () => {
          throw new Error("master_key_missing: the key is required");
        },
        "master_key_missing: the key is required",
      ],
      [() => new Promise<never>(() => {}), "the answer took too long"],
    ];
    for (const [sign, why] of cases) {
      const { handler, records } = setup(sign, 20);
      const response = await handler(
        post({ host: "api.example.com", public_key: publicKey() }),
      );
      expect([response.status, response.headers.get("retry-after")]).toEqual([
        503,
        "1",
      ]);
      const text = await response.text();
      expect(text).not.toContain(why);
      expect(
        records.find((record) => record.message === "Leaf not signed"),
      ).toMatchObject({
        error: { message: why },
        fields: { host: "api.example.com" },
      });
    }
  });
});
