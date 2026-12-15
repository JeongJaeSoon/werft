import { describe, expect, test } from "bun:test";
import {
  type ImagePackageList,
  imagePackageListSchema,
  imagePackagesDigestSchema,
} from "@werft-ai/contracts";
import {
  type ImagePackagesReadService,
  SessionServiceError,
} from "@werft-ai/platform";
import { errorOf } from "../../../testing/api-error.ts";
import { recordRouteErrors } from "../../route-error-coverage.ts";
import { bearerFor } from "../../test-support/bearer.ts";
import { registerImagePackageRoutes } from "./image-packages.ts";

const createApiApp = recordRouteErrors("routes/workers/image-packages.test.ts");

const WORKSPACE = crypto.randomUUID();
const path = "/v1/workspace/image-packages";

const LIST: ImagePackageList = {
  items: [
    {
      digest: imagePackagesDigestSchema.parse(
        new Bun.CryptoHasher("sha256")
          .update(crypto.randomUUID())
          .digest("hex"),
      ),
      reported_at: "2026-12-15T09:00:00.000Z",
      packages: {
        python: { pypdf: "6.1.3" },
        system: { "poppler-utils": "25.03.0-5" },
        commands: ["pdftotext"],
      },
    },
  ],
};

const get = (list: ImagePackagesReadService["list"]) =>
  createApiApp({
    registerRoutes: (router) => registerImagePackageRoutes(router, { list }),
  }).request(path, { headers: { Authorization: bearerFor(WORKSPACE) } });

describe("GET /v1/workspace/image-packages", () => {
  test("answers the lists the service read", async () => {
    const response = await get(async () => LIST);
    expect(response.status).toBe(200);
    expect(imagePackageListSchema.parse(await response.json())).toEqual(LIST);
  });

  test("answers an empty list before any was handed in", async () => {
    const response = await get(async () => ({ items: [] }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [] });
  });

  test("a refusal is 403 and an outage 503", async () => {
    const refused = await get(async () => {
      throw new SessionServiceError("FORBIDDEN", "no");
    });
    expect(refused.status).toBe(403);
    expect((await errorOf(refused)).code).toBe("FORBIDDEN");
    const down = await get(() =>
      Promise.reject(
        Object.assign(new Error("connection refused"), {
          code: "ECONNREFUSED",
        }),
      ),
    );
    expect(down.status).toBe(503);
  });
});
