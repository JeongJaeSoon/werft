import { describe, expect, test } from "bun:test";
import {
  generateKeyPairSync,
  type KeyObject,
  X509Certificate,
} from "node:crypto";
import { connect, createServer } from "node:tls";
import {
  egressCaCertificate,
  egressLeafCertificate,
  p256Spki,
} from "./egress-ca-x509.ts";

// The certificates are read back with node:crypto, which did not write them.

const HOUR_MS = 60 * 60 * 1000;
const AT = new Date("2026-12-14T09:00:00.000Z");
const CA_NAME = "Werft egress CA test";

const pair = () => generateKeyPairSync("ec", { namedCurve: "P-256" });
const spkiOf = (key: KeyObject) => key.export({ format: "der", type: "spki" });

function authority(notBefore = AT, hours = 24) {
  const keys = pair();
  const der = egressCaCertificate({
    commonName: CA_NAME,
    publicKey: keys.publicKey,
    privateKey: keys.privateKey,
    notBefore,
    notAfter: new Date(notBefore.getTime() + hours * HOUR_MS),
  });
  return { keys, der, x509: new X509Certificate(der) };
}

function leaf(
  ca: ReturnType<typeof authority>,
  host: string,
  subject: KeyObject,
  notBefore = AT,
) {
  return egressLeafCertificate({
    host,
    subjectSpki: spkiOf(subject),
    issuerCommonName: CA_NAME,
    issuerSpki: spkiOf(ca.keys.publicKey),
    signer: ca.keys.privateKey,
    notBefore,
    notAfter: new Date(notBefore.getTime() + 24 * HOUR_MS),
  });
}

describe("the authority's certificate", () => {
  test("is self-signed, an authority, and holds the given validity", () => {
    const { keys, x509 } = authority(AT, 48);
    expect(x509.ca).toBe(true);
    expect(x509.subject).toBe(`CN=${CA_NAME}`);
    expect(x509.issuer).toBe(x509.subject);
    expect(x509.verify(keys.publicKey)).toBe(true);
    expect(new Date(x509.validFrom).toISOString()).toBe(AT.toISOString());
    expect(new Date(x509.validTo).toISOString()).toBe(
      new Date(AT.getTime() + 48 * HOUR_MS).toISOString(),
    );
  });

  test("[보안] its path length is 0 and critical: what it signs cannot sign in turn", () => {
    // basicConstraints, critical, { cA TRUE, pathLenConstraint 0 }.
    const extension = Uint8Array.of(
      ...[0x30, 0x12, 0x06, 0x03, 0x55, 0x1d, 0x13, 0x01, 0x01, 0xff],
      ...[0x04, 0x08, 0x30, 0x06, 0x01, 0x01, 0xff, 0x02, 0x01, 0x00],
    );
    expect(Buffer.from(authority().der).includes(extension)).toBe(true);
  });

  test("a validity past 2049 is written as a time node reads back", () => {
    const from = new Date("2049-06-01T00:00:00.000Z");
    const { x509 } = authority(from, 24 * 365);
    expect(new Date(x509.validFrom).toISOString()).toBe(from.toISOString());
    expect(new Date(x509.validTo).getUTCFullYear()).toBe(2050);
  });
});

describe("a leaf", () => {
  test("[보안] names exactly the host asked for, is no authority, and carries the asker's key", () => {
    const ca = authority();
    const asker = pair();
    const x509 = new X509Certificate(
      leaf(ca, "api.example.com", asker.publicKey),
    );
    expect(x509.subjectAltName).toBe("DNS:api.example.com");
    expect(x509.checkHost("api.example.com")).toBe("api.example.com");
    expect(x509.checkHost("other.example.com")).toBeUndefined();
    expect(x509.checkHost("sub.api.example.com")).toBeUndefined();
    expect(x509.ca).toBe(false);
    expect(x509.keyUsage).toEqual(["1.3.6.1.5.5.7.3.1"]);
    expect(Buffer.from(spkiOf(x509.publicKey))).toEqual(
      Buffer.from(spkiOf(asker.publicKey)),
    );
    expect(x509.checkIssued(ca.x509)).toBe(true);
    expect(x509.verify(ca.keys.publicKey)).toBe(true);
    expect(x509.verify(pair().publicKey)).toBe(false);
  });

  test("two leaves for one host have different serial numbers", () => {
    const ca = authority();
    const asker = pair();
    const serials = [0, 1].map(
      () =>
        new X509Certificate(leaf(ca, "api.example.com", asker.publicKey))
          .serialNumber,
    );
    expect(serials[0]).not.toBe(serials[1]);
  });

  test("a TLS client that trusts only the authority accepts the leaf for its host and no other name", async () => {
    const now = new Date(Date.now() - 60_000);
    const ca = authority(now);
    const server = pair();
    const tlsServer = createServer({
      key: server.privateKey.export({ format: "pem", type: "pkcs8" }),
      cert: new X509Certificate(
        leaf(ca, "api.example.com", server.publicKey, now),
      ).toString(),
    });
    tlsServer.on("secureConnection", (socket) => socket.end());
    await new Promise<void>((resolve) => tlsServer.listen(0, resolve));
    const { port } = tlsServer.address() as { port: number };
    const handshake = (servername: string) =>
      new Promise<string>((resolve) => {
        const socket = connect(
          { port, host: "127.0.0.1", servername, ca: [ca.x509.toString()] },
          () => {
            resolve("trusted");
            socket.destroy();
          },
        );
        socket.on("error", (error: Error & { code?: string }) =>
          resolve(error.code ?? error.message),
        );
      });
    try {
      expect(await handshake("api.example.com")).toBe("trusted");
      expect(await handshake("other.example.com")).toBe(
        "ERR_TLS_CERT_ALTNAME_INVALID",
      );
    } finally {
      tlsServer.close();
    }
  });
});

describe("p256Spki", () => {
  test("a P-256 public key comes back as it was written", () => {
    const der = spkiOf(pair().publicKey);
    expect(Buffer.from(p256Spki(der) ?? [])).toEqual(Buffer.from(der));
  });

  test("another curve, another algorithm and bytes that are no key are null", () => {
    const p384 = generateKeyPairSync("ec", { namedCurve: "P-384" });
    const ed = generateKeyPairSync("ed25519");
    expect(p256Spki(spkiOf(p384.publicKey))).toBeNull();
    expect(p256Spki(spkiOf(ed.publicKey))).toBeNull();
    expect(p256Spki(Uint8Array.of(1, 2, 3))).toBeNull();
    expect(p256Spki(new Uint8Array(0))).toBeNull();
  });
});
