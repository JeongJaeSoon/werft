// Reads an OTLP metrics body back the way a receiver does, from the bytes and
// the published field numbers, so a test does not check the encoder against
// itself. Test code only.

type Field = { no: number; value: bigint | Uint8Array };

function fieldsOf(bytes: Uint8Array): Field[] {
  const fields: Field[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const byte = view.getUint8(at++);
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
  };
  while (at < bytes.byteLength) {
    const tag = varint();
    const no = Number(tag >> 3n);
    switch (Number(tag & 7n)) {
      case 0:
        fields.push({ no, value: varint() });
        break;
      case 1:
        fields.push({ no, value: view.getBigUint64(at, true) });
        at += 8;
        break;
      case 2: {
        const length = Number(varint());
        fields.push({ no, value: bytes.subarray(at, at + length) });
        at += length;
        break;
      }
      default:
        throw new Error(`Unexpected wire type in tag ${tag}`);
    }
  }
  return fields;
}

const all = (bytes: Uint8Array, no: number) =>
  fieldsOf(bytes)
    .filter((field) => field.no === no)
    .map(({ value }) => value as Uint8Array);
const one = (bytes: Uint8Array, no: number) => all(bytes, no)[0];
const number = (bytes: Uint8Array, no: number) =>
  Number(fieldsOf(bytes).find((field) => field.no === no)?.value ?? 0);
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

function doubleOf(bits: number | bigint): number {
  const view = new DataView(new ArrayBuffer(8));
  view.setBigUint64(0, BigInt(bits));
  return view.getFloat64(0);
}
const double = (bytes: Uint8Array, no: number) =>
  doubleOf(
    (fieldsOf(bytes).find((field) => field.no === no)?.value as bigint) ?? 0n,
  );
const packed = (bytes: Uint8Array | undefined) => {
  const values: bigint[] = [];
  if (bytes === undefined) return values;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at < bytes.byteLength; at += 8) {
    values.push(view.getBigUint64(at, true));
  }
  return values;
};

/** String attributes only, which is all a metric of Werft's has. */
const attributesOf = (bytes: Uint8Array, no: number) =>
  Object.fromEntries(
    all(bytes, no).map((pair) => [
      text(one(pair, 1)),
      text(one(one(pair, 2) ?? new Uint8Array(), 1)),
    ]),
  );

const TEMPORALITY = ["unspecified", "delta", "cumulative"] as const;

export type DecodedMetric = {
  name: string;
  unit: string;
  kind: "gauge" | "sum" | "histogram";
  temporality?: (typeof TEMPORALITY)[number];
  monotonic?: boolean;
  points: {
    attributes: Record<string, string>;
    startMs: number;
    atMs: number;
    value?: number;
    counts?: number[];
    bounds?: number[];
    sum?: number;
    count?: number;
  }[];
};

const ms = (bytes: Uint8Array, no: number) =>
  Number(
    ((fieldsOf(bytes).find((field) => field.no === no)?.value as bigint) ??
      0n) / 1_000_000n,
  );

const KINDS = [
  [5, "gauge"],
  [7, "sum"],
  [9, "histogram"],
] as const;

export function decodeMetrics(body: Uint8Array): {
  resource: Record<string, string>;
  metrics: DecodedMetric[];
} {
  const resourceMetrics = one(body, 1) ?? new Uint8Array();
  const metrics = all(resourceMetrics, 2)
    .flatMap((scope) => all(scope, 2))
    .map((metric): DecodedMetric => {
      const [, kind, data] = KINDS.flatMap(([no, name]) => {
        const found = one(metric, no);
        return found === undefined ? [] : [[no, name, found] as const];
      })[0] ?? [0, "gauge" as const, new Uint8Array()];
      return {
        name: text(one(metric, 1)),
        unit: text(one(metric, 3)),
        kind,
        ...(kind === "gauge"
          ? {}
          : { temporality: TEMPORALITY[number(data, 2)] ?? "unspecified" }),
        ...(kind === "sum" ? { monotonic: number(data, 3) === 1 } : {}),
        points: all(data, 1).map((point) => ({
          attributes: attributesOf(point, kind === "histogram" ? 9 : 7),
          startMs: ms(point, 2),
          atMs: ms(point, 3),
          ...(kind === "histogram"
            ? {
                count: number(point, 4),
                sum: double(point, 5),
                counts: packed(one(point, 6)).map(Number),
                bounds: packed(one(point, 7)).map(doubleOf),
              }
            : { value: double(point, 4) }),
        })),
      };
    });
  return {
    resource: attributesOf(one(resourceMetrics, 1) ?? new Uint8Array(), 1),
    metrics,
  };
}
