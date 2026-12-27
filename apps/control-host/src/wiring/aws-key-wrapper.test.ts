import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  OPENED_KEY_FRESH_MS,
  openSecret,
  type SecretAadFields,
  SecretDecryptError,
  sealSecret,
  WORK_KEY_CONTEXT,
  wrappedKeyBox,
} from "@werft-ai/platform";
import { fakeKeyRef } from "@werft-ai/platform/testing/key-wrapper";
import { type FakeKms, startFakeKms } from "@werft-ai/testkit/fakes/kms";
import { awsKeyWrapper } from "./aws-key-wrapper.ts";

// The real AWS SDK client on this Bun, against a KMS of this test's own. The
// credentials are made up here, so the machine's own are never looked for.

const ref = fakeKeyRef();
const other = fakeKeyRef();
let kms: FakeKms;

beforeEach(() => {
  kms = startFakeKms([ref, other]);
});
afterEach(() => kms.stop());

const credentials = {
  accessKeyId: randomBytes(10).toString("hex"),
  secretAccessKey: randomBytes(20).toString("hex"),
};
const wrapperOf = (
  key = ref,
  bounds: { answerMs?: number; callMs?: number } = {},
) =>
  awsKeyWrapper(key, {
    client: { endpoint: kms.endpoint, credentials },
    ...bounds,
  });
const dataKey = () => randomBytes(32);
const context = { workspace: "w", purpose: "p", owner: "workspace" };

describe("a data key wrapped by AWS KMS", () => {
  test("opens again in another process under the same key and context", async () => {
    const key = dataKey();
    const wrapped = await wrapperOf().wrap(key, context);
    expect((await wrapperOf().unwrap(wrapped, context)).equals(key)).toBe(true);
    expect(kms.requests.map((request) => request.operation)).toEqual([
      "Encrypt",
      "Decrypt",
    ]);
    expect(kms.requests.every((request) => request.keyId === ref)).toBe(true);
    expect(kms.requests.map((request) => request.context)).toEqual([
      context,
      context,
    ]);
  });

  test("[보안] does not open under another context or another key", async () => {
    const wrapped = await wrapperOf().wrap(dataKey(), context);
    await expect(
      wrapperOf().unwrap(wrapped, { ...context, workspace: "x" }),
    ).rejects.toBeInstanceOf(SecretDecryptError);
    await expect(
      wrapperOf(other).unwrap(wrapped, context),
    ).rejects.toBeInstanceOf(SecretDecryptError);
  });

  test("[보안] a stored value is sealed and opened with no byte of it in any request", async () => {
    const workKey = await wrapperOf().wrap(dataKey(), WORK_KEY_CONTEXT);
    const box = wrappedKeyBox(wrapperOf(), workKey);
    const fields: SecretAadFields = {
      id: crypto.randomUUID(),
      workspaceId: crypto.randomUUID(),
      ownerRef: "workspace",
      purpose: "slack_bot_token",
      secretVersion: 1,
      keyVersion: 1,
    };
    const value = randomBytes(24).toString("base64url");
    const sealed = await box.withKeysAtHand(async (keys) =>
      sealSecret(keys, fields, value),
    );
    const opened = await box.withKeysAtHand(async (keys) =>
      openSecret(keys, fields, sealed),
    );
    expect(opened === value).toBe(true);
    const sent = kms.requests.map((request) => request.body).join("\n");
    for (const form of [
      value,
      Buffer.from(value).toString("base64"),
      Buffer.from(value).toString("hex"),
    ]) {
      expect(sent.includes(form)).toBe(false);
    }
    // What is encrypted is a key's 32 bytes and nothing longer.
    for (const { operation, body } of kms.requests) {
      if (operation !== "Encrypt") continue;
      expect(Buffer.from(JSON.parse(body).Plaintext, "base64").length).toBe(32);
    }
  });
});

test("[보안] the key's own region is asked, whatever address the object store has", async () => {
  const before = process.env.AWS_ENDPOINT_URL;
  process.env.AWS_ENDPOINT_URL = kms.endpoint;
  const asked: string[] = [];
  try {
    const wrapper = awsKeyWrapper(ref, {
      client: {
        credentials,
        // Nothing is sent: where it would have gone is all that is read.
        requestHandler: {
          handle: async (request: { hostname: string }) => {
            asked.push(request.hostname);
            throw new Error("not sent");
          },
        },
      },
    });
    await expect(wrapper.wrap(dataKey(), context)).rejects.toMatchObject({
      reason: "no_answer",
    });
  } finally {
    if (before === undefined) delete process.env.AWS_ENDPOINT_URL;
    else process.env.AWS_ENDPOINT_URL = before;
  }
  expect([...new Set(asked)]).toEqual([
    `kms.${ref.split(":")[3]}.amazonaws.com`,
  ]);
  expect(kms.requests).toEqual([]);
});

describe("a KMS that does not do it", () => {
  test.each([
    ["AccessDeniedException", 400, "no_permission"],
    ["DisabledException", 400, "key_disabled"],
    ["KMSInvalidStateException", 400, "key_disabled"],
    ["NotFoundException", 400, "key_missing"],
    ["ThrottlingException", 400, "no_answer"],
    ["ExpiredTokenException", 400, "no_answer"],
    ["KMSInternalException", 500, "no_answer"],
    ["ANameNotKnownException", 503, "no_answer"],
    ["InvalidKeyUsageException", 400, "refused"],
  ])(
    "%s (%d) is %s, and its own text is kept out",
    async (type, status, reason) => {
      kms.failing = { type, status };
      const failure = await wrapperOf()
        .wrap(dataKey(), context)
        .then(
          () => null,
          (error: unknown) => error as Error,
        );
      expect(failure).toMatchObject({ name: "KeyServiceError", reason });
      expect(failure?.message).not.toContain("for a test");
      expect(failure?.cause).toBeUndefined();
    },
  );

  test("one that never answers is no_answer, within the bound of the call", async () => {
    kms.onRequest = () => Bun.sleep(5_000);
    const started = Date.now();
    await expect(
      wrapperOf(ref, { answerMs: 100, callMs: 1_000 }).wrap(dataKey(), context),
    ).rejects.toMatchObject({ reason: "no_answer" });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  test("one that cannot be reached is no_answer", async () => {
    kms.stop();
    await expect(wrapperOf().wrap(dataKey(), context)).rejects.toMatchObject({
      reason: "no_answer",
    });
  });

  test("a server with no sign-in is no_credentials", async () => {
    const wrapper = awsKeyWrapper(ref, {
      client: {
        endpoint: kms.endpoint,
        credentials: async () => {
          throw Object.assign(new Error("none found"), {
            name: "CredentialsProviderError",
          });
        },
      },
    });
    await expect(wrapper.wrap(dataKey(), context)).rejects.toMatchObject({
      reason: "no_credentials",
    });
    expect(kms.requests).toEqual([]);
  });

  test.each([
    ["AccessDenied", "no_permission", "dropped"],
    ["AccessDeniedException", "no_permission", "dropped"],
    ["CredentialsProviderError", "no_credentials", "kept"],
    ["TimeoutError", "no_answer", "kept"],
  ])(
    "[보안] a sign-in that fails with %s is %s, and an opened key is %s",
    async (name, reason, then) => {
      let failing = false;
      const wrapper = awsKeyWrapper(ref, {
        client: {
          endpoint: kms.endpoint,
          credentials: async () => {
            if (failing) throw Object.assign(new Error("not let in"), { name });
            // Ended already, so each call signs in again.
            return { ...credentials, expiration: new Date(0) };
          },
        },
      });
      let now = Date.now();
      const box = wrappedKeyBox(
        wrapper,
        await wrapper.wrap(dataKey(), WORK_KEY_CONTEXT),
        { now: () => now },
      );
      await box.useKey("turns");
      failing = true;
      now += OPENED_KEY_FRESH_MS;
      const read = await box.useKey("turns").then(
        () => true,
        (error: unknown) => error,
      );
      if (then === "kept") expect(read).toBe(true);
      else expect(read).toMatchObject({ reason });
      expect(await box.trouble()).toMatchObject({ reason });
    },
  );
});
