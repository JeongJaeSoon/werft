/**
 * What a credential route says where Werft itself refuses or fails. An agent
 * reads the body on the MCP and packages routes, so those get the one error
 * shape; the engine, git and the worker read the others, as words.
 */
import {
  type AgentError,
  agentError,
  WERFT_ERROR_HEADER,
} from "@werft-ai/contracts/agent-error";
import type { EgressPurpose } from "./purposes.ts";

export type Said = string | AgentError;

const TOLD = new WeakMap<Response, AgentError>();

/** `response`, known as the one that tells an agent `error`. */
export function tells(response: Response, error: AgentError): Response {
  TOLD.set(response, error);
  response.headers.set(WERFT_ERROR_HEADER, "1");
  return response;
}

/** What the answer tells an agent; undefined for any other. */
export const toldIn = (response: Response): AgentError | undefined =>
  TOLD.get(response);

/** `response` in place of `from`: tells what it told, or is marked another server's. */
export function passesOn(response: Response, from: Response): Response {
  const told = toldIn(from);
  if (told !== undefined) return tells(response, told);
  response.headers.set(WERFT_ERROR_HEADER, "0");
  return response;
}

const SERVER: Partial<Record<EgressPurpose, string>> = {
  mcp: "this MCP server",
  packages: "the package registry",
};

type Case = "busy" | "too_large" | "unchecked" | "unconnected" | "unanswered";

/** The error for the agent, or `words` on a route no agent reads. */
export function saidOf(
  about: Case,
  purpose: EgressPurpose | undefined,
  words: string,
): Said {
  const host = purpose && SERVER[purpose];
  if (host === undefined) return words;
  switch (about) {
    case "busy":
      return agentError("WERFT_BUSY");
    case "too_large":
      return agentError("BAD_REQUEST", {
        fill: { problem: "The request is larger than Werft carries." },
      });
    case "unchecked":
      return agentError("ADDRESS_NOT_CHECKED", { fill: { host } });
    case "unconnected":
      return agentError("ADDRESS_NOT_CONNECTED", { fill: { host } });
    case "unanswered":
      return purpose === "mcp"
        ? agentError("MCP_UNANSWERED")
        : agentError("ADDRESS_UNREACHED", {
            fill: { host },
            next: "retry_later",
          });
  }
}

/** Where the route would go is no address a session may reach. */
export function reservedSaid(purpose: EgressPurpose, words: string): Said {
  if (purpose === "mcp") {
    return agentError("MCP_SERVER_UNAVAILABLE", {
      who: "workspace_owner",
      where: "workspace_mcp",
    });
  }
  return purpose === "packages" || purpose === "repository"
    ? agentError("ADDRESS_RESERVED", {
        fill: { host: SERVER[purpose] ?? "the git server" },
      })
    : words;
}

/** The authorizer does not serve this at all, so asking again changes nothing. */
export const unservedSaid = (purpose: EgressPurpose, words: string): Said =>
  purpose === "mcp" ? agentError("MCP_SERVER_NOT_SERVED") : words;

/** An answer Werft does not pass on as it came. */
export function unusableSaid(purpose: EgressPurpose, words: string): Said {
  if (purpose === "mcp") return agentError("MCP_ANSWER_UNUSABLE");
  return purpose === "packages"
    ? packageUnchecked("the registry's answer cannot be passed on")
    : words;
}

/** A package that could not be judged, so was not handed on. */
export const packageUnchecked = (
  why: string,
  next: "retry_later" | "fix_call" = "retry_later",
  name = "this package",
): AgentError =>
  agentError(
    next === "fix_call" ? "PACKAGE_NOT_CHECKABLE" : "PACKAGE_NOT_CHECKED",
    { fill: { package: name, why } },
  );
