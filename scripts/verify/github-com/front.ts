import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { copyFileSync, writeFileSync } from "node:fs";
import { egressCaCertificate, egressLeafCertificate } from "@werft-ai/platform";

// api.github.com and github.com for one disposable stack: https in front of
// fake-git, under certificates of an authority made at each start. Every
// request is logged as GitHub would see it, with what its Authorization is
// (an App token and what it may do, or not one of ours) and never its value.
const FAKE = "http://fake-git:3000";
const CERTS = "/certs";
const DAY_MS = 24 * 60 * 60 * 1000;
const life = {
  notBefore: new Date(Date.now() - DAY_MS),
  notAfter: new Date(Date.now() + 30 * DAY_MS),
};
const pem = (der: Uint8Array) =>
  `-----BEGIN CERTIFICATE-----\n${Buffer.from(der).toString("base64")}\n-----END CERTIFICATE-----\n`;

const authority = generateKeyPairSync("ec", { namedCurve: "P-256" });
const commonName = "Disposable github.com";
const ca = egressCaCertificate({ commonName, ...authority, ...life });
const issuerSpki = new X509Certificate(ca).publicKey.export({
  format: "der",
  type: "spki",
});
// What git and Bun read in the api and the proxy, whose /etc/ssl/certs this is.
writeFileSync(`${CERTS}/github-com.pem`, pem(ca));
copyFileSync(`${CERTS}/github-com.pem`, `${CERTS}/ca-certificates.crt`);

const tls = ["api.github.com", "github.com"].map((host) => {
  const own = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    serverName: host,
    key: own.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    cert: pem(
      egressLeafCertificate({
        host,
        subjectSpki: own.publicKey.export({ format: "der", type: "spki" }),
        issuerCommonName: commonName,
        issuerSpki,
        signer: authority.privateKey,
        ...life,
      }),
    ),
  };
});

const issued = new Map<string, unknown>();
function identityOf(authorization: string | null): unknown {
  if (authorization === null) return "none";
  const [scheme = "", value = ""] = authorization.split(" ");
  const token =
    scheme.toLowerCase() === "basic"
      ? Buffer.from(value, "base64").toString().split(":").at(-1)
      : value;
  return issued.get(token ?? "") ?? "not an issued App token";
}

/** A branch named `protected` has a rule: a merge into it needs a review. */
async function ruleRefusal(request: Request, url: URL) {
  const pull = /^(\/repos\/[^/]+\/[^/]+\/pulls\/\d+)\/merge-async$/.exec(
    url.pathname,
  )?.[1];
  if (request.method !== "PUT" || pull === undefined) return null;
  const read = await fetch(`${FAKE}${pull}`, {
    headers: { authorization: request.headers.get("authorization") ?? "" },
  });
  if (!read.ok) return null;
  const { base } = (await read.json()) as { base: { ref: string } };
  return base.ref === "protected"
    ? Response.json(
        {
          message:
            "At least 1 approving review is required by reviewers with write access.",
        },
        { status: 405 },
      )
    : null;
}

Bun.serve({
  hostname: "0.0.0.0",
  port: 443,
  idleTimeout: 0,
  maxRequestBodySize: Number.MAX_SAFE_INTEGER,
  tls,
  async fetch(request) {
    const url = new URL(request.url);
    const answer =
      (await ruleRefusal(request, url)) ??
      (await fetch(`${FAKE}${url.pathname}${url.search}`, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: "manual",
        decompress: false,
      }));
    const identity = identityOf(request.headers.get("authorization"));
    console.log(
      JSON.stringify({
        host: url.hostname,
        method: request.method,
        path: `${url.pathname}${url.search}`,
        identity,
        status: answer.status,
      }),
    );
    if (url.pathname.endsWith("/access_tokens") && answer.status === 201) {
      const { token, permissions, repositories } = await answer.clone().json();
      issued.set(token, {
        permissions,
        repositories: repositories?.map((one: { name: string }) => one.name),
      });
    }
    return answer;
  },
});
