import type { WorkerCapabilities } from "@werft-ai/contracts";
import type { WorkerBinding } from "./ports/worker-unit-of-work.ts";

/**
 * The claim's answer-language keys. Each goes only to a worker that announced
 * it: an older one refuses the field, so it runs without rather than not at
 * all. Outside every fingerprint.
 */
export function answerLanguageOf(
  binding: Pick<WorkerBinding, "releaseLanguage" | "followsUserLanguage">,
  capabilities: WorkerCapabilities | undefined,
) {
  return {
    ...(binding.releaseLanguage != null &&
    capabilities?.response_language === true
      ? { response_language: binding.releaseLanguage }
      : {}),
    ...(binding.followsUserLanguage === true &&
    capabilities?.follow_user_language === true
      ? { follow_user_language: true as const }
      : {}),
  };
}
