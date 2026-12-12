import { SessionServiceError } from "./service-errors.ts";

// A version is a plain integer, or a strong entity tag that quotes one.
// A weak tag never matches under If-Match's strong comparison.
function versionOf(header: string): number {
  const match = /^(?:"(\d{1,15})"|(\d{1,15}))$/.exec(header.trim());
  const digits = match?.[1] ?? match?.[2];
  if (!digits) {
    throw new SessionServiceError(
      "BAD_REQUEST",
      "If-Match must be a version number",
    );
  }
  return Number(digits);
}

/** The version a write was read at. */
export function ifMatchOf(ifMatch: string | undefined): number {
  if (ifMatch === undefined) {
    throw new SessionServiceError(
      "PRECONDITION_REQUIRED",
      "Send If-Match with the version to change",
    );
  }
  return versionOf(ifMatch);
}

/** The version a write was read at, where one that names none is not checked. */
export function sentIfMatchOf(ifMatch: string | undefined): number | undefined {
  return ifMatch === undefined ? undefined : versionOf(ifMatch);
}
