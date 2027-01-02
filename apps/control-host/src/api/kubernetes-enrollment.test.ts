import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONVERSATION_RUNTIME_ENROLL_AUDIENCE } from "@werft-ai/contracts";
import {
  mintServiceAccountToken as mint,
  TEST_CLUSTER_IDENTITY as own,
  tokenPart as part,
  runtimePodClaims,
  clusterSigner as signer,
} from "../testing/kubernetes-tokens.ts";
import {
  accountOf,
  createKubernetesEnrollment,
  kubernetesEnrollmentFromServiceAccount,
  type SigningKey,
  RUNTIME_SEAT as seat,
  verifyServiceAccountToken,
} from "./kubernetes-enrollment.ts";

const NOW = new Date("2026-12-16T09:00:00.000Z");
const seconds = (date: Date) => Math.floor(date.getTime() / 1_000);
const podUid = crypto.randomUUID();
const POD = { name: "werft-conversation-runtime-7c9d-x2k4q", uid: podUid };

/** A runtime Pod's enrolment token as the kubelet makes it, with `change` on top. */
const runtimeClaims = (change: Record<string, unknown> = {}) =>
  runtimePodClaims(NOW, POD, change);

const kubernetes = (change: Record<string, unknown>) => ({
  "kubernetes.io": {
    ...(runtimeClaims()["kubernetes.io"] as Record<string, unknown>),
    ...change,
  },
});

describe("a conversation runtime's service account token", () => {
  const cluster = signer();
  const verdict = (token: string, keys: SigningKey[] = [cluster.jwk]) =>
    verifyServiceAccountToken({ token, keys, own, seat, now: NOW });

  test("enrols the Pod it names, as its seat", () => {
    expect(verdict(mint(cluster, runtimeClaims()))).toEqual({
      ok: true,
      seat: "werft-conversation-runtime-7c9d-x2k4q",
      podUid,
    });
  });

  test("is checked the same under an ECDSA cluster key", () => {
    const ec = signer("ec");
    expect(
      verifyServiceAccountToken({
        token: mint(ec, runtimeClaims()),
        keys: [ec.jwk],
        own,
        seat,
        now: NOW,
      }),
    ).toMatchObject({ ok: true, podUid });
  });

  test("B17 made out to anything but enrolment enrols nothing", () => {
    for (const aud of [
      ["https://kubernetes.default.svc.cluster.local"],
      [CONVERSATION_RUNTIME_ENROLL_AUDIENCE, "another-audience"],
      "another-audience",
      [],
      undefined,
    ]) {
      expect(verdict(mint(cluster, runtimeClaims({ aud })))).toEqual({
        ok: false,
        reason: "audience",
      });
    }
  });

  test("B18 of another service account enrols nothing: a session worker's is none", () => {
    for (const name of ["werft-worker", "werft-api", "conversation-runtime"]) {
      expect(
        verdict(
          mint(
            cluster,
            runtimeClaims(kubernetes({ serviceaccount: { name } })),
          ),
        ),
      ).toEqual({ ok: false, reason: "account" });
    }
  });

  test("B18 of the same account in another namespace enrols nothing", () => {
    expect(
      verdict(mint(cluster, runtimeClaims(kubernetes({ namespace: "other" })))),
    ).toEqual({ ok: false, reason: "account" });
  });

  test("B19 that has run out enrols nothing, at its last second too", () => {
    for (const exp of [seconds(NOW), seconds(NOW) - 1, undefined, "never"]) {
      expect(verdict(mint(cluster, runtimeClaims({ exp })))).toEqual({
        ok: false,
        reason: "expired",
      });
    }
    expect(
      verdict(mint(cluster, runtimeClaims({ exp: seconds(NOW) + 1 }))),
    ).toMatchObject({ ok: true });
  });

  test("B19 signed by another key, or changed after it was signed, enrols nothing", () => {
    const stranger = signer();
    // Another key under the cluster key's id.
    expect(
      verdict(mint({ ...stranger, kid: cluster.kid }, runtimeClaims())),
    ).toEqual({ ok: false, reason: "signature" });
    // The cluster's signature over other claims.
    const [head, , signature] = mint(cluster, runtimeClaims()).split(".");
    const forged = `${head}.${part(
      runtimeClaims(kubernetes({ pod: { name: "another-pod", uid: podUid } })),
    )}.${signature}`;
    expect(verdict(forged)).toEqual({ ok: false, reason: "signature" });
    // No signature at all, and an algorithm that asks for none.
    expect(verdict(`${head}.${part(runtimeClaims())}.`)).toEqual({
      ok: false,
      reason: "credential",
    });
    const unsigned = `${part({ alg: "none", kid: cluster.kid })}.${part(runtimeClaims())}.AAAA`;
    expect(verdict(unsigned)).toEqual({ ok: false, reason: "signature" });
    // A key id the cluster does not have.
    expect(verdict(mint(stranger, runtimeClaims()))).toBe("unknown_key");
  });

  test("B19 that names no Pod enrols nothing", () => {
    for (const pod of [
      undefined,
      {},
      { name: "werft-conversation-runtime-0" },
      { name: "", uid: podUid },
      { name: "werft-conversation-runtime-0", uid: "not-a-uid" },
    ]) {
      expect(
        verdict(mint(cluster, runtimeClaims(kubernetes({ pod })))),
      ).toEqual({ ok: false, reason: "pod" });
    }
  });

  test("of another issuer enrols nothing", () => {
    expect(
      verdict(
        mint(cluster, runtimeClaims({ iss: "https://kubernetes.default.svc" })),
      ),
    ).toEqual({ ok: false, reason: "issuer" });
  });

  test("that is no token of the cluster's at all enrols nothing", () => {
    for (const token of [
      "",
      "wrt_not-a-service-account-token",
      `wsc_${crypto.randomUUID()}`,
      "a.b.c",
      `${part([])}.${part({})}.AAAA`,
      `${mint(cluster, runtimeClaims())}.extra`,
    ]) {
      expect(verdict(token)).toEqual({ ok: false, reason: "credential" });
    }
  });

  test("is refused when the API's own account does not name the runtime's", () => {
    expect(accountOf("werft-api", "conversation-runtime")).toBe(
      "werft-conversation-runtime",
    );
    expect(accountOf("release-api", "worker")).toBe("release-worker");
    expect(accountOf("default", "worker")).toBeNull();
    expect(
      verifyServiceAccountToken({
        token: mint(cluster, runtimeClaims()),
        keys: [cluster.jwk],
        seat,
        own: { ...own, account: "default" },
        now: NOW,
      }),
    ).toEqual({ ok: false, reason: "account" });
  });
});

describe("the cluster's signing keys", () => {
  test("are read once and kept; a key id not among them has them read again", async () => {
    const first = signer();
    const rotated = signer();
    let keys = [first.jwk];
    let reads = 0;
    let clock = NOW.getTime();
    const check = createKubernetesEnrollment({
      own,
      readKeys: async () => {
        reads += 1;
        return keys;
      },
      now: () => new Date(clock),
    });

    expect(await check(mint(first, runtimeClaims()))).toMatchObject({
      ok: true,
    });
    expect(await check(mint(first, runtimeClaims()))).toMatchObject({
      ok: true,
    });
    expect(reads).toBe(1);

    // The cluster turned its key over: the first unknown id is not read
    // for within ten seconds of the last read, the next is.
    keys = [first.jwk, rotated.jwk];
    expect(await check(mint(rotated, runtimeClaims()))).toEqual({
      ok: false,
      reason: "signature",
    });
    expect(reads).toBe(1);
    clock += 10_000;
    expect(
      await check(mint(rotated, runtimeClaims({ exp: seconds(NOW) + 600 }))),
    ).toMatchObject({ ok: true });
    expect(reads).toBe(2);

    // An id no key has is refused after the one read it may cause.
    clock += 10_000;
    expect(await check(mint(signer(), runtimeClaims()))).toEqual({
      ok: false,
      reason: "signature",
    });
    expect(reads).toBe(3);
  });

  test("that cannot be read give no verdict, and are read again at the next token", async () => {
    const cluster = signer();
    let answer: SigningKey[] | { unavailable: string } = {
      unavailable: "status 403",
    };
    const check = createKubernetesEnrollment({
      own,
      readKeys: async () => answer,
      now: () => NOW,
    });
    expect(await check(mint(cluster, runtimeClaims()))).toEqual({
      unavailable: "status 403",
    });
    answer = [cluster.jwk];
    expect(await check(mint(cluster, runtimeClaims()))).toMatchObject({
      ok: true,
    });
  });
});

describe("the API's own service account", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
  });
  // A service account directory as the kubelet mounts it, holding `files`.
  const mounted = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmpdir(), "service-account-"));
    dirs.push(dir);
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, name), text);
    }
    return dir;
  };
  const ownClaims = (change: Record<string, unknown> = {}) => ({
    iss: own.issuer,
    "kubernetes.io": {
      namespace: own.namespace,
      serviceaccount: { name: own.account },
    },
    ...change,
  });

  test("mounted whole, opens the Pods' door without waiting on the cluster", () => {
    const dir = mounted({
      token: `${mint(signer(), ownClaims())}\n`,
      "ca.crt": "the cluster's CA",
    });
    expect(typeof kubernetesEnrollmentFromServiceAccount(dir)).toBe("function");
  });

  test("not mounted, or not saying who the API is, opens none", () => {
    const token = mint(signer(), ownClaims());
    expect(
      [
        join(mounted({}), "not-mounted"),
        mounted({ token }),
        mounted({ "ca.crt": "the cluster's CA" }),
        mounted({ token: "no token at all", "ca.crt": "the cluster's CA" }),
        mounted({
          token: mint(signer(), ownClaims({ iss: undefined })),
          "ca.crt": "the cluster's CA",
        }),
        mounted({
          token: mint(signer(), ownClaims({ "kubernetes.io": {} })),
          "ca.crt": "the cluster's CA",
        }),
      ].map((dir) => kubernetesEnrollmentFromServiceAccount(dir)),
    ).toEqual([null, null, null, null, null, null]);
  });
});
