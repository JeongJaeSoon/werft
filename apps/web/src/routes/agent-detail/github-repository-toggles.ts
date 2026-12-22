import { useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import { queryKeysOf } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { useEffect, useRef, useState } from "react";
import { reasonCode } from "../../components/refusal.ts";
import { errorKey, type MessageKey, useI18n } from "../../i18n/i18n.tsx";
import { githubKey } from "./github-activity.ts";

export type RepositoryTarget =
  | { readonly ref: string }
  | {
      readonly installation_id: number;
      readonly github_repository_id: number;
    };

const REFUSALS: Partial<Record<string, MessageKey>> = {
  not_installed: "github.repo.pickHint",
  no_author_app: "github.repo.pickNoApp",
  name_held: "github.repo.pickNameHeld",
  settings_seed_unavailable: "github.repo.notPublished",
};

/** What the server confirmed for one switch: the revision it left behind. */
export type SavedSwitch = {
  readonly revision: number;
  readonly ref: string;
  readonly enabled: boolean;
};

/** Per agent and outside React: a remount still waits behind a request in flight. */
const queues = new Map<string, Promise<void>>();

const without = <V>(
  held: Readonly<Record<string, V>>,
  key: string,
): Record<string, V> => {
  const { [key]: _gone, ...rest } = held;
  return rest;
};

/**
 * One request per switch, run one after another for the whole agent: the
 * server keeps a single settings revision, so two at once would race for it.
 * A click shows at once (`wanted`) and goes back when refused, with the
 * reason in `errors`. A request carries the state asked for, never a flip of
 * what the server held when its turn came.
 */
export function useRepositoryToggles(
  agentId: string,
  onSaved?: (saved: SavedSwitch) => void,
) {
  const { client } = useWerft();
  // Read at call time so a request already in flight reports to the latest tab.
  const reportSaved = useRef(onSaved);
  reportSaved.current = onSaved;
  const cache = useQueryClient();
  const { t } = useI18n();
  const [wanted, setWanted] = useState<Readonly<Record<string, boolean>>>({});
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [pending, setPending] = useState(0);
  const newest = useRef(new Map<string, number>());
  const clicks = useRef(0);
  const kept = useRef(new Set<string>());
  // What the server last confirmed while the tab's re-read keeps failing: a
  // refused request goes back to this, not to the stale cache.
  const confirmed = useRef(new Map<string, boolean>());
  // The `ref` an earlier response gave for a row. The contract turns a
  // repository off by its ref only, and a row taken from an installation has
  // none until the server has answered for it.
  const refs = useRef(new Map<string, string>());

  useEffect(() => {
    const own = JSON.stringify(githubKey(client, agentId));
    return cache.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action.type !== "success") return;
      if (JSON.stringify(event.query.queryKey) !== own) return;
      confirmed.current.clear();
      if (kept.current.size === 0) return;
      const done = [...kept.current];
      kept.current.clear();
      setWanted((held) => done.reduce((rest, key) => without(rest, key), held));
    });
  }, [cache, client, agentId]);

  const refuse = (error: ApiError): string => {
    const reason = reasonCode(error) as string | undefined;
    const key = reason === undefined ? undefined : REFUSALS[reason];
    return t("agentGitHub.repositoryRefused", {
      reason: t(key ?? errorKey(error.code)),
    });
  };

  const toggle = (
    key: string,
    repository: RepositoryTarget,
    enabled: boolean,
  ) => {
    const click = ++clicks.current;
    newest.current.set(key, click);
    kept.current.delete(key);
    setWanted((held) => ({ ...held, [key]: enabled }));
    setErrors((held) => without(held, key));
    setPending((count) => count + 1);
    const queued = queues.get(agentId) ?? Promise.resolve();
    const next = queued.then(async () => {
      // An older request finishing must not clear a newer click on the row.
      const latest = () => newest.current.get(key) === click;
      try {
        // Chosen now, not at the click: a request ahead in the queue may be
        // the one that gives the row its ref.
        const known = refs.current.get(key);
        const answered = await unwrap(
          client.PUT("/v1/agents/{id}/github/repository-access", {
            params: { path: { id: agentId } },
            body: {
              // A row that already has a ref keeps it: it is the row's own.
              repository:
                !enabled && known !== undefined && !("ref" in repository)
                  ? { ref: known }
                  : repository,
              enabled,
            },
          }),
        );
        refs.current.set(key, answered.repository.ref);
        await cache.invalidateQueries({
          queryKey: githubKey(client, agentId),
        });
        const reread = cache.getQueryState(githubKey(client, agentId));
        // No receipt means the repository already was in that state and the
        // revision did not move: whatever raised it came from somewhere else.
        if (answered.receipt_id !== null) {
          reportSaved.current?.({
            revision: answered.settings_revision,
            ref: answered.repository.ref,
            enabled,
          });
        }
        // The save went through but the re-read failed: the cache still
        // holds the old value, so keep showing what was saved. Recorded even
        // when a newer click is queued: the server holds this value now.
        const rereadFailed = reread?.status === "error";
        if (rereadFailed) confirmed.current.set(key, enabled);
        if (latest()) {
          if (rereadFailed) kept.current.add(key);
          else setWanted((held) => without(held, key));
        }
      } catch (error) {
        const message = refuse(error as ApiError);
        if (latest()) {
          const known = confirmed.current.get(key);
          if (known === undefined) setWanted((held) => without(held, key));
          else {
            kept.current.add(key);
            setWanted((held) => ({ ...held, [key]: known }));
          }
          setErrors((held) => ({ ...held, [key]: message }));
        }
        await cache.invalidateQueries({
          queryKey: githubKey(client, agentId),
        });
      } finally {
        // The settings tab reads the linked repositories from agent detail.
        void cache.invalidateQueries({
          queryKey: queryKeysOf(client).agent(agentId),
          exact: true,
        });
        setPending((count) => count - 1);
      }
    });
    queues.set(agentId, next);
    void next.then(() => {
      if (queues.get(agentId) === next) queues.delete(agentId);
    });
  };

  return { wanted, errors, pending: pending > 0, toggle };
}
