import { describe, expect, test } from "bun:test";
import { GOOGLE_DRIVE_MCP, type McpFolder } from "@werft-ai/contracts";
import type { SessionTools } from "../../access-control/session-tools.ts";
import {
  type DocumentPlaceReader,
  documentPlacePart,
} from "../../extensions/builtin/index.ts";
import { documentPlaceOf } from "../../extensions/index.ts";
import type { WorkspaceMcpSessionState } from "../ports/workspace-mcp-egress.ts";
import { createDocumentPlaces } from "./document-places.ts";

const FOLDER: McpFolder = {
  id: "folder-1",
  name: "Sales",
  shared_drive: true,
  writable: true,
  readers: {
    anyone: false,
    domains: ["Example"],
    groups: ["Sales team"],
    people: 3,
  },
};
const CREATE = ["mcp__google-drive__create_file"];
const callable = { tools: CREATE, toolBlocks: {}, unlisted: [] };

const connected = (state: "active" | "needs_reauth" = "active") => ({
  state,
  generation: 1,
  authKind: "oauth" as const,
  ...callable,
});
const person = {
  userId: "person-1",
  generation: 1,
  authKind: "oauth" as const,
  ...callable,
};

type Scene = {
  answersIn: string[];
  state?: Partial<WorkspaceMcpSessionState>;
  folder?: McpFolder | null;
  tools?: SessionTools;
};

/** A session with the workspace's account connected, and `scene` over it. */
function placesIn({ answersIn, state, folder = FOLDER, tools }: Scene) {
  const read: unknown[] = [];
  const places = createDocumentPlaces({
    store: {
      sessionServers: async () => [
        { name: "tracker", url: "https://tracker.example.com/mcp" },
        { name: "google-drive", url: GOOGLE_DRIVE_MCP.url },
      ],
      sessionState: async () =>
        ({
          workspaceId: "w",
          agentId: "a",
          serverId: "s",
          available: true,
          connection: { state: "active", generation: 1 },
          authKind: "oauth",
          agentConnection: null,
          personConnection: null,
          ownAccountUnused: null,
          audience: null,
          requesterSlackKind: "member",
          attemptRequesters: "inside",
          routine: null,
          answersIn,
          ...callable,
          ...state,
        }) as unknown as WorkspaceMcpSessionState,
    },
    agentAccount: { guestsIn: async () => "absent", pause: async () => null },
    tools: async () => tools ?? { refused: null, shared: false },
    folderOf: async (_workspace, _server, subject) => {
      read.push(subject.kind);
      return folder;
    },
  });
  return { places, read };
}

const CALL = { sessionId: "s", attemptId: "t" };
const placeIn = async (scene: Scene, asked: "google" | "file" | "not_said") =>
  (await placesIn(scene).places.placeOf(CALL, asked))?.place;

const PUBLIC = ["public_channel"];
const PRIVATE = ["private_channel"];
const DM = ["dm"];
const inDm = (state: Partial<WorkspaceMcpSessionState>): Scene => ({
  answersIn: DM,
  state: { audience: { kind: "personal", insideAgent: true }, ...state },
});

describe("where a new spreadsheet or slides go", () => {
  test("unsaid, to the default folder in a public channel alone, and as a file anywhere else", async () => {
    for (const [answersIn, folder, place] of [
      [PUBLIC, FOLDER, "folder"],
      [PUBLIC, null, "file"],
      [PRIVATE, FOLDER, "file"],
      [PRIVATE, null, "file"],
      [DM, FOLDER, "file"],
      [DM, null, "file"],
      [["web"], FOLDER, "file"],
      [["private_channel", "public_channel"], FOLDER, "file"],
      [["unknown"], FOLDER, "file"],
      [[], FOLDER, "file"],
    ] as const) {
      const found = await placeIn(
        { answersIn: [...answersIn], folder },
        "not_said",
      );
      expect([answersIn, folder?.name, found?.in]).toEqual([
        answersIn,
        folder?.name,
        place,
      ]);
    }
  });

  test("what the person says wins wherever they say it", async () => {
    for (const answersIn of [PUBLIC, PRIVATE, DM]) {
      expect(await placeIn({ answersIn }, "file")).toEqual({
        in: "file",
        why: "asked",
      });
      expect(await placeIn({ answersIn }, "google")).toEqual({
        in: "folder",
        folder: FOLDER,
      });
      expect(await placeIn({ answersIn, folder: null }, "google")).toEqual({
        in: "ask_folder",
      });
    }
  });

  test("in a direct message with the person's own account, their own drive once they say Google", async () => {
    const scene = inDm({
      personConnection: person as never,
      agentConnection: connected() as never,
    });
    const { places, read } = placesIn(scene);
    expect((await places.placeOf(CALL, "google"))?.place).toEqual({
      in: "own_drive",
    });
    expect((await places.placeOf(CALL, "not_said"))?.place).toEqual({
      in: "file",
      why: "nothing_said",
    });
    expect(read).toEqual([]);
  });

  test("an account to be signed in to again is told, and no other is used", async () => {
    for (const [owner, scene] of [
      [
        "person",
        inDm({
          ownAccountUnused: { reason: "sign_in_again" },
          agentConnection: connected() as never,
        }),
      ],
      ["agent", inDm({ agentConnection: connected("needs_reauth") as never })],
      [
        "workspace",
        {
          answersIn: PUBLIC,
          state: { connection: { state: "needs_reauth", generation: 1 } },
        },
      ],
    ] as const) {
      expect(await placeIn(scene, "google")).toEqual({
        in: "file",
        why: { signInAgain: owner },
      });
    }
  });

  test("where Google cannot be used, a file and the reason", async () => {
    const at = (more: Omit<Scene, "answersIn">) =>
      placeIn({ answersIn: PUBLIC, ...more }, "google");
    for (const [scene, why] of [
      [{ state: { available: false } }, "no_account"],
      [{ state: { requesterSlackKind: "guest" } }, "no_account"],
      [{ state: { attemptRequesters: "outside" } }, "no_account"],
      [
        { state: { connection: { state: "none", generation: 0 } } },
        "no_account",
      ],
      [{ tools: { refused: "shared_tools_channel_off" } }, "off_here"],
      [{ state: { tools: [] } }, "tool_off"],
      [{ folder: { ...FOLDER, writable: false } }, "folder_closed"],
      [{ folder: null, state: { routine: { routine_id: "r" } } }, "no_folder"],
    ] as const) {
      expect(await at(scene as Omit<Scene, "answersIn">)).toEqual({
        in: "file",
        why,
      });
    }
    // Not known to be closed is not closed.
    expect((await at({ folder: { ...FOLDER, writable: null } }))?.in).toBe(
      "folder",
    );
  });

  test("a channel another organization shares is no public one, and only the workspace's folder is asked", async () => {
    const scene: Scene = {
      answersIn: PUBLIC,
      state: {
        agentConnection: connected() as never,
        audience: {
          kind: "channels",
          routine: false,
          channels: [
            {
              installationId: "i",
              channelId: "c",
              agentAccount: "on",
            },
          ],
        } as never,
      },
    };
    const alone = placesIn(scene);
    expect((await alone.places.placeOf(CALL, "not_said"))?.place.in).toBe(
      "folder",
    );
    expect(alone.read).toEqual(["agent"]);
    const { places, read } = placesIn({
      ...scene,
      tools: { refused: null, shared: true },
    });
    expect((await places.placeOf(CALL, "not_said"))?.place).toEqual({
      in: "file",
      why: "nothing_said",
    });
    expect(read).toEqual([]);
    expect((await places.placeOf(CALL, "google"))?.place.in).toBe("folder");
    expect(read).toEqual(["workspace"]);
  });

  test("the rule itself keeps an unasked file out of a folder others may open", () => {
    expect(
      documentPlaceOf({
        asked: "not_said",
        everyoneReads: false,
        unattended: false,
        account: { state: "ready", owner: "workspace", makes: true },
        folder: FOLDER,
      }).in,
    ).toBe("file");
  });
});

describe("the tool that says so", () => {
  const partOf = (places: DocumentPlaceReader) => documentPlacePart(places);
  const REQUEST = { ...CALL, requestId: "r" };
  const said = async (scene: Scene, asked: string) => {
    const [tool] = partOf(placesIn(scene).places).tools ?? [];
    const { content } = (await tool?.call({ asked_for: asked }, REQUEST)) ?? {};
    return content?.[0]?.text ?? "";
  };

  test("only a session that has Google Drive sees it and is told of it", async () => {
    const none = partOf({
      serverOf: async () => null,
      placeOf: async () => null,
    });
    expect(await none.instructions?.(REQUEST)).toBeNull();
    expect(await none.tools?.[0]?.availableTo?.(REQUEST)).toBe(false);
    const some = partOf(placesIn({ answersIn: PUBLIC }).places);
    expect(await some.instructions?.(REQUEST)).toContain("document_place");
    expect(await some.tools?.[0]?.availableTo?.(REQUEST)).toBe(true);
  });

  test("the folder, the call that makes it and who can open it are named", async () => {
    const text = await said({ answersIn: PUBLIC }, "not_said");
    expect(text).toContain('`parentId` "folder-1"');
    expect(text).toContain("mcp__google-drive__create_file");
    expect(text).toContain(
      "everyone at Example; the group Sales team; 3 given access",
    );
  });

  test("readers Google did not tell are told as not read, never as someone or nobody", async () => {
    const text = await said(
      { answersIn: PUBLIC, folder: { ...FOLDER, readers: null } },
      "google",
    );
    expect(text).toContain("could not be read");
    expect(text).not.toContain("as Google says now");
  });

  test("a private place is not told of the folder it does not use", async () => {
    for (const answersIn of [PRIVATE, DM]) {
      const text = await said({ answersIn }, "not_said");
      expect(text).not.toContain("Sales");
      expect(text).not.toContain("Google");
    }
  });
});
