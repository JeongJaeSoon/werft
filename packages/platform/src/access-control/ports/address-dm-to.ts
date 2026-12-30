/**
 * To whom the agent's app tells what became of the addresses somebody asked
 * for, looked at anew as each goes (`agentAdminDmHolds`, which knows one by how
 * its key starts): `asker`, who asked and is still told of the agent;
 * `asker_of_session`, an asker who also manages it or sees the session they
 * asked from.
 */
export const ADDRESS_DM_TO = {
  "addresses.cancelled": { key: "address-requests-cancelled:", to: "asker" },
  "addresses.decided": {
    key: "address-requests-decided:",
    to: "asker_of_session",
  },
} as const satisfies Record<
  `addresses.${string}`,
  { key: `address-requests-${string}:`; to: "asker" | "asker_of_session" }
>;
