import { isRecord, type McpAccountFolders } from "@werft-ai/contracts";
import { callTool, type WorkspaceMcpRemoteDeps } from "./remote.ts";

// What Werft asks Google's Drive server itself. Its `initialize` and
// `tools/list` answer anyone, so only a tool call tells whether an account
// can use it.

const FOLDERS_NAMED = 20;

type Asked = { url: string; token: string };

async function searched(
  deps: WorkspaceMcpRemoteDeps,
  { url, token }: Asked,
  query: string,
  pageSize: number,
): Promise<{ files: Record<string, unknown>[]; more: boolean }> {
  const found = await callTool(deps, {
    url,
    token,
    name: "search_files",
    args: { query, pageSize, excludeContentSnippets: true },
  });
  return {
    files: (Array.isArray(found.files) ? found.files : []).filter(isRecord),
    more: typeof found.nextPageToken === "string" && found.nextPageToken !== "",
  };
}

/**
 * Checks the account by a search of its own files, and reads its address off
 * one it owns; null for an account that owns none yet.
 */
export async function googleDriveAccount(
  deps: WorkspaceMcpRemoteDeps,
  asked: Asked,
): Promise<string | null> {
  const { files } = await searched(deps, asked, "owner = 'me'", 1);
  const owner = files[0]?.owner;
  return typeof owner === "string" && /^[^\s@]+@[^\s@]+$/.test(owner)
    ? owner
    : null;
}

export async function googleDriveFolders(
  deps: WorkspaceMcpRemoteDeps,
  asked: Asked,
): Promise<McpAccountFolders> {
  const { files, more } = await searched(
    deps,
    asked,
    "mimeType = 'application/vnd.google-apps.folder'",
    FOLDERS_NAMED,
  );
  return {
    folders: files.flatMap(({ title }) =>
      typeof title === "string" && title !== "" ? [title] : [],
    ),
    more,
  };
}
