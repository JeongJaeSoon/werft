import type { SaveBlock } from "@werft-ai/contracts";

/** `sessions.checkpoint_pending_cause`: `told` once the thread was told of it. */
export type SaveHeld = SaveBlock & { told?: true };
