import { WorkerGatewayError } from "./worker-gateway-heartbeat.ts";

// A catalog that moved since the claim (a setting edited in the console)
// is not followed: the attempt agreed to one endpoint and one repository.
// The proxy is refused rather than pointed somewhere new.
export function moved(what: string): never {
  throw new WorkerGatewayError(
    409,
    "CATALOG_MISMATCH",
    `The ${what} changed in the catalog since this attempt was claimed`,
  );
}

export function forgeUnavailable(): never {
  throw new WorkerGatewayError(
    503,
    "BACKEND_UNAVAILABLE",
    "The repository's forge credential could not be issued",
    true,
  );
}
