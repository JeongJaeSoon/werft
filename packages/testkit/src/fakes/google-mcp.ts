import { createHash, randomUUID } from "node:crypto";

/**
 * Stands in for Google's MCP servers where Werft meets them, by their public
 * documentation: anyone may initialize and list, a call needs a token, a
 * write is refused to a client that cannot be asked and asks one that can,
 * and files travel as base64. What Google keeps to itself (whose files, for
 * how long an answer lasts) is only as deep as the tests need.
 */
export type FakeGoogleService = "drive" | "docs" | "sheets" | "slides";

export type FakeGoogleFile = {
  id: string;
  title: string;
  mimeType: string;
  bytes: Uint8Array;
  /** The account it belongs to; a search with another account finds it too. */
  owner?: string;
  /** The folder it is in, whose permissions it has beside its own. */
  parentId?: string;
  sharedDriveId?: string;
  canAddChildren?: boolean;
  trashed?: boolean;
  viewUrl?: string;
  /** Who may open it; `refused`, the server does not say. */
  permissions?: Record<string, unknown>[] | "refused";
  /** A spreadsheet's cells, by row and column. */
  cells?: unknown[][];
};

const GOOGLE_TYPES: Record<string, readonly [type: string, path: string]> = {
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [
    "application/vnd.google-apps.spreadsheet",
    "spreadsheets",
  ],
  "text/csv": ["application/vnd.google-apps.spreadsheet", "spreadsheets"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": [
    "application/vnd.google-apps.presentation",
    "presentation",
  ],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [
    "application/vnd.google-apps.document",
    "document",
  ],
};

/** Where a range such as `Sheet1!B2:C4` begins and ends, from zero. */
function cellsOf(range: string) {
  const [, column = "A", row = "1", toColumn, toRow] =
    /(?:.*!)?([A-Z])(\d+)?(?::([A-Z])(\d+)?)?$/.exec(range) ?? [];
  const at = (letter: string) => letter.charCodeAt(0) - 65;
  return {
    row: Number(row) - 1,
    column: at(column),
    toRow: toColumn === undefined ? Number(row) : Number(toRow ?? 1000),
    toColumn: at(toColumn ?? column) + 1,
  };
}

export type FakeGoogleCall = {
  service: FakeGoogleService;
  tool: string;
  /** Null for a legacy call, which names no revision a server can ask in. */
  revision: string | null;
  arguments: Record<string, unknown>;
  outcome: "ran" | "asked" | "declined" | "refused";
};

const ASKING = "2026-07-28";
const FILE_ID = { type: "string", description: "The ID of the file." };
const object = (
  properties: Record<string, unknown>,
  required: string[] = [],
) => ({ type: "object", properties, required });

/** `asks`: a write a person confirms; `once`, and each time anew. */
type FakeTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  asks?: "lasting" | "once";
};

const TOOLS: Record<FakeGoogleService, FakeTool[]> = {
  drive: [
    {
      name: "list_recent_files",
      description: "Lists the files changed most recently.",
      inputSchema: object({ pageSize: { type: "integer" } }),
    },
    {
      name: "search_files",
      description: "Searches for files with a query.",
      inputSchema: object(
        { query: { type: "string" }, pageSize: { type: "integer" } },
        ["query"],
      ),
    },
    {
      name: "download_file_content",
      description:
        "Downloads the content of a file as a base64 encoded string.",
      inputSchema: object(
        {
          fileId: FILE_ID,
          exportMimeType: {
            type: "string",
            description:
              "For a Google file, the type to export it as, such as an Excel workbook's.",
          },
        },
        ["fileId"],
      ),
    },
    {
      name: "get_file_metadata",
      description: "Returns what is known of a file or a folder.",
      inputSchema: object({ fileId: FILE_ID }, ["fileId"]),
    },
    {
      name: "get_file_permissions",
      description: "Lists who can open a file or a folder.",
      inputSchema: object({ fileId: FILE_ID }, ["fileId"]),
    },
    {
      name: "create_file",
      description:
        "Creates or uploads a file. An Excel, PowerPoint, Word or CSV file becomes a Google one unless disableConversionToGoogleType is true.",
      inputSchema: object(
        {
          title: { type: "string", description: "The title of the file." },
          base64Content: {
            type: "string",
            description: "The base64 encoded content of the file.",
          },
          contentMimeType: { type: "string" },
          parentId: {
            type: "string",
            description: "The ID of the folder to create it in.",
          },
          disableConversionToGoogleType: { type: "boolean" },
        },
        ["title"],
      ),
      asks: "lasting",
    },
    {
      name: "trash_file",
      description: "Moves a file to the trash.",
      inputSchema: object({ fileId: FILE_ID }, ["fileId"]),
      asks: "once",
    },
  ],
  docs: [
    {
      name: "read_doc",
      description: "Reads a document.",
      inputSchema: object({ documentId: FILE_ID }, ["documentId"]),
    },
    {
      name: "update_doc",
      description: "Changes a document.",
      inputSchema: object({ documentId: FILE_ID, text: { type: "string" } }, [
        "documentId",
        "text",
      ]),
      asks: "lasting",
    },
  ],
  sheets: [
    {
      name: "get_values",
      description: "Reads a range of a spreadsheet.",
      inputSchema: object(
        { spreadsheetId: FILE_ID, range: { type: "string" } },
        ["spreadsheetId", "range"],
      ),
    },
    {
      name: "update_values",
      description: "Writes a range of a spreadsheet.",
      inputSchema: object(
        {
          spreadsheetId: FILE_ID,
          range: { type: "string" },
          values: {
            type: "array",
            items: { type: "array", items: {} },
            description: "The rows to write, from the range's first cell.",
          },
        },
        ["spreadsheetId", "range"],
      ),
      asks: "lasting",
    },
  ],
  slides: [
    {
      name: "read_presentation",
      description: "Reads a presentation's slides.",
      inputSchema: object({ presentationId: FILE_ID }, ["presentationId"]),
    },
    {
      name: "read_slide_page",
      description: "Reads one slide.",
      inputSchema: object(
        { presentationId: FILE_ID, pageObjectId: { type: "string" } },
        ["presentationId", "pageObjectId"],
      ),
    },
    {
      name: "update_presentation",
      description: "Changes a presentation.",
      inputSchema: object(
        { presentationId: FILE_ID, requests: { type: "array", items: {} } },
        ["presentationId", "requests"],
      ),
      asks: "lasting",
    },
  ],
};

const READS = new Set([
  "list_recent_files",
  "search_files",
  "download_file_content",
  "get_file_metadata",
  "get_file_permissions",
  "read_doc",
  "get_values",
  "read_presentation",
  "read_slide_page",
]);

const LASTING = ["ALLOW_TOOL_ALWAYS", "ALLOW_RESOURCE_ALWAYS"];
const LABELS: Record<string, string> = {
  ALLOW_ONCE: "Allow once",
  DENY_ONCE: "Deny",
  ALLOW_TOOL_ALWAYS: "Always allow this tool",
  ALLOW_RESOURCE_ALWAYS: "Always allow for this file",
};

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** `handle`, such as a fake's own, on a port. */
export function serveFakeMcp(
  handle: (request: Request) => Response | Promise<Response>,
): { url: string; stop: () => Promise<void> } {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handle });
  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  };
}

export function createFakeGoogleMcp(options: {
  /** Whether a bearer may call, on this service. */
  accepts(bearer: string, service: FakeGoogleService): boolean;
  /** The address of the account a bearer stands for. */
  accountOf?(bearer: string): string | undefined;
}) {
  const files = new Map<string, FakeGoogleFile>();
  const calls: FakeGoogleCall[] = [];
  /** What each question was asked about, by the state sent with it. */
  const asked = new Map<string, string>();
  const always = new Set<string>();

  /** Services whose API the account's project has not turned on. */
  const off = new Set<FakeGoogleService>();

  const run = (
    tool: string,
    args: Record<string, unknown>,
    account: string | undefined,
  ): Record<string, unknown> => {
    const answer = (value: Record<string, unknown>) => ({
      content: [{ type: "text", text: JSON.stringify(value) }],
      structuredContent: value,
    });
    const file = files.get(
      String(args.fileId ?? args.documentId ?? args.spreadsheetId ?? ""),
    );
    const failed = (text: string) => ({
      isError: true,
      content: [{ type: "text", text }],
    });
    const described = ({
      bytes: _,
      permissions: __,
      cells: ___,
      ...told
    }: FakeGoogleFile) => told;
    switch (tool) {
      case "get_file_metadata":
        return file === undefined
          ? failed("File not found.")
          : answer(described(file));
      case "get_file_permissions": {
        const of = [
          file,
          file?.parentId === undefined ? undefined : files.get(file.parentId),
        ].flatMap((one) => (one === undefined ? [] : [one.permissions ?? []]));
        return file === undefined || of.includes("refused")
          ? failed("The permissions cannot be read.")
          : answer({ permissions: of.flat() });
      }
      case "get_values": {
        const from = cellsOf(String(args.range));
        return answer({
          values: (file?.cells ?? [])
            .slice(from.row, from.toRow)
            .map((row) => row.slice(from.column, from.toColumn)),
        });
      }
      case "update_values": {
        const from = cellsOf(String(args.range));
        const rows = (args.values ?? []) as unknown[][];
        if (file !== undefined) {
          file.cells ??= [];
          for (const [down, row] of rows.entries()) {
            file.cells[from.row + down] ??= [];
            const cells = file.cells[from.row + down] as unknown[];
            for (const [across, cell] of row.entries()) {
              cells[from.column + across] = cell;
            }
          }
        }
        return answer({ done: tool });
      }
      case "list_recent_files":
        return answer({
          files: [...files.values()].map(({ id, title, mimeType }) => ({
            id,
            title,
            mimeType,
          })),
        });
      case "search_files": {
        const query = String(args.query);
        const [, type, title] =
          /^(?:mimeType = '([^']+)')?(?: and )?(?:title contains '((?:[^'\\]|\\.)+)')?$/.exec(
            query,
          ) ?? [];
        const named = title?.replace(/\\(.)/g, "$1").toLowerCase();
        const found = [...files.values()].filter((one) =>
          query === "owner = 'me'"
            ? one.owner !== undefined && one.owner === account
            : one.trashed !== true &&
              (type === undefined || one.mimeType === type) &&
              (type !== undefined || named !== undefined) &&
              (named === undefined || one.title.toLowerCase().includes(named)),
        );
        const size = Number(args.pageSize ?? 10);
        return answer({
          files: found.slice(0, size).map(described),
          ...(found.length > size ? { nextPageToken: "more" } : {}),
        });
      }
      case "download_file_content":
        return file === undefined
          ? failed("File not found.")
          : answer({
              id: file.id,
              title: file.title,
              mimeType: args.exportMimeType ?? file.mimeType,
              content: Buffer.from(file.bytes).toString("base64"),
            });
      case "create_file": {
        const id = randomUUID();
        const bytes = Buffer.from(String(args.base64Content ?? ""), "base64");
        const sent = String(args.contentMimeType ?? "application/octet-stream");
        const google =
          args.disableConversionToGoogleType === true
            ? undefined
            : GOOGLE_TYPES[sent];
        const [mimeType, path] = google ?? [sent, null];
        const created: FakeGoogleFile = {
          id,
          title: String(args.title),
          mimeType,
          bytes,
          ...(account === undefined ? {} : { owner: account }),
          ...(typeof args.parentId === "string"
            ? { parentId: args.parentId }
            : {}),
          viewUrl:
            path === null
              ? `https://drive.google.com/file/d/${id}/view`
              : `https://docs.google.com/${path}/d/${id}/edit`,
          permissions:
            account === undefined
              ? []
              : [{ role: "owner", type: "user", emailAddress: account }],
        };
        files.set(id, created);
        return answer({ ...described(created), fileSize: bytes.byteLength });
      }
      case "trash_file":
        files.delete(String(args.fileId));
        return answer({ id: args.fileId, trashed: true });
      default:
        return answer({ done: tool });
    }
  };

  const handle = async (
    service: FakeGoogleService,
    request: Request,
  ): Promise<Response> => {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const {
      id,
      method,
      params = {},
    } = (await request.json()) as {
      id?: number | string;
      method: string;
      params?: Record<string, unknown>;
    };
    if (id === undefined) return new Response(null, { status: 202 });
    const result = (value: unknown) =>
      Response.json({ jsonrpc: "2.0", id, result: value });
    const refused = (status: number, error: unknown) =>
      Response.json({ jsonrpc: "2.0", id, error }, { status });
    if (off.has(service)) {
      return refused(403, { code: -32001, message: "The API is not enabled." });
    }
    if (method === "initialize") {
      return result({
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: `google-${service}`, version: "1" },
      });
    }
    if (method === "tools/list") {
      return result({
        tools: TOOLS[service].map(({ asks: _, ...tool }) => ({
          ...tool,
          annotations: { readOnlyHint: READS.has(tool.name) },
        })),
      });
    }
    if (method !== "tools/call") {
      return refused(200, { code: -32601, message: "Method not found" });
    }
    const bearer = /^Bearer (.+)$/.exec(
      request.headers.get("authorization") ?? "",
    )?.[1];
    if (bearer === undefined || !options.accepts(bearer, service)) {
      return refused(401, { code: -32001, message: "Unauthenticated" });
    }
    const name = String(params.name);
    const tool = TOOLS[service].find((one) => one.name === name);
    if (tool === undefined) {
      return refused(200, { code: -32602, message: `Unknown tool: ${name}` });
    }
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    const meta = (params._meta ?? {}) as Record<string, unknown>;
    const revision =
      request.headers.get("mcp-protocol-version") === ASKING ? ASKING : null;
    const note = (outcome: FakeGoogleCall["outcome"]) =>
      calls.push({ service, tool: name, revision, arguments: args, outcome });
    const account = options.accountOf?.(bearer);
    const complete = (value: Record<string, unknown>) =>
      result(revision === null ? value : { resultType: "complete", ...value });
    if (tool.asks === undefined || always.has(name)) {
      note("ran");
      return complete(run(name, args, account));
    }
    const capabilities = meta["io.modelcontextprotocol/clientCapabilities"] as
      | { elicitation?: { form?: object } }
      | undefined;
    if (revision === null || capabilities?.elicitation?.form === undefined) {
      note("refused");
      return refused(400, {
        code: -32021,
        message: "This tool requires a client that supports elicitation.",
        data: { requiredCapabilities: { elicitation: { form: {} } } },
      });
    }
    const about = digest([name, args]);
    const responses = params.inputResponses as
      | Record<
          string,
          { action: string; content?: { approval_choice?: string } }
        >
      | undefined;
    if (responses === undefined) {
      note("asked");
      const state = randomUUID();
      asked.set(state, about);
      const values =
        tool.asks === "once"
          ? ["ALLOW_ONCE", "DENY_ONCE"]
          : ["ALLOW_ONCE", ...LASTING, "DENY_ONCE"];
      const client = meta["io.modelcontextprotocol/clientInfo"] as
        | { name?: string }
        | undefined;
      return result({
        resultType: "input_required",
        requestState: state,
        inputRequests: {
          approval_choice: {
            method: "elicitation/create",
            params: {
              mode: "form",
              message: `**${client?.name}** wants to use \`${name}\`.`,
              requestedSchema: {
                type: "object",
                properties: {
                  approval_choice: {
                    type: "string",
                    title: "Allow this action?",
                    enum: values,
                    enumNames: values.map((value) => LABELS[value]),
                  },
                },
                required: ["approval_choice"],
              },
            },
          },
        },
      });
    }
    const state = String(params.requestState);
    if (asked.get(state) !== about) {
      note("refused");
      return refused(200, { code: -32602, message: "Invalid request state" });
    }
    asked.delete(state);
    const response = responses.approval_choice;
    const choice = response?.content?.approval_choice ?? "";
    if (response?.action !== "accept" || !/^ALLOW_/.test(choice)) {
      note("declined");
      return complete({
        isError: true,
        content: [
          { type: "text", text: "Action canceled. The user declined." },
        ],
      });
    }
    if (LASTING.includes(choice)) always.add(name);
    note("ran");
    return complete(run(name, args, account));
  };

  return {
    handle,
    calls: () => [...calls],
    files,
    off,
    put(file: Omit<FakeGoogleFile, "id">): string {
      const id = randomUUID();
      files.set(id, { id, ...file });
      return id;
    },
  };
}
