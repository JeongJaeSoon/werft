import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type BootstrapClaimResponse,
  IMAGE_PACKAGES_TEXT_MAX_BYTES,
  type ImagePackagesRequest,
  imagePackagesDigestSchema,
} from "@werft-ai/contracts";
import { WORKER_CAPABILITIES } from "./capabilities.ts";
import { HttpWorkerGatewayClient } from "./gateway-client.ts";
import {
  handInImagePackages,
  type ImagePackagesFile,
  readImagePackages,
} from "./image-packages.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function fileWith(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), "image-packages-"));
  dirs.push(dir);
  const path = join(dir, "IMAGE_PACKAGES.json");
  writeFileSync(path, text);
  return path;
}

const LIST = `${JSON.stringify({
  python: { pypdf: "6.1.3" },
  system: { "poppler-utils": "25.03.0-5" },
  commands: ["pdftotext"],
})}\n`;

function warnings() {
  const seen: Array<{ message: string; fields: Record<string, unknown> }> = [];
  return {
    seen,
    warn: (message: string, fields: Record<string, unknown>) =>
      seen.push({ message, fields }),
  };
}

describe("reading the image's package list", () => {
  test("a list is read with the sha256 of its bytes", () => {
    const { seen, warn } = warnings();
    expect(readImagePackages(fileWith(LIST), warn)).toEqual({
      digest: imagePackagesDigestSchema.parse(
        createHash("sha256").update(LIST).digest("hex"),
      ),
      text: LIST,
    });
    expect(seen).toEqual([]);
  });

  test.each([
    ["no file", null],
    ["a file that is not JSON", "{ not json"],
    ["JSON that is not a list", JSON.stringify({ python: [] })],
    [
      "a list larger than the gateway takes",
      JSON.stringify({
        python: {},
        system: {},
        commands: Array.from(
          { length: IMAGE_PACKAGES_TEXT_MAX_BYTES / 4 },
          (_, i) => `c${i}`,
        ),
      }),
    ],
  ])("%s reads as no list, with a warning", (_, text) => {
    const { seen, warn } = warnings();
    const path =
      text === null
        ? join(tmpdir(), `${crypto.randomUUID()}.json`)
        : fileWith(text);
    expect(readImagePackages(path, warn)).toBeUndefined();
    expect(seen.map(({ message }) => message)).toEqual([
      "worker.image_packages.unread",
    ]);
  });
});

describe("announcing the list with the claim", () => {
  const claimRequest = {
    capabilities: WORKER_CAPABILITIES,
    execution_id: "exec-1",
    execution_generation: 2,
    credential: { kind: "launch_nonce" as const, nonce: crypto.randomUUID() },
  };

  async function claimBody(
    digest: ImagePackagesFile["digest"] | undefined,
  ): Promise<Record<string, unknown>> {
    let sent: Record<string, unknown> = {};
    const client = new HttpWorkerGatewayClient({
      baseUrl: "http://gateway.invalid",
      credential: crypto.randomUUID(),
      requestTimeoutMs: 1_000,
      ...(digest === undefined ? {} : { imagePackagesDigest: digest }),
      fetch: async (_input, init) => {
        sent = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({
            error: {
              code: "NOT_FOUND",
              message: "No session is waiting in this partition",
              retryable: true,
              request_id: "req_1",
              details: null,
            },
          }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        );
      },
    });
    await client.bootstrapClaim(claimRequest).catch(() => {});
    return sent;
  }

  test("a read list's digest goes with the claim", async () => {
    const digest = imagePackagesDigestSchema.parse(
      createHash("sha256").update(crypto.randomUUID()).digest("hex"),
    );
    expect(await claimBody(digest)).toEqual({
      ...claimRequest,
      image_packages: { digest },
    });
  });

  test("without a list the claim goes as it did", async () => {
    expect(await claimBody(undefined)).toEqual(claimRequest);
  });
});

describe("handing the list in", () => {
  const list = {
    digest: imagePackagesDigestSchema.parse(
      createHash("sha256").update(LIST).digest("hex"),
    ),
    text: LIST,
  };
  const claim = (wanted: boolean) =>
    ({
      session_id: crypto.randomUUID(),
      turn_id: null,
      attempt_id: `att_${crypto.randomUUID()}`,
      lease_epoch: 1,
      execution_generation: 2,
      auth_revision: 3,
      ...(wanted ? { image_packages_wanted: true } : {}),
    }) as unknown as BootstrapClaimResponse;

  test("only a claim that asked for it gets the list, under the claim's scope", async () => {
    const sent: ImagePackagesRequest[] = [];
    const send = async (request: ImagePackagesRequest) => {
      sent.push(request);
      return { stored: true };
    };
    const { seen, warn } = warnings();
    await handInImagePackages(send, list, claim(false), warn);
    expect(sent).toEqual([]);

    const asked = claim(true);
    await handInImagePackages(send, list, asked, warn);
    expect(sent).toEqual([
      {
        session_id: asked.session_id,
        turn_id: null,
        attempt_id: asked.attempt_id,
        lease_epoch: 1,
        execution_generation: 2,
        auth_revision: 3,
        digest: list.digest,
        text: LIST,
      },
    ]);
    expect(seen).toEqual([]);
  });

  test("a refusal is a warning, never a failure", async () => {
    const { seen, warn } = warnings();
    await handInImagePackages(
      async () => {
        throw new Error("refused");
      },
      list,
      claim(true),
      warn,
    );
    expect(seen).toEqual([
      {
        message: "worker.image_packages.not_sent",
        fields: { digest: list.digest, reason: "refused" },
      },
    ]);
  });
});
