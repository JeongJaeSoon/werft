import type { IdentityReader } from "@werft-ai/platform";

/** Every signed-in admin reads as their workspace's primary owner. */
export const adminIsPrimaryOwner: IdentityReader = {
  async reread({ principal }) {
    return {
      status: "ok",
      principal,
      ...(principal.kind === "user" &&
        principal.role === "admin" && { primaryOwner: true as const }),
    };
  },
};
