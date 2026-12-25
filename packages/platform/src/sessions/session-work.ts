import {
  admissionStateSchema,
  CLOSING_ADMISSION_STATES,
} from "@werft-ai/contracts";

/**
 * Whether a session's work is closed, by the admission_state a sessions row
 * holds; parsed here, so a value outside the enum throws. No session left is
 * closed work: nothing is there to take a reply.
 */
export function sessionWorkClosed(admissionState: string | undefined): boolean {
  if (admissionState === undefined) return true;
  return CLOSING_ADMISSION_STATES.includes(
    admissionStateSchema.parse(admissionState),
  );
}
