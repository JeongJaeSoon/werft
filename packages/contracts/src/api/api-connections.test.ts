import { expect, test } from "bun:test";
import { createApiConnectionRequestSchema } from "./api-connections.ts";

test("a connection names no header the proxy writes or strips itself", () => {
  const takes = (param_name: string) =>
    createApiConnectionRequestSchema.safeParse({
      name: "demo",
      hosts: [{ host: "api.example.invalid" }],
      fields: [
        {
          field_no: 1,
          env_name: "DEMO_TOKEN",
          placement: "header",
          param_name,
        },
      ],
    }).success;
  for (const name of [
    "accept-encoding",
    "connection",
    "content-length",
    "host",
    "keep-alive",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
  ]) {
    expect([name, takes(name)]).toEqual([name, false]);
  }
  // A name that only contains one of them is a header like any other.
  for (const name of ["x-api-key", "x-forwarded-host", "trailer-id"]) {
    expect([name, takes(name)]).toEqual([name, true]);
  }
});
