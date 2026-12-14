import {
  createHash,
  createPublicKey,
  type KeyObject,
  randomBytes,
  sign,
} from "node:crypto";

// The two certificates inspected HTTPS needs, written out as DER: the
// installation's authority and a leaf for one host. ECDSA P-256 with SHA-256
// throughout. By hand because nothing installed makes a certificate and
// node:crypto only reads them; the shapes are fixed, so there is no general
// encoder here.

function lengthOf(size: number): Uint8Array {
  if (size < 0x80) return Uint8Array.of(size);
  const bytes: number[] = [];
  for (let rest = size; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

function tlv(tag: number, ...content: Uint8Array[]): Uint8Array {
  const body = Buffer.concat(content);
  return Buffer.concat([Uint8Array.of(tag), lengthOf(body.byteLength), body]);
}

const ascii = (text: string) => Buffer.from(text, "ascii");
const sequence = (...items: Uint8Array[]) => tlv(0x30, ...items);
const octets = (bytes: Uint8Array) => tlv(0x04, bytes);
const bits = (bytes: Uint8Array, unused = 0) =>
  tlv(0x03, Uint8Array.of(unused), bytes);
const TRUE = tlv(0x01, Uint8Array.of(0xff));

function oid(dotted: string): Uint8Array {
  const [first = 0, second = 0, ...rest] = dotted.split(".").map(Number);
  const bytes = [first * 40 + second];
  for (const arc of rest) {
    const chunk = [arc & 0x7f];
    for (let left = arc >>> 7; left > 0; left >>>= 7) {
      chunk.unshift((left & 0x7f) | 0x80);
    }
    bytes.push(...chunk);
  }
  return tlv(0x06, Uint8Array.from(bytes));
}

/** UTCTime through 2049 and GeneralizedTime after, as RFC 5280 has it. */
function time(at: Date): Uint8Array {
  const digits = at.toISOString().replace(/[-:T]|\.\d+/g, "");
  return at.getUTCFullYear() < 2050
    ? tlv(0x17, ascii(digits.slice(2)))
    : tlv(0x18, ascii(digits));
}

const ECDSA_SHA256 = sequence(oid("1.2.840.10045.4.3.2"));

const name = (commonName: string) =>
  sequence(
    tlv(0x31, sequence(oid("2.5.4.3"), tlv(0x0c, Buffer.from(commonName)))),
  );

const extension = (id: string, critical: boolean, value: Uint8Array) =>
  sequence(oid(id), ...(critical ? [TRUE] : []), octets(value));

const keyIdOf = (spki: Uint8Array) =>
  createHash("sha256").update(spki).digest().subarray(0, 20);

function certificate(input: {
  issuer: string;
  subject: string;
  spki: Uint8Array;
  issuerSpki: Uint8Array;
  signer: KeyObject;
  notBefore: Date;
  notAfter: Date;
  extensions: Uint8Array[];
}): Buffer {
  const serial = randomBytes(16);
  // Positive, and already in its shortest form.
  serial[0] = ((serial[0] ?? 0) & 0x7f) | 0x01;
  const body = sequence(
    tlv(0xa0, tlv(0x02, Uint8Array.of(2))),
    tlv(0x02, serial),
    ECDSA_SHA256,
    name(input.issuer),
    sequence(time(input.notBefore), time(input.notAfter)),
    name(input.subject),
    input.spki,
    tlv(
      0xa3,
      sequence(
        ...input.extensions,
        extension("2.5.29.14", false, octets(keyIdOf(input.spki))),
        extension(
          "2.5.29.35",
          false,
          sequence(tlv(0x80, keyIdOf(input.issuerSpki))),
        ),
      ),
    ),
  );
  return Buffer.from(
    sequence(body, ECDSA_SHA256, bits(sign("sha256", body, input.signer))),
  );
}

/**
 * The DER of a P-256 public key as node writes it, or null for anything
 * else: another curve or algorithm, or bytes that are no public key.
 */
export function p256Spki(der: Uint8Array): Uint8Array | null {
  try {
    const key = createPublicKey({
      key: Buffer.from(der),
      format: "der",
      type: "spki",
    });
    if (
      key.asymmetricKeyType !== "ec" ||
      key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
    ) {
      return null;
    }
    return key.export({ format: "der", type: "spki" });
  } catch {
    return null;
  }
}

/**
 * A self-signed authority. Its path length is 0, so nothing it signs can
 * itself sign a certificate that verifies.
 */
export function egressCaCertificate(input: {
  commonName: string;
  publicKey: KeyObject;
  privateKey: KeyObject;
  notBefore: Date;
  notAfter: Date;
}): Buffer {
  const spki = input.publicKey.export({ format: "der", type: "spki" });
  return certificate({
    issuer: input.commonName,
    subject: input.commonName,
    spki,
    issuerSpki: spki,
    signer: input.privateKey,
    notBefore: input.notBefore,
    notAfter: input.notAfter,
    extensions: [
      // CA, path length 0.
      extension("2.5.29.19", true, sequence(TRUE, tlv(0x02, Uint8Array.of(0)))),
      // keyCertSign, cRLSign.
      extension("2.5.29.15", true, bits(Uint8Array.of(0x06), 1)),
    ],
  });
}

/**
 * A server certificate for exactly `host`, over a public key the asker made:
 * no wildcard, no second name, not an authority.
 */
export function egressLeafCertificate(input: {
  host: string;
  /** A P-256 public key's DER (`p256Spki`). */
  subjectSpki: Uint8Array;
  issuerCommonName: string;
  issuerSpki: Uint8Array;
  signer: KeyObject;
  notBefore: Date;
  notAfter: Date;
}): Buffer {
  return certificate({
    issuer: input.issuerCommonName,
    subject: input.host,
    spki: input.subjectSpki,
    issuerSpki: input.issuerSpki,
    signer: input.signer,
    notBefore: input.notBefore,
    notAfter: input.notAfter,
    extensions: [
      extension("2.5.29.19", true, sequence()),
      // digitalSignature.
      extension("2.5.29.15", true, bits(Uint8Array.of(0x80), 7)),
      // serverAuth.
      extension("2.5.29.37", false, sequence(oid("1.3.6.1.5.5.7.3.1"))),
      extension("2.5.29.17", false, sequence(tlv(0x82, ascii(input.host)))),
    ],
  });
}
