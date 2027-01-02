import { expect, test } from "bun:test";
import { createApiConnectionRequestSchema } from "./api-connections.ts";

test("a connection's host is a full name, as the console asks for it", () => {
  const takes = (host: string) =>
    createApiConnectionRequestSchema.shape.hosts.safeParse([{ host }]).success;
  for (const host of ["api.example.invalid", "10.0.0.1", "a-b.example"])
    expect([host, takes(host)]).toEqual([host, true]);
  for (const host of ["example", "a..b", "a.-b.c", "a-.b", "a.b.", " "])
    expect([host, takes(host)]).toEqual([host, false]);
});

test("[보안] of a connection's address given whole only the host and port go on, and a refusal repeats none of it", () => {
  const word = crypto.randomUUID();
  const login = ["someone", word].join(":");
  const given = (host: string, port?: number) =>
    createApiConnectionRequestSchema.shape.hosts.safeParse([
      port === undefined ? { host } : { host, port },
    ]);
  const whole = `https://${login}@API.example.invalid:8443/v1?key=${word}#${word}`;
  const host = "api.example.invalid";
  expect(given(whole).data).toEqual([{ host, port: 8443 }]);
  expect(given(whole, 8443).data).toEqual([{ host, port: 8443 }]);
  expect(given(`https://${host}/`).data).toEqual([{ host }]);
  expect(given(host, 8443).data).toEqual([{ host, port: 8443 }]);
  for (const refused of [given(whole, 443), given(`https://${login}/@x`)]) {
    expect(refused.success).toBe(false);
    expect(JSON.stringify(refused.error?.issues)).not.toContain(word);
  }
});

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
