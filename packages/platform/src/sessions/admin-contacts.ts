import type { AgentContact } from "../access-control/ports/credential-binding-store.ts";

/** The administrators a refusal names, and one link that writes to them all. */
export function adminContactsFrom(contacts: readonly AgentContact[]) {
  const admins = contacts.map((contact) => ({
    user_id: contact.userId,
    display_name: contact.displayName,
    email: contact.email,
  }));
  return {
    admins,
    admin_link:
      admins.length === 0
        ? null
        : `mailto:${admins.map((admin) => encodeURIComponent(admin.email)).join(",")}`,
  };
}
