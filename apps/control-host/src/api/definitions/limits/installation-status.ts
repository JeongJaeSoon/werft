import { installationStatusSchema } from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { NOTICE_MANAGER } from "../shared.ts";

export const installationStatusApi = defineApi({
  getInstallationStatus: {
    method: "get",
    path: "/v1/installation-status",
    tag: "Installation settings",
    summary: "What the console says about the installation itself",
    description: `${NOTICE_MANAGER} \`profile\` is \`INSTALLATION_PROFILE\`. \`no_disk_quota\` is true when the API runs with \`EXECUTION_WORKSPACE_QUOTA=off\`: worker workspaces have no kernel quota, and each worker measures its own at most once a minute and stops a turn that outgrows the limit. The console then shows a note on the workspace settings screen, and \`GET /readyz\` stays ready with \`detail.no_disk_quota\`. \`workspace_disk\` is how much is left of the disk the sessions' workspaces are on: \`low\` with less left than \`low_below_bytes\`, the smaller of 15% of the disk and ten workspaces, and \`unmeasured\` on Kubernetes (\`cluster\`) or when measuring fails (\`unreadable\`). No session is refused or stopped over it.`,
    auth: "session",
    success: {
      status: 200,
      schema: installationStatusSchema,
      description: "The installation's profile, disk quota and free disk.",
      example: {
        profile: "test",
        no_disk_quota: true,
        workspace_disk: {
          state: "enough",
          free_bytes: 32212254720,
          total_bytes: 64424509440,
          low_below_bytes: 9663676416,
        },
      },
    },
    errors: [401, 403, 503],
  },
});
