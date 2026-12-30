import type { SecretBox } from "@werft-ai/platform";
import { createPostgresAssistantStore as createAssistantStoreWith } from "../agents/index.ts";
import { savedBudget } from "../limits/index.ts";
import type { Database } from "../queries.ts";
import { keepingWebAddressKey } from "../sessions/index.ts";

export { agentDoorOf, nameAssistants } from "../agents/index.ts";
export {
  createPostgresAssistantRoutineCalls,
  createPostgresPersonRoutineStore,
} from "../routines/index.ts";
export {
  createPostgresAssistantWebAddresses,
  createPostgresWebReadStore,
  isAssistantSession,
} from "../sessions/index.ts";
export { createPostgresPersonRunLines } from "./person-routine-lines.ts";

/** Without `box` the assistant is found, and cannot be turned on. */
export const createPostgresAssistantStore = (db: Database, box?: SecretBox) =>
  createAssistantStoreWith(db, savedBudget, keepingWebAddressKey(db, box));
