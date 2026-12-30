import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { WORKSPACE_FILE } from "@werft-ai/contracts";
import { agentError, agentErrorJson } from "@werft-ai/contracts/agent-error";
import {
  messageOf,
  readWorkspaceFile,
  writeWorkspaceFile,
} from "@werft-ai/runtime-core";
import { sha256Hex } from "@werft-ai/system/mcp-confirm";
import { isHeldFile } from "./workspace-permissions.ts";

/**
 * Of the files of one call together: as base64, and beside the rest of the
 * call, still under the 32 MiB of a body the egress proxy takes.
 */
export const WORKSPACE_FILES_MAX_BYTES = 23 * 1024 * 1024;

/** Where the files a server answers with are saved. */
const DOWNLOADS = "downloads";
const SAME_NAME_MAX = 1_000;

type Schema = Record<string, unknown>;

/** The tools' files are read and written in here, and nowhere else. */
export type FilesPlace = {
  workspaceRoot: string;
  /** For tests on a system without procfs. */
  fdDirectory?: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A text that takes a file's bytes as base64, by its schema or its words. */
const takesContent = (name: string, schema: Schema) =>
  schema.type === "string" &&
  (schema.contentEncoding === "base64" ||
    schema.format === "byte" ||
    /base[ -]?64/i.test(`${name} ${String(schema.description ?? "")}`));

/** Thrown in the words the model reads: a call that failed gives them on. */
const notSent = (why: string) =>
  new Error(agentErrorJson(agentError("MCP_FILE_NOT_SENT", { fill: { why } })));

const HOW_TO_SEND = `To send a file of the workspace, write \`${WORKSPACE_FILE}<path>\` here, with the path from the workspace's root, instead of its content: the file's bytes are sent in its place and never pass through the conversation. The files of one call may take ${WORKSPACE_FILES_MAX_BYTES / (1024 * 1024)} MB together.`;

/**
 * The tool with every place a workspace file can go saying how to send one.
 * Without its result's schema: a file in a result is given as where it is,
 * which that schema may not take.
 */
export function withFileHints({ outputSchema: _, ...tool }: Tool): Tool {
  const hinted = (value: unknown, name = ""): unknown => {
    if (Array.isArray(value)) return value.map((item) => hinted(item));
    if (!isRecord(value)) return value;
    const inside = Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        (key === "properties" || key === "$defs" || key === "definitions") &&
        isRecord(item)
          ? Object.fromEntries(
              Object.entries(item).map(([named, one]) => [
                named,
                hinted(one, named),
              ]),
            )
          : hinted(item),
      ]),
    );
    return takesContent(name, value)
      ? {
          ...inside,
          description:
            `${String(value.description ?? "")}\n${HOW_TO_SEND}`.trim(),
        }
      : inside;
  };
  return {
    ...tool,
    inputSchema: hinted(tool.inputSchema) as Tool["inputSchema"],
  };
}

/** The schemas that may describe one value: refs followed, choices opened. */
function openSchemas(schema: unknown, root: Schema): Schema[] {
  const found = new Set<Schema>();
  const open = (value: unknown) => {
    if (!isRecord(value) || found.has(value)) return;
    found.add(value);
    if (typeof value.$ref === "string" && value.$ref.startsWith("#/")) {
      open(
        value.$ref
          .slice(2)
          .split("/")
          .reduce<unknown>(
            (at, key) =>
              isRecord(at)
                ? at[key.replace(/~1/g, "/").replace(/~0/g, "~")]
                : undefined,
            root,
          ),
      );
    }
    for (const key of ["anyOf", "oneOf", "allOf"]) {
      const choices = value[key];
      if (Array.isArray(choices)) choices.forEach(open);
    }
  };
  open(schema);
  return [...found];
}

/** One content of a call: where it is, and the digest of what is sent there. */
export type FileContent = { at: string; sha256: string };

/**
 * The arguments with each workspace file the model named read into its place.
 * Throws, with words for the model, for a place that takes no file and for a
 * path that is not a regular file of the workspace, reached without a link.
 */
export async function fillFileArguments(
  tool: Pick<Tool, "inputSchema"> | undefined,
  args: Record<string, unknown>,
  place: FilesPlace,
): Promise<{ args: Record<string, unknown>; contents: FileContent[] }> {
  const contents: FileContent[] = [];
  const root = (tool?.inputSchema ?? {}) as Schema;
  let left = WORKSPACE_FILES_MAX_BYTES;
  const read = async (named: string): Promise<string> => {
    const { workspaceRoot } = place;
    const path = (
      named.startsWith(`${workspaceRoot}/`)
        ? named.slice(workspaceRoot.length + 1)
        : named
    ).replace(/^(?:\.\/)+/, "");
    if (isHeldFile(path)) {
      throw notSent(`${path} is not read for a call, because of its name`);
    }
    const file = await readWorkspaceFile({ ...place, path, maxBytes: left });
    if (file.status === "refused") {
      throw notSent(
        `${file.reason.replace(/^untracked file /, "")}. Only a regular file inside the workspace can be sent, not a link, and the files of one call may take ${WORKSPACE_FILES_MAX_BYTES} bytes together`,
      );
    }
    left -= file.bytes.byteLength;
    return Buffer.from(file.bytes).toString("base64");
  };
  const fill = async (
    value: unknown,
    schemas: Schema[],
    name: string,
    at: string,
  ): Promise<unknown> => {
    if (typeof value === "string") {
      if (!value.startsWith(WORKSPACE_FILE)) return value;
      if (!schemas.some((schema) => takesContent(name, schema))) {
        throw notSent(
          `${at} takes no file, so ${WORKSPACE_FILE} cannot be used there. Only a field that takes base64 content does`,
        );
      }
      const content = await read(value.slice(WORKSPACE_FILE.length).trim());
      contents.push({ at, sha256: sha256Hex(content) });
      return content;
    }
    if (Array.isArray(value)) {
      const items = schemas.flatMap((one) => openSchemas(one.items, root));
      const filled: unknown[] = [];
      for (const [index, item] of value.entries()) {
        filled.push(await fill(item, items, name, `${at}/${index}`));
      }
      return filled;
    }
    if (!isRecord(value)) return value;
    const filled: [string, unknown][] = [];
    for (const [key, item] of Object.entries(value)) {
      const own = schemas.flatMap(({ properties, additionalProperties }) =>
        openSchemas(
          isRecord(properties) && Object.hasOwn(properties, key)
            ? properties[key]
            : additionalProperties,
          root,
        ),
      );
      const pointer = key.replace(/~/g, "~0").replace(/\//g, "~1");
      filled.push([key, await fill(item, own, key, `${at}/${pointer}`)]);
    }
    return Object.fromEntries(filled);
  };
  return {
    args: (await fill(args, openSchemas(root, root), "", "")) as Record<
      string,
      unknown
    >,
    contents,
  };
}

const EXTENSIONS: Record<string, string> = {
  "application/json": "json",
  "application/msword": "doc",
  "application/pdf": "pdf",
  "application/vnd.ms-excel": "xls",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation":
    "pptx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
    "docx",
  "application/zip": "zip",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "image/gif": "gif",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/svg+xml": "svg",
  "image/webp": "webp",
  "text/csv": "csv",
  "text/html": "html",
  "text/markdown": "md",
  "text/plain": "txt",
};

/** Text this long that is nothing but base64 is no words of a server's. */
const SURELY_CONTENT_CHARS = 2048;

/** Shorter, and not padded, it may as well be a word (`Invoice1`). */
const NO_WORD_CHARS = 64;

/** Base64 as mail breaks it into lines, in one line; any other text as it is. */
function unbroken(value: string): string {
  const lines = value.replace(/\r?\n$/, "").split(/\r?\n/);
  const width = lines[0]?.length ?? 0;
  const last = lines.length - 1;
  return width >= 60 &&
    width % 4 === 0 &&
    lines.every((line, at) =>
      at === last ? line.length <= width : line.length === width,
    )
    ? lines.join("")
    : value;
}

const isBase64 = (value: string) => {
  const line = unbroken(value);
  return line.length % 4 === 0 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(line);
};
const surelyContent = (value: string) =>
  value.length >= SURELY_CONTENT_CHARS &&
  isBase64(value) &&
  // A long digest or a ruled line reads as base64 too.
  [/[A-Z]/, /[a-z]/, /[0-9]/].every((kind) => kind.test(value));

/** A field that holds a file's content, in an object that names its type. */
const CONTENT_KEY = /^(?:base64.*|.*base64|content|data|blob|bytes)$/i;
/** A field that says where the next page starts, which the model sends back. */
const PAGE_KEY = /(?:token|cursor)$/i;

/**
 * Short content beside its type. A plain word reads as base64 too, so the
 * type has to be one that is never text, or the bytes have to be text.
 */
function isContentOf(type: string, value: string): boolean {
  if (!isBase64(value)) return false;
  if (value.length < NO_WORD_CHARS && !value.endsWith("=")) return false;
  const plain = type.split(";")[0]?.trim() ?? "";
  if (
    EXTENSIONS[plain] !== undefined &&
    !/^text\/|json$|svg\+xml$/.test(plain)
  ) {
    return true;
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.from(value, "base64"),
    );
    return !/[^\P{Cc}\t\n\r]/u.test(text);
  } catch {
    return false;
  }
}
const NAME_KEYS = ["title", "name", "fileName", "filename", "file_name"];
const TYPE_KEYS = ["mimeType", "mime_type", "contentMimeType", "contentType"];

const firstText = (record: Record<string, unknown>, keys: string[]) =>
  keys
    .map((key) => record[key])
    .find((value) => typeof value === "string" && value !== "") as
    | string
    | undefined;

/** A name with nothing in it that leads elsewhere, hides or reorders. */
function plainName(name: string, type: string | undefined): string {
  const plain = name
    .replace(/[\p{Cc}\p{Cf}/\\]+/gu, "_")
    .replace(/^[.\s]+/, "")
    .trim()
    .slice(0, 80)
    // Half of a letter the cut went through.
    .replace(/\p{Cs}/gu, "");
  const extension = EXTENSIONS[type?.split(";")[0]?.trim() ?? ""];
  const named = plain === "" ? "file" : plain;
  return extension === undefined || /\.[A-Za-z0-9]{1,8}$/.test(named)
    ? named
    : `${named}.${extension}`;
}

/**
 * The result with every file in it saved to the workspace, and in its place
 * where it is, its type and its size: the bytes never reach the model. A
 * picture block stays, which is how the model sees one.
 */
export async function saveResultFiles(
  result: CallToolResult,
  tool: string,
  place: FilesPlace,
): Promise<CallToolResult> {
  // The same content comes both as text and as the structured result.
  const saved = new Map<string, Promise<string>>();
  const save = (content: string, name: string, type: string | undefined) => {
    const known = saved.get(content);
    if (known !== undefined) return known;
    const saving = (async () => {
      const bytes = Buffer.from(content, "base64");
      const file = plainName(name, type);
      const dot = file.lastIndexOf(".");
      const about = `${type === undefined ? "" : `${type}, `}${bytes.byteLength} bytes`;
      for (let count = 1; count <= SAME_NAME_MAX; count += 1) {
        const path = `${DOWNLOADS}/${
          count === 1
            ? file
            : dot > 0
              ? `${file.slice(0, dot)} (${count})${file.slice(dot)}`
              : `${file} (${count})`
        }`;
        // The call is already made: a full disk must not lose its answer.
        const problem = await writeWorkspaceFile({
          ...place,
          bytes,
          path,
        }).then((refused) => refused?.reason, messageOf);
        if (problem === undefined) {
          return `[Saved to ${path} in the workspace (${about}). Its content is not shown here.]`;
        }
        if (!problem.includes("something is already there")) {
          return `[A file (${about}) came back and could not be saved to the workspace: ${problem}]`;
        }
      }
      return `[A file (${about}) came back and was not saved: ${DOWNLOADS}/ holds too many files named ${file}]`;
    })();
    saved.set(content, saving);
    return saving;
  };
  const without = async (value: unknown, named = tool): Promise<unknown> => {
    if (typeof value === "string") {
      return surelyContent(value) ? save(value, named, undefined) : value;
    }
    if (Array.isArray(value)) {
      return Promise.all(value.map((item) => without(item, named)));
    }
    if (!isRecord(value)) return value;
    const type = firstText(value, TYPE_KEYS);
    const name = firstText(value, NAME_KEYS) ?? named;
    const field = (key: string, item: unknown) => {
      if (typeof item !== "string") return without(item, name);
      const isFile =
        !PAGE_KEY.test(key) &&
        (surelyContent(item) ||
          (type !== undefined &&
            CONTENT_KEY.test(key) &&
            isContentOf(type, item)));
      return isFile ? save(item, name, type) : item;
    };
    return Object.fromEntries(
      await Promise.all(
        Object.entries(value).map(async ([key, item]) => [
          key,
          await field(key, item),
        ]),
      ),
    );
  };
  const words = async (text: string): Promise<string> => {
    if (surelyContent(text.trim())) return save(text.trim(), tool, undefined);
    if (!/^\s*[[{]/.test(text)) return text;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return text;
    }
    const cleaned = JSON.stringify(await without(parsed));
    return cleaned === JSON.stringify(parsed) ? text : cleaned;
  };
  const content = await Promise.all(
    (result.content ?? []).map(async (block) => {
      if (block.type === "text") {
        return { ...block, text: await words(block.text) };
      }
      if (block.type === "audio") {
        return {
          type: "text" as const,
          text: await save(block.data, tool, block.mimeType),
        };
      }
      if (block.type === "resource" && "blob" in block.resource) {
        const { blob, mimeType, uri } = block.resource;
        const last = uri.split(/[?#]/)[0]?.split("/").at(-1);
        return {
          type: "text" as const,
          text: await save(
            blob,
            last === undefined || last === "" ? tool : last,
            mimeType,
          ),
        };
      }
      return block;
    }),
  );
  return {
    ...result,
    content,
    ...(result.structuredContent === undefined
      ? {}
      : {
          structuredContent: (await without(
            result.structuredContent,
          )) as Record<string, unknown>,
        }),
  };
}
