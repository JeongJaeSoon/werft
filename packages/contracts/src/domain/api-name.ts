/** What the API calls a value the database keeps under a role's former name. */
const API_NAMES = {
  agent_admin: "agent_manager",
  no_admin: "no_manager",
  no_agent_admin: "no_agent_manager",
  workspace_admin: "owner",
} as const;
export type ApiName<Stored extends string> =
  Stored extends keyof typeof API_NAMES ? (typeof API_NAMES)[Stored] : Stored;
export const apiName = <Stored extends string>(stored: Stored) =>
  (Object.hasOwn(API_NAMES, stored)
    ? API_NAMES[stored as keyof typeof API_NAMES]
    : stored) as ApiName<Stored>;
