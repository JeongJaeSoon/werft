import { agentError } from "@werft-ai/contracts/agent-error";
import {
  type CheckedForWorkspace,
  checkedByWerft,
  maskForReader,
} from "@werft-ai/system";
import { z } from "zod";
import { errorResult, type WerftMcpCall, type WerftMcpPart } from "../part.ts";

const report = z.strictObject({
  repository: z.string().min(1).max(512),
  outcome: z.enum(["succeeded", "failed", "refused"]),
  reason: z
    .string()
    .optional()
    .describe(
      "With refused only: why you left a command out, in one short sentence in the person's language. No command output and no secret values.",
    ),
});

type Report = z.infer<typeof report>;
type Grant = Pick<WerftMcpCall, "sessionId" | "attemptId">;

export interface RepositoryCommandStore {
  available(grant: Grant): Promise<boolean>;
  record(grant: Grant, input: Report): Promise<Report["outcome"] | null>;
}

export function repositoryCommandsPart(
  store: RepositoryCommandStore,
  checked: CheckedForWorkspace = checkedByWerft,
): WerftMcpPart {
  const masked = async (
    said: Report,
    { sessionId }: Grant,
  ): Promise<Report> => {
    const { reason } = said;
    return reason === undefined
      ? said
      : {
          ...said,
          reason: await checked({ sessionId }, () => maskForReader(reason)),
        };
  };
  return {
    tools: [
      {
        name: "report_repository_commands",
        description:
          "Report the outcome of this turn's setup and start commands once per repository. Use its exact name from the instructions. If permission was denied, report refused. When commands of one repository ended differently, report the worst: failed before refused. Never send command output. The first outcome stands.",
        inputSchema: z.toJSONSchema(report, { io: "input" }),
        writes: true,
        availableTo: (grant) => store.available(grant),
        async call(args, grant) {
          // An unrecognized field name can itself contain output. Never echo it.
          const parsed = report.safeParse(args);
          const result = parsed.success
            ? await store.record(grant, await masked(parsed.data, grant))
            : null;
          if (result === null) {
            const problem =
              "It takes a `repository` of this turn by its exact name, and its `outcome`.";
            return errorResult(
              agentError("BAD_REQUEST", { fill: { problem } }),
            );
          }
          return {
            content: [{ type: "text", text: result }],
            structuredContent: { outcome: result },
          };
        },
      },
    ],
  };
}
