import {
  InstallationConfigUnavailableError,
  readSetting,
  type SessionLimits,
  type Setting,
  sessionBudgetOf,
} from "../limits/index.ts";
import type { InputLimits } from "./ports/session-unit-of-work.ts";

/**
 * The limits an input is held to, read before the transaction; a limit that
 * cannot be read refuses only a new input, so a replay of one already taken
 * still answers.
 */
export async function readInputLimits(
  source: Setting<SessionLimits>,
): Promise<() => InputLimits> {
  try {
    const limits = await readSetting(source);
    const read: InputLimits = {
      storageLimitBytes: limits.storageLimitBytes,
      budget: sessionBudgetOf(limits),
    };
    return () => read;
  } catch (error) {
    if (!(error instanceof InstallationConfigUnavailableError)) throw error;
    return () => {
      throw error;
    };
  }
}
