// How an authority's private key is bound when sealed, apart from the store
// so another domain can reach it without loading the store's imports.

/** What the master key is derived under for an authority's private key. */
export const EGRESS_CA_KEY_USE = "egress-ca";

/**
 * Bound to the row and its certificate: a sealed key moved to another row
 * does not open there.
 */
export const egressCaKeyAad = (row: { id: string; fingerprint: string }) =>
  Buffer.from(`${row.id}|${row.fingerprint}`);
