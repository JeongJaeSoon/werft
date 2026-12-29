import {
  CLASSIFIER_REASON_MAX_LENGTH,
  MCP_CONFIRM_MESSAGE_MAX_LENGTH,
  type RegisterPendingRequest,
} from "@werft-ai/contracts";
import {
  checkedWith,
  maskForReader,
  SecretFilterError,
} from "@werft-ai/system";
import { SessionServiceError } from "../access-control/index.ts";
import type { CompanyMasking } from "../secrets/index.ts";
import { keptRequestOf } from "./kept-request.ts";
import type { WorkerFence } from "./ports/worker-unit-of-work.ts";
import type { judgedRequest } from "./request-judges.ts";

// What a request shows a person, masked by its workspace's own rules. Those
// that block a push hide a value from the start, as Werft's do. Any other
// shows it to who decides, and hides it once the request is decided.

type Request = RegisterPendingRequest["request"];
/** Undefined, or without rules of the workspace's own: nothing more is masked. */
type Company = Pick<CompanyMasking, "rulesOf"> | undefined;

const CONFIRM_LABEL_MAX = 200;

const same = (a: unknown, b: unknown) => Bun.deepEquals(a, b);

/** The request with its words masked, and no offer or folder that would be. */
function maskedWords<T extends Request>(request: T): T {
  const mask = maskForReader;
  // A masked text can be longer than what it was: past its bound it would no
  // longer be read back at all.
  const within = (text: string, max: number) => mask(text).slice(0, max);
  if (request.kind === "question") {
    return {
      ...request,
      questions: request.questions.map((question) => ({
        ...question,
        prompt: mask(question.prompt),
        options: question.options.map((option) => ({
          ...option,
          label: mask(option.label),
        })),
      })),
    };
  }
  const {
    remember_offer: offer,
    classifier,
    confirm,
    folder,
    ...rest
  } = request;
  return {
    ...rest,
    input: mask(request.input),
    // A rule with a masked part would allow other calls than it says.
    ...(offer === undefined || !same(mask(offer), offer)
      ? {}
      : { remember_offer: offer }),
    ...(classifier === undefined
      ? {}
      : {
          classifier: {
            ...classifier,
            reason: within(classifier.reason, CLASSIFIER_REASON_MAX_LENGTH),
          },
        }),
    ...(confirm === undefined
      ? {}
      : {
          confirm: {
            ...confirm,
            message: within(confirm.message, MCP_CONFIRM_MESSAGE_MAX_LENGTH),
            options: confirm.options.map((option) => ({
              ...option,
              label: within(option.label, CONFIRM_LABEL_MAX),
            })),
          },
        }),
    // Null is a place an allow does not hold in, where none is any place.
    ...(folder === undefined
      ? {}
      : { folder: folder === null || mask(folder) !== folder ? null : folder }),
  } as T;
}

async function checked<T extends Request>(
  company: Company,
  { sessionId }: Pick<WorkerFence, "sessionId">,
  request: T,
  pushBlockingOnly: boolean,
): Promise<T> {
  const rules = await company?.rulesOf({ sessionId });
  if (!rules) return request;
  try {
    return await checkedWith({ rules, pushBlockingOnly }, () =>
      maskedWords(request),
    );
  } catch (error) {
    if (!(error instanceof SecretFilterError)) throw error;
    // Not retried, and its message is what the model is told.
    throw new SessionServiceError(
      "GITHUB_REFUSED",
      "Nobody was asked: this call could not be checked for values the company hides. Make it shorter, or tell a person that it could not be checked.",
    );
  }
}

/** The worker's request as whoever decides it is shown it. */
export async function askedByRules(
  company: Company,
  fence: Pick<WorkerFence, "sessionId">,
  asked: RegisterPendingRequest,
): Promise<RegisterPendingRequest> {
  const request = await checked(company, fence, asked.request, true);
  return request === asked.request ? asked : { ...asked, request };
}

/** What is kept of it: as it was asked, and as it is shown once decided. */
export async function keptByRules(
  company: Company,
  fence: Pick<WorkerFence, "sessionId">,
  asked: RegisterPendingRequest,
  { confirm }: Awaited<ReturnType<typeof judgedRequest>>["judged"],
) {
  const kept = keptRequestOf(asked);
  const decided = await decidedByRules(
    company,
    fence,
    confirm === undefined ? kept.request : { ...kept.request, confirm },
  );
  return { ...kept, ...(decided === undefined ? {} : { decided }) };
}

/** As it is shown once decided; undefined where that is no different. */
export async function decidedByRules<T extends Request>(
  company: Company,
  fence: Pick<WorkerFence, "sessionId">,
  request: T,
): Promise<T | undefined> {
  const decided = await checked(company, fence, request, false);
  return same(decided, request) ? undefined : decided;
}
