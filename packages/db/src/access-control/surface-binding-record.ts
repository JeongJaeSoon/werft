import type {
  SlackSurfaceAction,
  SurfaceMembershipState,
} from "@werft-ai/contracts";
import type { SurfaceBindingRecord } from "@werft-ai/platform";

/** A binding as its columns are selected, before it is read as a record. */
export type SurfaceBindingRow = Omit<
  SurfaceBindingRecord,
  "ceiling" | "membership" | "emergencyStop"
> & {
  ceilingActions: string[];
  ceilingDisclosure: SurfaceBindingRecord["ceiling"]["disclosure"];
  membershipState: SurfaceMembershipState | null;
  membershipError: string | null;
  emergencyStoppedAt: Date | null;
  emergencyStoppedBy: string | null;
  emergencyStopReason: string | null;
  emergencyStoppedByName: string | null;
};

export function recordOf(row: SurfaceBindingRow): SurfaceBindingRecord {
  const {
    ceilingActions,
    ceilingDisclosure,
    membershipState,
    membershipError,
    emergencyStoppedAt,
    emergencyStoppedBy,
    emergencyStopReason,
    emergencyStoppedByName,
    ...rest
  } = row;
  return {
    ...rest,
    emergencyStop:
      emergencyStoppedAt === null || emergencyStopReason === null
        ? null
        : {
            stoppedAt: emergencyStoppedAt,
            stoppedBy:
              emergencyStoppedBy === null || emergencyStoppedByName === null
                ? null
                : { userId: emergencyStoppedBy, name: emergencyStoppedByName },
            reason: emergencyStopReason,
          },
    membership:
      membershipState === null
        ? null
        : { state: membershipState, error: membershipError },
    // The ceiling check keeps the column inside the Slack actions.
    ceiling: {
      actions: ceilingActions as SlackSurfaceAction[],
      disclosure: ceilingDisclosure,
    },
  };
}
