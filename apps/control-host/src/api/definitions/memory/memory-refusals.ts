import {
  agentIdParamsSchema,
  eraseMemoryRevisionParamsSchema,
  eraseMemoryRevisionResponseSchema,
  listMemoryHarvestRefusalsQuerySchema,
  listMemoryHarvestRefusalsResponseSchema,
  listMemoryHeldRevisionsQuerySchema,
  listMemoryHeldRevisionsResponseSchema,
  memoryHeldRevisionResponseSchema,
  memoryIndexResponseSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";

const DOCUMENT_ID_REVISION_PARAMETER = "The revision's number.";

export const memoryRefusalsApi = defineApi({
  listMemoryHarvestRefusals: {
    method: "get",
    path: "/v1/agents/{id}/memory/refusals",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary:
      "What harvests left out of the agent's memory folder, newest first",
    description:
      "The files a turn's harvest did not take into the agent's memory folder, and the turns refused whole, newest `last_at` first (ties by path, then by the body's hash, descending), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400. One item stands for one path and body: the same body refused again moves its `last_at` and takes the latest `reason`; `first_at` stays. `path` is as the refusal recorded it: relative to the folder, cut to 200 characters, a control character written as the `%XX` of its UTF-8 bytes, a name that is no UTF-8 written with `%XX` too, a directory ending in `/`, and `(turn)` for a turn refused whole, whose `reason` is why (`no_turn`, `other_agent`, `memory_off`, `memory_not_mounted` or `turn_not_read_write`). A file's `reason` is `path`, `size`, `file_count`, `folder_size`, `secret`, `variable_value`, `sources_overflow`, `source_deleted` or `check_failed`. A `size` refusal's `cause` says which body was over 32 KiB: `handed_in` (the body the turn handed in, or only its name for being over), `merged` (the body merged with another session's changes) or `held_apart` (the turn's body, kept as a revision beside the folder's file; see `GET /v1/agents/{id}/memory/held`); it is null for every other reason, and for a row recorded before the cause was. The body and its hash are never returned, nor the file's size. Owners and the agent's managers; API keys are refused. It changes nothing.",
    auth: "session",
    query: named(
      "ListMemoryHarvestRefusalsQuery",
      listMemoryHarvestRefusalsQuerySchema,
    ),
    success: {
      status: 200,
      schema: listMemoryHarvestRefusalsResponseSchema,
      description: "A page of the agent's harvest refusals.",
      example: {
        items: [
          {
            path: "(turn)",
            reason: "turn_not_read_write",
            cause: null,
            first_at: "2026-12-03T00:00:09.000Z",
            last_at: "2026-12-03T00:00:09.000Z",
          },
          {
            path: "notes/big.md",
            reason: "size",
            cause: "merged",
            first_at: "2026-12-02T00:00:00.000Z",
            last_at: "2026-12-02T00:00:05.000Z",
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  listMemoryHeldRevisions: {
    method: "get",
    path: "/v1/agents/{id}/memory/held",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Revisions held outside the agent's memory folder, newest first",
    description:
      "Revisions of the agent's memory files that a harvest wrote but did not put in the folder, newest `created_at` first (ties by document, then by revision, descending), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor` for the next page; it is null on the last one. A cursor that does not decode to a position in that order answers 400. `cause` is `held_apart` for a turn's file that could not be lined up with what another session wrote to it since (the folder keeps the other session's file), or `instructions` for one held for text that looks like instructions or hidden characters. `session_id` and `turn_id` name the turn whose harvest wrote it; both are null when none is named or you cannot see the session. No body: read one revision at a time with `GET /v1/agents/{id}/memory/held/{document_id}/{revision}`. Nothing here lets a revision into the folder. Owners and the agent's managers; API keys are refused. It changes nothing.",
    auth: "session",
    query: named(
      "ListMemoryHeldRevisionsQuery",
      listMemoryHeldRevisionsQuerySchema,
    ),
    success: {
      status: 200,
      schema: listMemoryHeldRevisionsResponseSchema,
      description: "A page of the agent's held revisions.",
      example: {
        items: [
          {
            document_id: "019a0000-0000-7000-8000-0000000000d1",
            path: "notes/plan.md",
            revision: 4,
            cause: "held_apart",
            session_id: "019a0000-0000-7000-8000-0000000000e1",
            turn_id: 2,
            created_at: "2026-12-03T00:00:09.000Z",
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  getMemoryHeldRevision: {
    method: "get",
    path: "/v1/agents/{id}/memory/held/{document_id}/{revision}",
    params: eraseMemoryRevisionParamsSchema,
    parameters: {
      document_id:
        "The memory file's id, as GET /v1/agents/{id}/memory/held gives it.",
      revision: DOCUMENT_ID_REVISION_PARAMETER,
    },
    tag: "Agents",
    summary:
      "One revision held outside the agent's memory folder, with its body",
    description:
      "The held revision `GET /v1/agents/{id}/memory/held` lists, with its `body` as the harvest wrote it. 404 when the agent's folder holds no such revision apart, including one since let in. Nothing here lets it in. Owners and the agent's managers; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: memoryHeldRevisionResponseSchema,
      description: "The held revision and its body.",
      example: {
        document_id: "019a0000-0000-7000-8000-0000000000d1",
        path: "notes/plan.md",
        revision: 4,
        cause: "held_apart",
        session_id: "019a0000-0000-7000-8000-0000000000e1",
        turn_id: 2,
        created_at: "2026-12-03T00:00:09.000Z",
        body: "# Plan\n- ship the release on Friday\n",
      },
    },
    errors: [401, 403, 404, 503],
  },
  getMemoryIndex: {
    method: "get",
    path: "/v1/agents/{id}/memory/index",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "How long the agent's MEMORY.md is against what a session loads",
    description:
      "The size of the agent's index file `MEMORY.md` as the folder holds it: `bytes` in UTF-8, and, of the file with its ends trimmed as the engine counts them, `lines` and `length` in UTF-16 code units (a character outside the Basic Multilingual Plane, such as an emoji, counts two). `over` when it is past 200 lines or a `length` of 24,000, beyond which a session loads only its beginning. `index` is null when the folder has no `MEMORY.md`. Never the body. Owners and the agent's managers; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: memoryIndexResponseSchema,
      description: "The index file's size, or null.",
      example: {
        index: { bytes: 25600, length: 25440, lines: 160, over: true },
      },
    },
    errors: [401, 403, 404, 503],
  },
  eraseMemoryRevision: {
    method: "post",
    path: "/v1/agents/{id}/memory/revisions/{document_id}/{revision}/erase",
    params: eraseMemoryRevisionParamsSchema,
    parameters: {
      document_id:
        "The memory file's id, as GET /v1/agents/{id}/memory/held gives it.",
      revision: DOCUMENT_ID_REVISION_PARAMETER,
    },
    tag: "Agents",
    summary: "Erase the text of an earlier revision of an agent's memory file",
    description:
      "Erases the text of one revision of an agent's memory file that is not the file's current revision. Its body is overwritten in the database with nothing and its unmerged lines are dropped, so no read carries it again: `GET /v1/agents/{id}/memory/held/{document_id}/{revision}` answers an empty `body`, and a harvest request a worker sends again is answered without it. The revision keeps its place: its number, time and author, and the hash of its body (never returned; a short body can still be confirmed by hashing a guess). `erased_at` and `erased_by` say when and who, here and in `GET /v1/agents/{id}/memory/held`, and one receipt `erase_memory_revision` records the erasure with the file's id and the revision number only. Asking again answers the first erasure and writes no second receipt. The file's current revision is refused with 409; a revision the agent's folder does not have is 404. The erasure is first recorded in the object store, so that it is made again when a database backup from before it is restored; the record names the file's id and the revision, never the text or the person. When the object store refuses that record, nothing is erased and the answer is 503 `BACKEND_UNAVAILABLE` with `details.reason_code` `deletion_record_not_written`. When the store does not answer within 4 seconds, or it is not known whether it has the record, the answer is the same 503 with `deletion_record_unconfirmed`: the text is still there, and the API erases it when it next starts if the record was stored. The same call can be sent again after either. An installation without an object store keeps no such record. `erased_by` is null when the text was erased again after a restore. What this does not reach: the records of the sessions that read the revision keep what the engine read (their events and checkpoints; deleting the session or its retention period removes them), the memory folder of an attempt running now keeps it until the attempt ends, and database backups, WAL and rows not yet vacuumed keep it until they are rotated. Owners and the agent's managers; API keys are refused.",
    auth: "session",
    idempotent: false,
    success: {
      status: 200,
      schema: eraseMemoryRevisionResponseSchema,
      description:
        "The revision, with when and by whom its text was erased. `erased_by` is null for one erased again after a restore.",
      example: {
        document_id: "019a0000-0000-7000-8000-0000000000d1",
        revision: 4,
        erased_at: "2026-12-05T00:00:09.000Z",
        erased_by: {
          id: "019a0000-0000-7000-8000-0000000000a1",
          name: "Dana Kim",
        },
      },
    },
    errors: [401, 403, 404, 409, 503],
    errorCodes: { 409: ["MEMORY_REVISION_CURRENT"] },
  },
});
