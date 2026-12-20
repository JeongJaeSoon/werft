/**
 * Fails when a pull request body names no 94S ticket.
 *
 * usage: PR_BODY=<body> bun .github/scripts/pr-ticket-ref.ts
 * exit:  0 the body has `Fixes|Part of|Refs 94S-<n>`, 1 it does not
 */

const TICKET_REF = /\b(?:fixes|part of|refs) 94S-\d+\b/i;

export function hasTicketRef(body: string): boolean {
  return TICKET_REF.test(body);
}

if (import.meta.main && !hasTicketRef(process.env.PR_BODY ?? "")) {
  console.error(
    "::error::PR body needs a line like `Fixes 94S-123`, `Part of 94S-123` or `Refs 94S-123`.",
  );
  process.exit(1);
}
