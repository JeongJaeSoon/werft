import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { queryKeys } from "@werft-ai/core";
import { forgetDrafts } from "@werft-ai/react";

/**
 * Leaves for the login screen once the server has ended this browser's
 * session, and forgets what it read and the drafts typed in it. Only call it
 * after that: on any other failure the cookie still works, and saying "logged
 * out" would be a lie.
 */
export function useLeaveSignedOut(): () => Promise<void> {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return async () => {
    // Clear once the shell is gone: a shell still mounted refetches the
    // principal it reads into the emptied cache.
    await navigate({ to: "/login", search: { notice: "logged_out" } });
    // The login screen has just started reading the sign-in methods;
    // removing that query cancels the read and the screen never asks
    // again. They belong to no one, so they stay.
    queryClient.removeQueries({
      predicate: (query) => query.queryKey[0] !== queryKeys.loginMethods[0],
    });
    queryClient.getMutationCache().clear();
    forgetDrafts();
  };
}
