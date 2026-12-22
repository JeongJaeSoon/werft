/**
 * Fails when a pull request body names no 94S ticket. Bot authors are exempt.
 *
 * usage: PR_BODY=<body> PR_AUTHOR_TYPE=<user.type> PR_AUTHOR_LOGIN=<user.login> \
 *          bun .github/scripts/pr-ticket-ref.ts
 * exit:  0 the author is a bot or the body has `Fixes|Part of|Refs 94S-<n>`, 1 it does not
 */

const TICKET_REF = /\b(?:fixes|part of|refs) 94S-\d+\b/i;

export function hasTicketRef(body: string): boolean {
  return TICKET_REF.test(body);
}

export function isBotAuthor(type: string, login: string): boolean {
  return type === "Bot" || login.endsWith("[bot]");
}

if (import.meta.main) {
  if (
    isBotAuthor(
      process.env.PR_AUTHOR_TYPE ?? "",
      process.env.PR_AUTHOR_LOGIN ?? "",
    )
  ) {
    console.log("bot PR이라 티켓 검사 생략");
  } else if (!hasTicketRef(process.env.PR_BODY ?? "")) {
    console.error(
      "::error::PR body needs a line like `Fixes 94S-123`, `Part of 94S-123` or `Refs 94S-123`.",
    );
    process.exit(1);
  }
}
