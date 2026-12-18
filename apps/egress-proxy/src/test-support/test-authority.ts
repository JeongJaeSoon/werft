/**
 * A certificate authority made for one test run, in memory: what stands in
 * for the installation's egress authority, or for a public root an upstream's
 * certificate chains to. Nothing of it is written anywhere.
 */
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { egressCaCertificate, egressLeafCertificate } from "@werft-ai/platform";

export const pemOf = (der: Uint8Array): string =>
  `-----BEGIN CERTIFICATE-----\n${Buffer.from(der).toString("base64")}\n-----END CERTIFICATE-----\n`;

const HOUR_MS = 60 * 60 * 1000;

export function testAuthority(commonName: string) {
  const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const made = Date.now();
  const der = egressCaCertificate({
    commonName,
    publicKey: pair.publicKey,
    privateKey: pair.privateKey,
    notBefore: new Date(made - HOUR_MS),
    notAfter: new Date(made + 24 * HOUR_MS),
  });
  const issuerSpki = new X509Certificate(der).publicKey.export({
    format: "der",
    type: "spki",
  });
  /** A leaf for `host` over the asker's public key (DER), as `/leaf` signs. */
  const sign = (
    host: string,
    subjectSpki: Uint8Array,
    life: { notBefore?: Date; notAfter?: Date } = {},
  ): Buffer =>
    egressLeafCertificate({
      host,
      subjectSpki,
      issuerCommonName: commonName,
      issuerSpki,
      signer: pair.privateKey,
      notBefore: life.notBefore ?? new Date(Date.now() - HOUR_MS),
      notAfter: life.notAfter ?? new Date(Date.now() + 24 * HOUR_MS),
    });
  return {
    commonName,
    pem: pemOf(der),
    sign,
    /** A server's own key pair and its certificate for `host`, both PEM. */
    server(host: string): { key: string; cert: string; der: Buffer } {
      const own = generateKeyPairSync("ec", { namedCurve: "P-256" });
      const leaf = sign(
        host,
        own.publicKey.export({ format: "der", type: "spki" }),
      );
      return {
        key: own.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
        cert: pemOf(leaf),
        der: leaf,
      };
    },
  };
}

export type TestAuthority = ReturnType<typeof testAuthority>;
