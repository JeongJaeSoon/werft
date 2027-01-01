import { VALUES } from "@werft-ai/contracts/setting-value";

// Preloaded into a run of its own: one range as if it were written otherwise
// where settings are defined, before anything reads it.
Object.assign(VALUES.worker_idle_sec, { max: 3 * 3600 });
