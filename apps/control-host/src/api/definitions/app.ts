import {
  apiRootResponseSchema,
  healthResponseSchema,
  readyResponseSchema,
} from "@werft-ai/contracts";
import { z } from "zod";
import { defineApi, named } from "./define.ts";
import { OPENAPI_VERSION } from "./shared.ts";

const openApiDocumentResponseSchema = z.looseObject({
  openapi: z.literal("3.1.0"),
});

export const appApi = defineApi({
  getHealth: {
    method: "get",
    path: "/healthz",
    tag: "Health",
    summary: "Process liveness",
    description:
      "Answers 200 while the process serves HTTP; it checks nothing else, not even the database. Use it as a liveness probe, and `/readyz` to decide whether to send traffic.",
    success: {
      status: 200,
      schema: healthResponseSchema,
      description: "The process is up.",
      example: { status: "ok" },
    },
    errors: [],
  },
  getReady: {
    method: "get",
    path: "/readyz",
    tag: "Health",
    summary: "DB, schema and config readiness",
    description:
      "Runs the readiness checks in order and stops at the first failure: `database` (the database answers), `schema` (the applied migrations include every migration of this build) and `config` (required settings and limits are valid). Use it as a readiness probe: a 503 means do not route traffic here. The execution backend is not checked. From the moment the process starts shutting down it answers 503 too. A ready answer may carry `detail`, facts an operator should know that do not make the instance unready; a key appears only while it applies. `checkpoints_forgotten_on_boot` is the number of sessions whose checkpoints a start gave up on an emptied object store (`CHECKPOINT_OBJECTS_LOST=forget`, test installations only), until an owner closes the notice. As it starts, the API answers 503 (`config`) until it can judge outbound requests, 20 seconds at most; one that is ready without that says in `authorization_pending` what they wait on: `installation_hosts` (the installation's own addresses) or `object_store` (where the object store is).",
    success: {
      status: 200,
      schema: readyResponseSchema,
      description: "Every check passed.",
      example: {
        status: "ready",
        checks: { database: "ok", schema: "ok", config: "ok" },
      },
    },
    errors: [503],
    errorCodes: { 503: ["NOT_READY"] },
  },
  getOpenApiDocument: {
    method: "get",
    path: "/v1/openapi.json",
    tag: "Health",
    summary: "Generated OpenAPI document",
    description: "This document as JSON.",
    auth: "public",
    success: {
      status: 200,
      schema: named("OpenApiDocument", openApiDocumentResponseSchema),
      description: "The OpenAPI 3.1 document.",
      example: {
        openapi: "3.1.0",
        info: { title: "Werft API", version: OPENAPI_VERSION },
      },
    },
    errors: [],
  },
  getApiRoot: {
    method: "get",
    path: "/v1",
    tag: "Auth",
    summary: "Check a credential and return its owner",
    description:
      "Checks a credential: answers 200 with the owner it authenticates as, or 401. It changes nothing; use it to test an API key before other calls.",
    scope: "read",
    success: {
      status: 200,
      schema: apiRootResponseSchema,
      description: "The credential is valid.",
      example: {
        status: "ok",
        owner_id: "7b0e5c1e-2f4a-4d7e-9a51-3c6f0b8d2e14",
      },
    },
    errors: [401, 503],
  },
});
