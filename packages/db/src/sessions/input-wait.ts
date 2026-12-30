import {
  type InputWait,
  PENDING_REQUEST_KIND_VALUES,
} from "@werft-ai/contracts";

export type InputWaitRow = {
  sessionId: string;
  requestId: string;
  kind: string;
  createdAt: Date;
  parkAt: Date | null;
  parkedAt: Date | null;
  expiresAt: Date;
};

export function inputWaitOf(
  state: InputWait["state"],
  rows: InputWaitRow[],
): InputWait {
  const earliest = (dates: Date[]) =>
    dates.reduce((a, b) => (b < a ? b : a)).toISOString();
  const parkAts = rows.flatMap((row) => row.parkAt ?? []);
  return {
    state,
    since: earliest(rows.map((row) => row.createdAt)),
    kinds: PENDING_REQUEST_KIND_VALUES.filter((kind) =>
      rows.some((row) => row.kind === kind),
    ),
    request_ids: rows.map((row) => row.requestId),
    park_at: parkAts.length === 0 ? null : earliest(parkAts),
    expires_at: earliest(rows.map((row) => row.expiresAt)),
  };
}
