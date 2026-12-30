import {
  GOOGLE_FOLDER_TYPE,
  isRecord,
  type McpAccountFolders,
  type McpFolder,
  type McpFolderList,
  type McpFolderReaders,
} from "@werft-ai/contracts";
import {
  callTool,
  toolCaller,
  type WorkspaceMcpRemoteDeps,
  WorkspaceMcpRemoteError,
} from "./remote.ts";

// What Werft asks Google's Drive server itself. Its `initialize` and
// `tools/list` answer anyone, so only a tool call tells whether an account
// can use it.

const FOLDERS_NAMED = 20;

type Asked = { url: string; token: string };
type Call = Awaited<ReturnType<typeof toolCaller>>;

const textOf = (value: unknown) =>
  typeof value === "string" && value !== "" ? value : null;

/** The files and the next page's mark of a `search_files` answer. */
const foundIn = (found: Record<string, unknown>) => ({
  files: (Array.isArray(found.files) ? found.files : []).filter(isRecord),
  more: textOf(found.nextPageToken) !== null,
});

const searchFor = (query: string, pageSize: number) => ({
  query,
  pageSize,
  excludeContentSnippets: true,
});

/**
 * Checks the account by a search of its own files, and reads its address off
 * one it owns; null for an account that owns none yet.
 */
export async function googleDriveAccount(
  deps: WorkspaceMcpRemoteDeps,
  asked: Asked,
): Promise<string | null> {
  const { files } = foundIn(
    await callTool(deps, {
      ...asked,
      name: "search_files",
      args: searchFor("owner = 'me'", 1),
    }),
  );
  const owner = textOf(files[0]?.owner);
  return owner !== null && /^[^\s@]+@[^\s@]+$/.test(owner) ? owner : null;
}

export async function googleDriveFolders(
  deps: WorkspaceMcpRemoteDeps,
  asked: Asked,
): Promise<McpAccountFolders> {
  const { files, more } = foundIn(
    await callTool(deps, {
      ...asked,
      name: "search_files",
      args: searchFor(`mimeType = '${GOOGLE_FOLDER_TYPE}'`, FOLDERS_NAMED),
    }),
  );
  return {
    folders: files.flatMap(({ title }) => textOf(title) ?? []),
    more,
  };
}

/**
 * Who a permission list lets in. Null when it does not say so whole: an entry
 * of a kind not known, a page more, or no entry at all, as someone always has
 * access. What is null is told as not read, never as nobody or anybody.
 */
export function readersOf(
  { permissions, nextPageToken }: Record<string, unknown>,
  now: Date,
): McpFolderReaders | null {
  if (!Array.isArray(permissions) || textOf(nextPageToken) !== null) {
    return null;
  }
  const readers = {
    anyone: false,
    domains: new Set<string>(),
    groups: new Set<string>(),
    people: 0,
  };
  let read = 0;
  for (const entry of permissions) {
    if (!isRecord(entry)) return null;
    // Opens a published copy, or the name alone.
    if (textOf(entry.view) !== null) continue;
    const until = textOf(entry.expirationTime);
    if (until !== null && Date.parse(until) <= now.getTime()) continue;
    read += 1;
    const name = textOf(entry.displayName) ?? textOf(entry.emailAddress);
    if (entry.type === "anyone") readers.anyone = true;
    else if (entry.type === "user") readers.people += 1;
    else if (entry.type === "domain" && name !== null)
      readers.domains.add(name);
    else if (entry.type === "group" && name !== null) readers.groups.add(name);
    else return null;
  }
  if (read === 0) return null;
  return {
    ...readers,
    domains: [...readers.domains],
    groups: [...readers.groups],
  };
}

/** `ask`, or null where the server did not carry it out or answer. */
async function answered<T>(ask: () => Promise<T>): Promise<T | null> {
  try {
    return await ask();
  } catch (error) {
    if (error instanceof WorkspaceMcpRemoteError) return null;
    throw error;
  }
}

const readersFrom = (call: Call, fileId: string, now: Date) =>
  answered(async () =>
    readersOf(await call("get_file_permissions", { fileId }), now),
  );

/** Whether a new file can go in a folder as Google describes it. */
const takesFiles = (file: Record<string, unknown>) =>
  file.trashed !== true && file.canAddChildren !== false;

const folderFrom = (
  file: Record<string, unknown>,
  readers: McpFolderReaders | null,
): McpFolder[] => {
  const [id, name] = [textOf(file.id), textOf(file.title)];
  return id === null || name === null
    ? []
    : [
        {
          id,
          name,
          shared_drive: textOf(file.sharedDriveId) !== null,
          writable: takesFiles(file),
          readers,
        },
      ];
};

/** The folders the account can put a new file in, by name when `named`. */
export async function googleFolderChoices(
  deps: WorkspaceMcpRemoteDeps,
  asked: Asked & { named: string; now: Date },
): Promise<McpFolderList> {
  const call = await toolCaller(deps, asked);
  const named = asked.named.trim().replace(/[\\']/g, "\\$&");
  const { files, more } = foundIn(
    await call(
      "search_files",
      searchFor(
        `mimeType = '${GOOGLE_FOLDER_TYPE}'${named && ` and title contains '${named}'`}`,
        FOLDERS_NAMED,
      ),
    ),
  );
  const folders = await Promise.all(
    files.filter(takesFiles).map(async (file) => {
      const id = textOf(file.id);
      return folderFrom(
        file,
        id === null ? null : await readersFrom(call, id, asked.now),
      );
    }),
  );
  return { folders: folders.flat(), more };
}

/**
 * The folder as the account sees it now; null when the server did not say, or
 * says it is no folder.
 */
export async function googleFolder(
  deps: WorkspaceMcpRemoteDeps,
  asked: Asked & { id: string; now: Date },
): Promise<McpFolder | null> {
  const { id: fileId, now } = asked;
  return answered(async () => {
    const call = await toolCaller(deps, asked);
    const [file, readers] = await Promise.all([
      call("get_file_metadata", { fileId, excludeContentSnippets: true }),
      readersFrom(call, fileId, now),
    ]);
    return file.mimeType === GOOGLE_FOLDER_TYPE
      ? (folderFrom(file, readers)[0] ?? null)
      : null;
  });
}
