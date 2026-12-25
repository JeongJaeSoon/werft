import type { createAchievementJudge } from "@werft-ai/platform";
import { createDecisionsClient } from "@werft-ai/platform";
import { oneHostOutbound } from "../api/outbound-http.ts";
import type { Param } from "./slack-shared.ts";

type Luna = NonNullable<Param<typeof createAchievementJudge>["luna"]>;

/** The judge's way to Luna; none where no egress proxy is named. */
export const lunaThrough = (
  egressUrl: string | null,
  reach: Pick<Luna, "connections" | "tokens">,
): { luna?: Luna } =>
  egressUrl === null
    ? {}
    : {
        luna: {
          ...reach,
          decisions: createDecisionsClient({
            egressUrl,
            http: oneHostOutbound(egressUrl, { private: true }),
          }),
        },
      };
