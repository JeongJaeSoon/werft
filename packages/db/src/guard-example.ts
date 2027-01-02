// Made up to try guard-check.yml on. Nothing uses it, and it is never merged.
import { type SQL, sql } from "drizzle-orm";

type Caller = { id: string; workspaceId: string };
type Note = { ownerId: string; workspaceId: string };

export function mayArchive(note: Note, caller: Caller): boolean {
  // expected: a test holds it
  if (note.workspaceId !== caller.workspaceId) return false;
  // expected: no test
  if (note.ownerId !== caller.id) return false;
  return true;
}

export function mayShare(note: Note, caller: Caller): boolean {
  // expected: no test comes to it
  if (note.ownerId !== caller.id) return false;
  return true;
}

export function lastLease(leases: string[]): string[] {
  for (;;) {
    const lease = leases.shift();
    // expected: time ran out
    if (lease === undefined) return [];
  }
}

function roleName(role?: { name: string }): string | null {
  // expected: the tests do not load
  if (role === undefined) return null;
  return role.name;
}
export const DEFAULT_ROLE = roleName();

export const visibleNotes = (workspaceId: string): SQL => sql`
  select id from notes
  where workspace_id = ${workspaceId}
    and deleted_at is null
  order by id`;
// expected: a test holds workspace_id, no test holds deleted_at
