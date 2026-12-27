/** The thread `secret-mask-aside.ts` hands its texts to, one list at a time. */
import { parentPort } from "node:worker_threads";
import { maskSecretShapes } from "./redaction.ts";
import {
  inOneLimit,
  SecretFilterError,
  type SecretFilterErrorCode,
} from "./secret-filter.ts";

export type MaskRequest = {
  readonly texts: readonly string[];
  readonly limitMs: number;
};
export type MaskAnswer =
  | { readonly masked: string[] }
  | { readonly failed: SecretFilterErrorCode };

function answerTo({ texts, limitMs }: MaskRequest): MaskAnswer {
  try {
    return { masked: inOneLimit(() => texts.map(maskSecretShapes), limitMs) };
  } catch (error) {
    if (!(error instanceof SecretFilterError)) throw error;
    return { failed: error.code };
  }
}

parentPort?.on("message", (request: MaskRequest) => {
  parentPort?.postMessage(answerTo(request));
});
