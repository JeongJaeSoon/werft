import {
  agentIdParamsSchema,
  deleteMemoryFileLinesRequestSchema,
  deleteMemoryFileLinesResponseSchema,
  deleteMemoryFilesRequestSchema,
  deleteMemoryFilesResponseSchema,
  editMemoryFileRequestSchema,
  editMemoryFileResponseSchema,
  listConversationMemoryQuerySchema,
  listConversationMemoryResponseSchema,
  listMemoryFilesQuerySchema,
  listMemoryFilesResponseSchema,
  listMemoryUnplacedFilesResponseSchema,
  memoryFileChangeParamsSchema,
  memoryFileChangeResponseSchema,
  memoryFileParamsSchema,
  memoryFileResponseSchema,
  memoryUnplacedFileResponseSchema,
  moveMemoryFilesBackRequestSchema,
  moveMemoryFilesBackResponseSchema,
  moveMemoryFilesRequestSchema,
  moveMemoryFilesResponseSchema,
  previewMemoryFilesRequestSchema,
  previewMemoryFilesResponseSchema,
  revertMemoryFileRequestSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_AGENT_ID } from "../shared.ts";

const CHANGES_REVISION_PARAMETER = "The revision the change made.";

export const memoryFilesApi = defineApi({
  listMemoryFiles: {
    method: "get",
    path: "/v1/agents/{id}/memory/files",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The folders of an agent's memory the caller may read",
    description:
      "The folders of the agent's memory with every file in them, and where the agent uses which. Someone who manages the agent is given everyone's folder, the managing team's while they are among its readers, those of the private channels they are in now, and their own; anyone else who may see the agent is given only their own, made of their one-to-one conversations with it. A folder the caller may not read is not in the list and is not counted. `people_count` counts those the agent answers with the folder and `people` names the first 20 of them; it is null for a channel whose people are not known now. A private channel has two folders, `channel` while everyone in it is of the company and `shared_channel` while someone is not, and `in_use` says which of them is used now. `places` says, for each place the agent answers in, the folders it reads there (`reads`) and the one what it learns there goes to (`writes`); it is empty for someone who does not manage the agent. `q` keeps only the files with it in their path or text, whatever its case, and the folders that have one. No body: read one file at a time with `GET /v1/agents/{id}/memory/files/{document_id}`. Files in no folder are in `GET /v1/agents/{id}/memory/unplaced`. API keys are refused. It changes nothing.",
    auth: "session",
    query: listMemoryFilesQuerySchema,
    success: {
      status: 200,
      schema: listMemoryFilesResponseSchema,
      description: "The folders, their files, and where each is used.",
      example: {
        folders: [
          {
            id: "019a0000-0000-7000-8000-0000000000f1",
            kind: "everyone",
            team: null,
            channel: null,
            in_use: null,
            people_count: 1,
            people: [
              {
                id: "019a0000-0000-7000-8000-0000000000a1",
                name: "Dana Kim",
              },
            ],
            files: [
              {
                document_id: "019a0000-0000-7000-8000-0000000000d1",
                path: "notice-tone.md",
                revision: 3,
                name: "How notices are written",
                description: "Short, never an apology first",
                first_written_at: "2026-12-01T00:00:00.000Z",
                written_at: "2026-12-05T00:00:00.000Z",
                secret_lines: [],
              },
            ],
          },
        ],
        places: [
          {
            kind: "workspace",
            channel: null,
            reads: ["everyone"],
            writes: "everyone",
          },
        ],
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  getMemoryFile: {
    method: "get",
    path: "/v1/agents/{id}/memory/files/{document_id}",
    params: memoryFileParamsSchema,
    tag: "Agents",
    summary: "One file of an agent's memory, with its body and its changes",
    description:
      "A file `GET /v1/agents/{id}/memory/files` lists, with its `body` as it stands, front matter included, and what was done to it, newest first. `by` is the person who made a change, null for one a session made. `session` is the session that wrote a revision, null when the caller may not open it. A move's `folder` is where the file went, null when it went back to no folder and when the caller is not among the readers of that folder. `readable` is true when `GET /v1/agents/{id}/memory/files/{document_id}/changes/{revision}` answers what the change made of the text. 404 when the file is gone, is in no folder, or is not the caller's to see. API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: memoryFileResponseSchema,
      description: "The file, its body and its changes.",
      example: {
        document_id: "019a0000-0000-7000-8000-0000000000d1",
        folder_id: "019a0000-0000-7000-8000-0000000000f1",
        path: "notice-tone.md",
        revision: 3,
        name: "How notices are written",
        description: "Short, never an apology first",
        first_written_at: "2026-12-01T00:00:00.000Z",
        written_at: "2026-12-05T00:00:00.000Z",
        secret_lines: [],
        body: "---\nname: How notices are written\ndescription: Short, never an apology first\n---\n- One thing in each sentence\n",
        changes: [
          {
            change: "edited",
            at: "2026-12-05T00:00:00.000Z",
            revision: 3,
            by: {
              id: "019a0000-0000-7000-8000-0000000000a1",
              name: "Dana Kim",
            },
            session: null,
            parts: null,
            folder: null,
            readable: true,
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
  getMemoryFileChange: {
    method: "get",
    path: "/v1/agents/{id}/memory/files/{document_id}/changes/{revision}",
    params: memoryFileChangeParamsSchema,
    parameters: { revision: CHANGES_REVISION_PARAMETER },
    tag: "Agents",
    summary: "What one change made of an agent's memory file",
    description:
      "The file's text `before` and `after` the change that made `revision`, front matter included, for one whose `readable` is true in `GET /v1/agents/{id}/memory/files/{document_id}`. `current` is the text now, null when that is `after`, and the `revision` answered is the file's now: a revert names it. A secret in any of them is masked, and `before_has_secret` is true when `before` holds one, which cannot be brought back. 404 for any other revision, and when the file is gone, is in no folder, or is not the caller's to see. API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: memoryFileChangeResponseSchema,
      description: "The texts on either side of the change.",
      example: {
        document_id: "019a0000-0000-7000-8000-0000000000d1",
        revision: 3,
        before: "- Deploy on Tuesdays\n",
        after: "- Deploy on Wednesdays\n",
        current: null,
        before_has_secret: false,
      },
    },
    errors: [401, 403, 404, 503],
  },
  revertMemoryFile: {
    method: "post",
    path: "/v1/agents/{id}/memory/files/{document_id}/changes/{revision}/revert",
    params: memoryFileChangeParamsSchema,
    parameters: { revision: CHANGES_REVISION_PARAMETER },
    tag: "Agents",
    summary: "Put an agent's memory file back to before a change",
    description:
      "Writes the text from before the change that made `revision` as the file's next revision, which sessions that start from then on are handed. Later changes go with it, and the revert is a change of its own that can be reverted. The body's `revision` is the one the file was shown at: a file written since is 409 `REVISION_CONFLICT` with `details.reason_code` `file_changed`, and nothing is written. A text with a secret in it, or one the folder has no room for, is 400 with `details.reason_code` `secret` or `folder_size`, and `size` or `check_failed` as for `PUT /v1/agents/{id}/memory/files/{document_id}`. When the file has that text already nothing is written and the answer is the revision there is. A session running now that was handed the file does not write back the lines this took out. A `revert_memory_file` receipt records it, with the file's id, revisions and body hash, never its text or path. For whoever may read the file; API keys are refused.",
    auth: "session",
    idempotent: false,
    body: revertMemoryFileRequestSchema,
    bodyAfterAccess: true,
    requestExample: { revision: 3 },
    success: {
      status: 200,
      schema: editMemoryFileResponseSchema,
      description: "The file's revision now.",
      example: {
        document_id: "019a0000-0000-7000-8000-0000000000d1",
        revision: 4,
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Here the file was written since it was read (`details.reason_code: file_changed`).",
    },
  },
  editMemoryFile: {
    method: "put",
    path: "/v1/agents/{id}/memory/files/{document_id}",
    params: memoryFileParamsSchema,
    tag: "Agents",
    summary: "Change the text of an agent's memory file",
    description:
      "Writes `body` as the file's next revision, which sessions that start from then on are handed. `revision` is the one the text was made from: a file written since is 409 `REVISION_CONFLICT` with `details.reason_code` `file_changed`, and nothing is written. A body with a secret in it, an empty or too long one, or one the folder has no room for is 400 with `details.reason_code` `secret`, `size` or `folder_size`, `head` when the file's name and description at the top no longer sit between two `---` lines, and `check_failed` when it could not be checked. With `secret`, `details.lines` has the number of every line of `body` that holds a part of one, counted from 1, and never the value. The same text again writes nothing and answers the revision there is. Earlier revisions keep their text: to delete what a file says, use `POST /v1/agents/{id}/memory/files/{document_id}/delete-lines`. An `edit_memory_file` receipt records it, with the file's id, revisions and body hashes, never its text or path. For whoever may read the file; API keys are refused.",
    auth: "session",
    idempotent: false,
    body: editMemoryFileRequestSchema,
    requestExample: {
      revision: 3,
      body: "- One thing in each sentence\n- Say what to do next\n",
    },
    success: {
      status: 200,
      schema: editMemoryFileResponseSchema,
      description: "The file's revision now.",
      example: {
        document_id: "019a0000-0000-7000-8000-0000000000d1",
        revision: 4,
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Here the file was written since it was read (`details.reason_code: file_changed`).",
    },
  },
  deleteMemoryFileLines: {
    method: "post",
    path: "/v1/agents/{id}/memory/files/{document_id}/delete-lines",
    params: memoryFileParamsSchema,
    tag: "Agents",
    summary: "Delete part of an agent's memory file, for good",
    description:
      "Writes the file without the `lines` of `revision`'s body, counted from 1, and erases the text of its every other revision; there is no way back. A line of the front matter, or one the body does not have, is 400 with `details.reason_code` `no_such_line`. When nothing is left the file is deleted, and `revision` is null. A file written since `revision` is 409 `REVISION_CONFLICT` with `details.reason_code` `file_changed`, and nothing is deleted. A session running now that was handed the file knows it until it ends; what it writes back to the file is taken without the deleted lines. The records of the sessions that read the file keep what they read. A `delete_memory_file_lines` receipt records it, with the file's id, revisions and body hashes, never its text or path. The deletion is first recorded in the object store, so that it is made again when a database backup from before it is restored; when that record cannot be written, nothing is deleted and the answer is 503 `BACKEND_UNAVAILABLE` with `details.reason_code` `deletion_record_not_written`, or `deletion_record_unconfirmed` when it is not known whether the store has it. For whoever may read the file; API keys are refused.",
    auth: "session",
    idempotent: false,
    body: deleteMemoryFileLinesRequestSchema,
    requestExample: { revision: 4, lines: [2] },
    success: {
      status: 200,
      schema: deleteMemoryFileLinesResponseSchema,
      description: "The file's revision now, or null when it is deleted.",
      example: {
        document_id: "019a0000-0000-7000-8000-0000000000d1",
        revision: 5,
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Here the file was written since it was read (`details.reason_code: file_changed`).",
    },
  },
  listConversationMemory: {
    method: "get",
    path: "/v1/workspace/conversation-memory",
    tag: "Agents",
    summary: "The memory files a conversation wrote or changed",
    description:
      "Signed in. `conversation` names one, as in `GET /v1/workspace/conversation-hiding-preview`, hidden or not. Answers the memory files that its sessions, and those that carry them on, wrote or changed, of every agent in it and newest first; where each has been moved since, and whether a person edited it, makes no difference. Only sessions the caller may see count, and only files they may read are listed: read one with `GET /v1/agents/{id}/memory/files/{document_id}`, or with `…/memory/unplaced/{document_id}` where `folder_id` is null, and delete with `POST /v1/agents/{id}/memory/files/delete`. A file is listed whole: other conversations may have written in it too. The index file an agent wrote itself is not listed. `may_be_incomplete` is always true: a file from before Werft recorded which session wrote it, or one the caller may not read, is not listed and not hinted at. A conversation that is not there, or that the caller may not see, answers with no files, as one that wrote none does. API keys are refused. It changes nothing.",
    auth: "session",
    query: listConversationMemoryQuerySchema,
    success: {
      status: 200,
      schema: listConversationMemoryResponseSchema,
      description: "The files the caller may read.",
      example: {
        files: [
          {
            document_id: "019a0000-0000-7000-8000-0000000000d1",
            path: "notice-tone.md",
            revision: 3,
            name: "How notices are written",
            description: "Short, never an apology first",
            first_written_at: "2026-10-01T09:00:00.000Z",
            written_at: "2026-10-02T09:00:00.000Z",
            secret_lines: [],
            agent: { id: EXAMPLE_AGENT_ID, name: "Notices" },
            folder_id: "019a0000-0000-7000-8000-0000000000f1",
          },
        ],
        may_be_incomplete: true,
      },
    },
    errors: [400, 401, 403, 503],
  },
  listMemoryUnplacedFiles: {
    method: "get",
    path: "/v1/agents/{id}/memory/unplaced",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The agent's memory files that no folder could be chosen for",
    description:
      "The files of the agent's memory from before it had folders that are in none of them, newest first, all in one answer (an agent had one folder of at most 200 files). No session reads them until someone moves them to a folder. `revision` is the file's current one, which moving and deleting name. `name` and `description` are those of the file's front matter, null for none. `movable` is false for a file that can only be read and deleted. A file the caller may not be told of is not in the list and is not counted. No body: read one file at a time with `GET /v1/agents/{id}/memory/unplaced/{document_id}`. Someone who does not manage the agent is given only the files of their own one-to-one conversations with it. API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: listMemoryUnplacedFilesResponseSchema,
      description: "The files in no folder.",
      example: {
        files: [
          {
            document_id: "019a0000-0000-7000-8000-0000000000d1",
            path: "notice-tone.md",
            revision: 3,
            name: "How notices are written",
            description: "Short, never an apology first",
            secret_lines: [],
            movable: true,
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
  getMemoryUnplacedFile: {
    method: "get",
    path: "/v1/agents/{id}/memory/unplaced/{document_id}",
    params: memoryFileParamsSchema,
    tag: "Agents",
    summary: "One memory file that is in no folder, with its body",
    description:
      "A file `GET /v1/agents/{id}/memory/unplaced` lists, with its `body` as it stands, front matter included. 404 when it is in a folder by now, is gone, or is not the caller's to see. API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: memoryUnplacedFileResponseSchema,
      description: "The file and its body.",
      example: {
        document_id: "019a0000-0000-7000-8000-0000000000d1",
        path: "notice-tone.md",
        revision: 3,
        name: "How notices are written",
        description: "Short, never an apology first",
        secret_lines: [],
        movable: true,
        body: "---\nname: How notices are written\ndescription: Short, never an apology first\n---\n- One thing in each sentence\n",
      },
    },
    errors: [401, 403, 404, 503],
  },
  previewMemoryFiles: {
    method: "post",
    path: "/v1/agents/{id}/memory/files/preview",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Who would hear memory files, and which sessions have them",
    description:
      "What to know before moving or deleting the files of `document_ids`, in a folder or in none. `destinations` are the folders they can be moved to: `everyone`'s, used when the agent answers any member; the managing `team`'s, used only when it answers those inside the agent; the one of a private channel, for files all learned in it, to someone who is in it now; and the caller's own (`person`), for files all from their one-to-one conversations. `people_count` counts those the agent would answer with the files there, `gained_count` those of them it does not use one of the files for now, and `lost_count` those it uses one for now and would no more; `people`, `gained` and `lost` name the first 20 of each. `notices` are the lines the private channels the files were learned in are told once the files are moved there; `text` is null for a channel shared with another organization while `shared_channel_calls` is off, which is told nothing. `plain` is true for one that leaves out who moved them and where to, which is sent unless everyone in the channel is known to be of the company as it is sent. `running_sessions` counts the sessions running now that were handed one of the files: each knows it until it ends. An id that is not the caller's to see counts for nothing. API keys are refused. It changes nothing.",
    auth: "session",
    idempotent: false,
    body: previewMemoryFilesRequestSchema,
    requestExample: {
      document_ids: ["019a0000-0000-7000-8000-0000000000d1"],
    },
    success: {
      status: 200,
      schema: previewMemoryFilesResponseSchema,
      description: "The folders, who hears them, and the running sessions.",
      example: {
        destinations: [
          {
            kind: "team",
            team_id: "019a0000-0000-7000-8000-0000000000c1",
            team_name: "Payments",
            people_count: 1,
            people: [
              {
                id: "019a0000-0000-7000-8000-0000000000a1",
                name: "Dana Kim",
              },
            ],
            gained_count: 1,
            gained: [
              {
                id: "019a0000-0000-7000-8000-0000000000a1",
                name: "Dana Kim",
              },
            ],
            lost_count: 0,
            lost: [],
            notices: [],
          },
        ],
        running_sessions: 0,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  moveMemoryFiles: {
    method: "post",
    path: "/v1/agents/{id}/memory/files/move",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Move memory files to a folder",
    description:
      "Puts files in one of the folders `POST /v1/agents/{id}/memory/files/preview` answers for them, which sessions that start from then on read there and no more where the files were. Each file is judged on its own and answered in the order given: one that was moved has the `receipt_id` of its `move_memory_file` receipt, which `POST /v1/agents/{id}/memory/files/move-back` takes, and one that is there already has null in both; one that was left as it was says why in `refused`: `changed` (it has another current revision than the `revision` given), `not_found` (gone, or not the caller's to see), `not_movable` (not to that folder), `name_taken` (the folder has a file of its path) or `no_room`. The file's text and revisions are not touched. A private channel the files were learned in is told of it in one line, and `notices` answers each of those channels: `told` is false for one that is told nothing: one shared with another organization while `shared_channel_calls` is off, or any while the channel, the agent or the workspace is under an emergency stop. That is judged again just before the line is sent, and the receipts keep how many channels were told (`told_channels`) and how many were not because `shared_channel_calls` is off (`posting_off_channels`), for whoever is in every private channel the file came from. A `team_id` that is not the team managing the agent now is 409 `REVISION_CONFLICT` with `details.reason_code` `team_changed`, and nothing is moved. API keys are refused.",
    auth: "session",
    idempotent: false,
    body: moveMemoryFilesRequestSchema,
    requestExample: {
      to: { kind: "team", team_id: "019a0000-0000-7000-8000-0000000000c1" },
      files: [
        { document_id: "019a0000-0000-7000-8000-0000000000d1", revision: 3 },
      ],
    },
    success: {
      status: 200,
      schema: moveMemoryFilesResponseSchema,
      description: "What became of each file.",
      example: {
        files: [
          {
            document_id: "019a0000-0000-7000-8000-0000000000d1",
            receipt_id: "019a0000-0000-7000-8000-0000000000f1",
            refused: null,
          },
        ],
        notices: [
          {
            channel: {
              slack_team_id: "T0123456789",
              channel_id: "C0123456789",
              name: "incident-response",
            },
            told: true,
          },
        ],
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    errorNotes: {
      REVISION_CONFLICT:
        "Here another team manages the agent now (`details.reason_code: team_changed`).",
    },
  },
  moveMemoryFilesBack: {
    method: "post",
    path: "/v1/agents/{id}/memory/files/move-back",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Put moved memory files back where they were",
    description:
      "Undoes moves by their `receipt_ids`: each file is in the folder it was moved from again, or in none, and a `move_memory_file_back` receipt records it. A file written since it was moved, or moved again, stays where it is and is answered `changed`; one that is gone, or not the caller's to see, `not_found`; one whose folder has another file of its path by now `name_taken`, or has no room, `no_room`. A private channel the files were learned in is told of this too, or not, and answered in `notices`, as for the move. Answers already given are not taken back, and a session running now knows the file until it ends. API keys are refused.",
    auth: "session",
    idempotent: false,
    body: moveMemoryFilesBackRequestSchema,
    requestExample: {
      receipt_ids: ["019a0000-0000-7000-8000-0000000000f1"],
    },
    success: {
      status: 200,
      schema: moveMemoryFilesBackResponseSchema,
      description: "What became of each move.",
      example: {
        files: [
          {
            receipt_id: "019a0000-0000-7000-8000-0000000000f1",
            refused: null,
          },
        ],
        notices: [],
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  deleteMemoryFiles: {
    method: "post",
    path: "/v1/agents/{id}/memory/files/delete",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Delete an agent's memory files, for good",
    description:
      "Deletes the files with every revision; there is no way back. Each is answered in the order given: null in `refused` for one that is deleted, `changed` for one with another current revision than the `revision` given, `not_found` for one that is gone or not the caller's to see. A `purge_memory_file` receipt records each, with its id and a hash of its body, never its text or path. A session running now that was handed the file knows it until it ends, and what it makes of the file is not taken. The deletion is first recorded in the object store, so that it is made again when a database backup from before it is restored; when that record cannot be written, nothing is deleted and the answer is 503 `BACKEND_UNAVAILABLE` with `details.reason_code` `deletion_record_not_written`, or `deletion_record_unconfirmed` when it is not known whether the store has it. For whoever may read the files; API keys are refused.",
    auth: "session",
    idempotent: false,
    body: deleteMemoryFilesRequestSchema,
    requestExample: {
      files: [
        { document_id: "019a0000-0000-7000-8000-0000000000d1", revision: 3 },
      ],
    },
    success: {
      status: 200,
      schema: deleteMemoryFilesResponseSchema,
      description: "What became of each file.",
      example: {
        files: [
          {
            document_id: "019a0000-0000-7000-8000-0000000000d1",
            refused: null,
          },
        ],
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
});
