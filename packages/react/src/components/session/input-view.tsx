import { type PendingRequest, WORKSPACE_ROOT } from "@werft-ai/contracts";
import { CodeBlock, KeyValueList, Text } from "@werft-ai/ui";
import type { JSX } from "react";

import { inputText } from "./input-text.ts";

type PermissionRequest = Extract<PendingRequest, { kind: "permission" }>;

/** The names of a tool request's values, in the screen's language. */
export interface InputViewNames {
  readonly tool: string;
  readonly change: string;
  readonly reason: string;
  readonly title: string;
  readonly openedBy: string;
  /** The folder the call was made in; without it no such row shows. */
  readonly folder?:
    | {
        readonly label: string;
        /** Words the workspace's own top folder. */
        readonly root: string;
        /** Words a place outside the workspace. */
        readonly outside: string;
      }
    | undefined;
}

type FolderNames = NonNullable<InputViewNames["folder"]>;

export const folderText = (folder: string | null, names: FolderNames) =>
  folder === null
    ? names.outside
    : folder === WORKSPACE_ROOT
      ? names.root
      : folder;

/**
 * The folder the call was made in, for a card or a row that folds its input:
 * who allows it reads it without opening that. Its `InputView` is then given
 * no `folder` name, so it is not said twice.
 */
export function FolderLine({
  request,
  names,
}: {
  readonly request: PermissionRequest;
  readonly names: InputViewNames;
}): JSX.Element | null {
  const folder = request.summary?.folder;
  if (folder === undefined || names.folder === undefined) return null;
  return (
    <Text
      variant="meta"
      data-slot="folder-line"
      className="[overflow-wrap:anywhere]"
    >
      {names.folder.label}{" "}
      <span className="text-foreground">
        {folderText(folder, names.folder)}
      </span>
    </Text>
  );
}

/**
 * A tool request's input: its values by name, then the raw input, because the
 * target line above may cut a long command short.
 */
export function InputView({
  request,
  names,
}: {
  readonly request: PermissionRequest;
  readonly names: InputViewNames;
}): JSX.Element {
  const details = request.summary?.details ?? [];
  const folder = request.summary?.folder;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <KeyValueList
        variant="grid"
        className="grid-cols-[max-content_minmax(0,1fr)] gap-x-6"
        items={[
          {
            id: "tool",
            label: names.tool,
            value: (
              <span className="font-mono text-caption [overflow-wrap:anywhere]">
                {request.tool}
              </span>
            ),
          },
          ...(folder === undefined || names.folder === undefined
            ? []
            : [
                {
                  id: "folder",
                  label: names.folder.label,
                  value: (
                    <span className="[overflow-wrap:anywhere]">
                      {folderText(folder, names.folder)}
                    </span>
                  ),
                },
              ]),
          ...details.map(({ name, value }) => ({
            id: name,
            label: names[name],
            value: <span className="[overflow-wrap:anywhere]">{value}</span>,
          })),
        ]}
      />
      <CodeBlock className="max-h-60 overflow-y-auto">
        {inputText(request.input, request.tool)}
      </CodeBlock>
    </div>
  );
}
