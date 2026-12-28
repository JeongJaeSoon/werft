import { basename } from "node:path";
import { type PdfText, type ScanResult, scanFile } from "@werft-ai/system";
import type { CompanyMasking } from "./company-masking.ts";

/** What reading one file may take; past it the file is unchecked. */
const CHECK_MS = 30_000;
/** A file is whole in memory while it is read. One larger is unchecked. */
export const COMPANY_FILE_MAX_BYTES = 64 * 1024 * 1024;

/**
 * Whether a file has what a rule of its workspace keeps from being pushed.
 * `bytes` are asked for only where the workspace has rules and the file is of
 * a size that is read.
 */
export type CompanyFileCheck = (file: {
  sessionId: string;
  path: string;
  size: number;
  bytes: () => Promise<Uint8Array>;
}) => Promise<ScanResult>;

export function createCompanyFileCheck(deps: {
  company: Pick<CompanyMasking, "rulesOf">;
  /** Absent, a PDF is unchecked. */
  pdfText?: PdfText;
}): CompanyFileCheck {
  return async ({ sessionId, path, size, bytes }) => {
    const rules = await deps.company.rulesOf({ sessionId });
    if (rules === null) return "clear";
    if (size > COMPANY_FILE_MAX_BYTES) return "unchecked";
    return scanFile(
      { name: basename(path), bytes: await bytes() },
      {
        finds: async (text) => {
          const [found] = await rules.find([text]);
          if (found === undefined) throw new Error("the rules did not answer");
          return found.some(({ blocksPush }) => blocksPush);
        },
        pdfText: deps.pdfText ?? (async () => null),
        deadline: performance.now() + CHECK_MS,
      },
    );
  };
}
