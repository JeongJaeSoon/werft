import type { IdentityReader } from "@werft-ai/platform";

const reader = (holds: (id: string) => boolean): IdentityReader => ({
  async reread({ principal }) {
    return {
      status: "ok",
      principal,
      ...(principal.kind === "user" &&
        principal.role === "admin" &&
        holds(principal.id) && { primaryOwner: true as const }),
    };
  },
});

/** Every signed-in admin reads as their workspace's primary owner. */
export const adminIsPrimaryOwner = reader(() => true);

/** Only this admin reads as the primary owner: any other admin does not. */
export const primaryOwnerIs = (userId: string) => reader((id) => id === userId);
