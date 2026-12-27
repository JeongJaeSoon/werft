import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export type FakeKmsRequest = {
  operation: string;
  /** The JSON body as it was sent, every byte of it. */
  body: string;
  keyId: string;
  context: Record<string, string>;
};

export type FakeKms = {
  endpoint: string;
  requests: FakeKmsRequest[];
  /** Set: every call is refused so, with this HTTP status. */
  failing: { type: string; status: number } | null;
  /** Awaited before each answer. */
  onRequest: (() => Promise<void>) | null;
  stop(): void;
};

/**
 * AWS KMS's Encrypt and Decrypt over its JSON protocol, for the keys at
 * `keyIds`. As the real one does, it refuses an unsigned request, a key it
 * does not have, and a text wrapped by another key or under another context.
 */
export function startFakeKms(keyIds: readonly string[]): FakeKms {
  const keys = new Map(keyIds.map((id) => [id, randomBytes(32)]));
  const aadOf = (context: Record<string, string>) =>
    Buffer.from(JSON.stringify(Object.entries(context).sort()));
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/x-amz-json-1.1" },
    });
  const refuse = (type: string, status = 400) =>
    json(status, { __type: type, message: `${type} for a test` });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const text = await request.text();
      const body = JSON.parse(text) as {
        KeyId: string;
        Plaintext?: string;
        CiphertextBlob?: string;
        EncryptionContext?: Record<string, string>;
      };
      const operation =
        request.headers.get("x-amz-target")?.replace("TrentService.", "") ?? "";
      const context = body.EncryptionContext ?? {};
      fake.requests.push({ operation, body: text, keyId: body.KeyId, context });
      await fake.onRequest?.();
      if (!request.headers.get("authorization")?.startsWith("AWS4-HMAC")) {
        return refuse("MissingAuthenticationTokenException");
      }
      if (fake.failing !== null) {
        return refuse(fake.failing.type, fake.failing.status);
      }
      const key = keys.get(body.KeyId);
      if (key === undefined) return refuse("NotFoundException");
      if (operation === "Encrypt") {
        const nonce = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, nonce);
        cipher.setAAD(aadOf(context));
        const sealed = Buffer.concat([
          nonce,
          cipher.update(Buffer.from(body.Plaintext ?? "", "base64")),
          cipher.final(),
          cipher.getAuthTag(),
        ]);
        return json(200, {
          CiphertextBlob: sealed.toString("base64"),
          KeyId: body.KeyId,
        });
      }
      if (operation !== "Decrypt") return refuse("UnknownOperationException");
      const sealed = Buffer.from(body.CiphertextBlob ?? "", "base64");
      try {
        const decipher = createDecipheriv(
          "aes-256-gcm",
          key,
          sealed.subarray(0, 12),
        );
        decipher.setAAD(aadOf(context));
        decipher.setAuthTag(sealed.subarray(-16));
        const plain = Buffer.concat([
          decipher.update(sealed.subarray(12, -16)),
          decipher.final(),
        ]);
        return json(200, {
          Plaintext: plain.toString("base64"),
          KeyId: body.KeyId,
        });
      } catch {
        return refuse("InvalidCiphertextException");
      }
    },
  });
  const fake: FakeKms = {
    endpoint: `http://127.0.0.1:${server.port}`,
    requests: [],
    failing: null,
    onRequest: null,
    stop: () => void server.stop(true),
  };
  return fake;
}
