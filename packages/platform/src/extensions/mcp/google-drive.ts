import {
  GOOGLE_FOLDER_TYPE,
  isRecord,
  type McpAccountFolders,
  type McpFolder,
  type McpFolderList,
  type McpFolderReaders,
} from "@werft-ai/contracts";
import type { DefaultFolderNow } from "./document-place.ts";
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

/** The entries of a permission list that let someone in; null when not whole. */
function entriesOf(
  { permissions, nextPageToken }: Record<string, unknown>,
  now: Date,
): Record<string, unknown>[] | null {
  if (!Array.isArray(permissions) || textOf(nextPageToken) !== null) {
    return null;
  }
  if (!permissions.every(isRecord)) return null;
  return permissions.filter((entry) => {
    // Opens a published copy, or the name alone.
    if (textOf(entry.view) !== null) return false;
    const until = textOf(entry.expirationTime);
    return until === null || !(Date.parse(until) <= now.getTime());
  });
}

/** Where anyone may have an address, so one of it tells no company. */
const PUBLIC_MAIL = new Set(["gmail.com", "googlemail.com"]);
const SERVICE_ACCOUNTS = ".gserviceaccount.com";

/**
 * Whether a permission list lets in someone of another company than `email`,
 * the account's own address, is of. Null when that cannot be told: the
 * account's company is not known, or an entry has no address.
 */
export function outsidersOf(
  list: Record<string, unknown>,
  now: Date,
  email: string | null,
): boolean | null {
  const domainOf = (address: string | null) =>
    address?.split("@").at(-1)?.toLowerCase() ?? null;
  const own = domainOf(email);
  const entries = entriesOf(list, now);
  if (own === null || PUBLIC_MAIL.has(own) || entries === null) return null;
  const outside = entries
    .filter(({ type }) => type !== "anyone")
    .map((entry) => {
      const domain = domainOf(
        textOf(
          entry.type === "domain" ? entry.displayName : entry.emailAddress,
        ),
      );
      return domain === null
        ? null
        : domain !== own && !domain.endsWith(SERVICE_ACCOUNTS);
    });
  if (outside.includes(true)) return true;
  return outside.length === 0 || outside.includes(null) ? null : false;
}

/**
 * Who a permission list lets in. Null when it does not say so whole: an entry
 * of a kind not known, a page more, or no entry at all, as someone always has
 * access. What is null is told as not read, never as nobody or anybody.
 */
export function readersOf(
  list: Record<string, unknown>,
  now: Date,
): McpFolderReaders | null {
  const entries = entriesOf(list, now);
  if (entries === null || entries.length === 0) return null;
  const readers = {
    anyone: false,
    domains: new Set<string>(),
    groups: new Set<string>(),
    people: 0,
  };
  for (const entry of entries) {
    const name = textOf(entry.displayName) ?? textOf(entry.emailAddress);
    if (entry.type === "anyone") readers.anyone = true;
    else if (entry.type === "user") readers.people += 1;
    else if (entry.type === "domain" && name !== null)
      readers.domains.add(name);
    else if (entry.type === "group" && name !== null) readers.groups.add(name);
    else return null;
  }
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

const permissionsFrom = (call: Call, fileId: string) =>
  answered(() => call("get_file_permissions", { fileId }));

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
      const list = id === null ? null : await permissionsFrom(call, id);
      return folderFrom(file, list && readersOf(list, asked.now));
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
  asked: Asked & { id: string; now: Date; email: string | null },
): Promise<DefaultFolderNow | null> {
  const { id: fileId, now, email } = asked;
  return answered(async () => {
    const call = await toolCaller(deps, asked);
    const [file, list] = await Promise.all([
      call("get_file_metadata", { fileId, excludeContentSnippets: true }),
      permissionsFrom(call, fileId),
    ]);
    const [folder] =
      file.mimeType === GOOGLE_FOLDER_TYPE
        ? folderFrom(file, list && readersOf(list, now))
        : [];
    return folder === undefined
      ? null
      : { folder, outside: list && outsidersOf(list, now, email) };
  });
}
