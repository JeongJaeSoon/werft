import { imagePackageListSchema } from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const imagePackagesApi = defineApi({
  listImagePackages: {
    method: "get",
    path: "/v1/workspace/image-packages",
    tag: "Workspace settings",
    summary: "Runtime packages: what the worker images can run",
    description:
      "The package lists this installation's worker images announced, one per list digest: the Python packages and system packages by name and version, and the commands. A worker announces its image's list digest when it claims a session, and the server keeps the list the first time it sees that digest; `reported_at` is that first time. The images serve the whole installation, so every workspace reads the same lists. Newest first; `items` is empty until a worker has handed a list in. Every member of the workspace reads it.",
    auth: "session",
    success: {
      status: 200,
      schema: imagePackageListSchema,
      description: "The lists, newest first.",
      example: {
        items: [
          {
            digest: "4e6a".repeat(16),
            reported_at: "2026-12-15T09:00:00.000Z",
            packages: {
              python: { pypdf: "6.1.3", reportlab: "4.4.4" },
              system: { "poppler-utils": "25.03.0-5" },
              commands: ["git", "pdftotext"],
            },
          },
        ],
      },
    },
    errors: [401, 403, 503],
  },
});
