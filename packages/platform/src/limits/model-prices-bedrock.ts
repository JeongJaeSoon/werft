/**
 * The Bedrock names of the route table: the Claude models of the Claude table
 * under the names Amazon Bedrock gives them, each at the rates of the price
 * list AWS publishes for the model (`AmazonBedrockFoundationModels`).
 *
 * Which row a name takes:
 * - `global.anthropic.…` is the Global route, the list's `global_standard`
 *   usage types.
 * - `anthropic.…`, `us.`, `eu.`, `apac.`, `au.`, `jp.`, `ca.` and `in.`
 *   names, and the Mantle names (`bedrock_mantle/anthropic.…`), are the
 *   In-Region routes, the list's `standard` usage types. Every commercial
 *   region's list gives the model one rate, so the route's region does not
 *   change it.
 * - `us-gov.…` and `bedrock/us-gov-<region>/…` names are AWS GovCloud's,
 *   whose rates the list gives apart.
 * - `bedrock/claude_platform/…` is Claude Platform on AWS, which bills at
 *   Anthropic's own rates.
 *
 * A name whose model the list gives no row for, or whose rate differs between
 * the regions of a route, has no row here and stays unconfirmed.
 */

import { type RouteRow, rows } from "./model-prices-route-shape.ts";

const AWS_LIST =
  "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/current/";
const ANTHROPIC = "https://platform.claude.com/docs/en/about-claude/pricing";
const CHECKED = "2026-12-22";

export const BEDROCK_ROWS: Readonly<Record<string, RouteRow>> = {
  ...rows(
    {
      source: `${AWS_LIST}us-east-1/index.json`,
      note: "Bedrock Global route (global_standard usage types), the same in every commercial region's list",
      checked: CHECKED,
    },
    {
      "global.anthropic.claude-fable-5": [10, 50, 1, 12.5, 20],
      "global.anthropic.claude-fable-5-1": [10, 50, 0.25, 12.5, 20],
      "global.anthropic.claude-fable-5-2": [8, 40, 0.2, 10, 16],
      "global.anthropic.claude-haiku-4-5-20251001-v1:0": [1, 5, 0.1, 1.25, 2],
      "global.anthropic.claude-mythos-5-1": [10, 50, 0.25, 12.5, 20],
      "global.anthropic.claude-mythos-5-2": [8, 40, 0.2, 10, 16],
      "global.anthropic.claude-opus-4-5-20251101-v1:0": [5, 25, 0.5, 6.25, 10],
      "global.anthropic.claude-opus-4-6-v1": [5, 25, 0.5, 6.25, 10],
      "global.anthropic.claude-opus-4-7": [5, 25, 0.5, 6.25, 10],
      "global.anthropic.claude-opus-4-8": [5, 25, 0.5, 6.25, 10],
      "global.anthropic.claude-opus-5": [5, 25, 0.5, 6.25, 10],
      "global.anthropic.claude-opus-5-5": [4, 20, 0.2, 5, 8],
      "global.anthropic.claude-opus-5-6": [4, 20, 0.2, 5, 8],
      "global.anthropic.claude-sonnet-5-6": [2, 10, 0.1, 2.5, 4],
      "global.anthropic.claude-sonnet-4-6": [3, 15, 0.3, 3.75, 6],
      "global.anthropic.claude-sonnet-5": [2, 10, 0.2, 2.5, 4],
      "global.anthropic.claude-sonnet-5-5": [2, 10, 0.1, 2.5, 4],
    },
  ),
  ...rows(
    {
      source: `${AWS_LIST}us-east-1/index.json`,
      note: "Bedrock In-Region route (standard usage types), the same in every commercial region's list; the page prices it above the Global route",
      checked: CHECKED,
    },
    {
      "anthropic.claude-fable-5": [11, 55, 1.1, 13.75, 22],
      "anthropic.claude-fable-5-1": [11, 55, 0.275, 13.75, 22],
      "anthropic.claude-fable-5-2": [8.8, 44, 0.22, 11, 17.6],
      "anthropic.claude-haiku-4-5-20251001-v1:0": [1.1, 5.5, 0.11, 1.375, 2.2],
      "anthropic.claude-haiku-4-5@20251001": [1.1, 5.5, 0.11, 1.375, 2.2],
      "anthropic.claude-mythos-5-1": [11, 55, 0.275, 13.75, 22],
      "anthropic.claude-mythos-5-2": [8.8, 44, 0.22, 11, 17.6],
      "anthropic.claude-opus-4-1-20250805-v1:0": [15, 75, 1.5, 18.75],
      "anthropic.claude-opus-4-5-20251101-v1:0": [5.5, 27.5, 0.55, 6.875, 11],
      "anthropic.claude-opus-4-6-v1": [5.5, 27.5, 0.55, 6.875, 11],
      "anthropic.claude-opus-4-7": [5.5, 27.5, 0.55, 6.875, 11],
      "anthropic.claude-opus-4-8": [5.5, 27.5, 0.55, 6.875, 11],
      "anthropic.claude-opus-5": [5.5, 27.5, 0.55, 6.875, 11],
      "anthropic.claude-opus-5-5": [4.4, 22, 0.22, 5.5, 8.8],
      "anthropic.claude-opus-5-6": [4.4, 22, 0.22, 5.5, 8.8],
      "anthropic.claude-sonnet-5-6": [2.2, 11, 0.11, 2.75, 4.4],
      "in.anthropic.claude-sonnet-5-6": [2.2, 11, 0.11, 2.75, 4.4],
      "us.anthropic.claude-opus-5-6": [4.4, 22, 0.22, 5.5, 8.8],
      "us.anthropic.claude-sonnet-5-6": [2.2, 11, 0.11, 2.75, 4.4],
      "anthropic.claude-sonnet-4-6": [3.3, 16.5, 0.33, 4.125, 6.6],
      "anthropic.claude-sonnet-5": [2.2, 11, 0.22, 2.75, 4.4],
      "anthropic.claude-sonnet-5-5": [2.2, 11, 0.11, 2.75, 4.4],
      "apac.anthropic.claude-fable-5": [11, 55, 1.1, 13.75, 22],
      "apac.anthropic.claude-haiku-4-5-20251001-v1:0": [
        1.1, 5.5, 0.11, 1.375, 2.2,
      ],
      "apac.anthropic.claude-opus-4-7": [5.5, 27.5, 0.55, 6.875, 11],
      "apac.anthropic.claude-opus-4-8": [5.5, 27.5, 0.55, 6.875, 11],
      "apac.anthropic.claude-opus-5": [5.5, 27.5, 0.55, 6.875, 11],
      "apac.anthropic.claude-opus-5-5": [4.4, 22, 0.22, 5.5, 8.8],
      "apac.anthropic.claude-sonnet-4-6": [3.3, 16.5, 0.33, 4.125, 6.6],
      "apac.anthropic.claude-sonnet-5": [2.2, 11, 0.22, 2.75, 4.4],
      "apac.anthropic.claude-sonnet-5-5": [2.2, 11, 0.11, 2.75, 4.4],
      "au.anthropic.claude-fable-5": [11, 55, 1.1, 13.75, 22],
      "au.anthropic.claude-haiku-4-5-20251001-v1:0": [
        1.1, 5.5, 0.11, 1.375, 2.2,
      ],
      "au.anthropic.claude-opus-4-6-v1": [5.5, 27.5, 0.55, 6.875, 11],
      "au.anthropic.claude-opus-4-7": [5.5, 27.5, 0.55, 6.875, 11],
      "au.anthropic.claude-opus-4-8": [5.5, 27.5, 0.55, 6.875, 11],
      "au.anthropic.claude-opus-5": [5.5, 27.5, 0.55, 6.875, 11],
      "au.anthropic.claude-opus-5-5": [4.4, 22, 0.22, 5.5, 8.8],
      "au.anthropic.claude-sonnet-4-6": [3.3, 16.5, 0.33, 4.125, 6.6],
      "au.anthropic.claude-sonnet-5": [2.2, 11, 0.22, 2.75, 4.4],
      "au.anthropic.claude-sonnet-5-5": [2.2, 11, 0.11, 2.75, 4.4],
      "bedrock_mantle/anthropic.claude-fable-5": [11, 55, 1.1, 13.75, 22],
      "bedrock_mantle/anthropic.claude-haiku-4-5": [1.1, 5.5, 0.11, 1.375, 2.2],
      "bedrock_mantle/anthropic.claude-mythos-5": [11, 55, 1.1, 13.75, 22],
      "bedrock_mantle/anthropic.claude-opus-4-7": [5.5, 27.5, 0.55, 6.875, 11],
      "bedrock_mantle/anthropic.claude-opus-4-8": [5.5, 27.5, 0.55, 6.875, 11],
      "bedrock_mantle/anthropic.claude-opus-5": [5.5, 27.5, 0.55, 6.875, 11],
      "bedrock_mantle/anthropic.claude-opus-5-5": [4.4, 22, 0.22, 5.5, 8.8],
      "bedrock_mantle/anthropic.claude-sonnet-5": [2.2, 11, 0.22, 2.75, 4.4],
      "bedrock_mantle/anthropic.claude-sonnet-5-5": [2.2, 11, 0.11, 2.75, 4.4],
      "bedrock/mantle/anthropic.claude-fable-5": [11, 55, 1.1, 13.75, 22],
      "bedrock/mantle/anthropic.claude-haiku-4-5": [1.1, 5.5, 0.11, 1.375, 2.2],
      "bedrock/mantle/anthropic.claude-mythos-5": [11, 55, 1.1, 13.75, 22],
      "bedrock/mantle/anthropic.claude-opus-4-7": [5.5, 27.5, 0.55, 6.875, 11],
      "bedrock/mantle/anthropic.claude-opus-4-8": [5.5, 27.5, 0.55, 6.875, 11],
      "bedrock/mantle/anthropic.claude-opus-5": [5.5, 27.5, 0.55, 6.875, 11],
      "bedrock/mantle/anthropic.claude-opus-5-5": [4.4, 22, 0.22, 5.5, 8.8],
      "bedrock/mantle/anthropic.claude-sonnet-5": [2.2, 11, 0.22, 2.75, 4.4],
      "ca.anthropic.claude-sonnet-5-5": [2.2, 11, 0.11, 2.75, 4.4],
      "eu.anthropic.claude-fable-5": [11, 55, 1.1, 13.75, 22],
      "eu.anthropic.claude-fable-5-1": [11, 55, 0.275, 13.75, 22],
      "eu.anthropic.claude-fable-5-2": [8.8, 44, 0.22, 11, 17.6],
      "eu.anthropic.claude-haiku-4-5-20251001-v1:0": [
        1.1, 5.5, 0.11, 1.375, 2.2,
      ],
      "eu.anthropic.claude-mythos-5-2": [8.8, 44, 0.22, 11, 17.6],
      "eu.anthropic.claude-opus-4-1-20250805-v1:0": [15, 75, 1.5, 18.75],
      "eu.anthropic.claude-opus-4-5-20251101-v1:0": [
        5.5, 27.5, 0.55, 6.875, 11,
      ],
      "eu.anthropic.claude-opus-4-6-v1": [5.5, 27.5, 0.55, 6.875, 11],
      "eu.anthropic.claude-opus-4-7": [5.5, 27.5, 0.55, 6.875, 11],
      "eu.anthropic.claude-opus-4-8": [5.5, 27.5, 0.55, 6.875, 11],
      "eu.anthropic.claude-opus-5": [5.5, 27.5, 0.55, 6.875, 11],
      "eu.anthropic.claude-opus-5-5": [4.4, 22, 0.22, 5.5, 8.8],
      "eu.anthropic.claude-sonnet-4-6": [3.3, 16.5, 0.33, 4.125, 6.6],
      "eu.anthropic.claude-sonnet-5": [2.2, 11, 0.22, 2.75, 4.4],
      "eu.anthropic.claude-sonnet-5-5": [2.2, 11, 0.11, 2.75, 4.4],
      "in.anthropic.claude-opus-5": [5.5, 27.5, 0.55, 6.875, 11],
      "in.anthropic.claude-sonnet-5": [2.2, 11, 0.22, 2.75, 4.4],
      "jp.anthropic.claude-haiku-4-5-20251001-v1:0": [
        1.1, 5.5, 0.11, 1.375, 2.2,
      ],
      "jp.anthropic.claude-opus-4-7": [5.5, 27.5, 0.55, 6.875, 11],
      "jp.anthropic.claude-opus-4-8": [5.5, 27.5, 0.55, 6.875, 11],
      "jp.anthropic.claude-opus-5": [5.5, 27.5, 0.55, 6.875, 11],
      "jp.anthropic.claude-opus-5-5": [4.4, 22, 0.22, 5.5, 8.8],
      "jp.anthropic.claude-sonnet-4-6": [3.3, 16.5, 0.33, 4.125, 6.6],
      "jp.anthropic.claude-sonnet-5": [2.2, 11, 0.22, 2.75, 4.4],
      "jp.anthropic.claude-sonnet-5-5": [2.2, 11, 0.11, 2.75, 4.4],
      "us.anthropic.claude-fable-5": [11, 55, 1.1, 13.75, 22],
      "us.anthropic.claude-fable-5-1": [11, 55, 0.275, 13.75, 22],
      "us.anthropic.claude-fable-5-2": [8.8, 44, 0.22, 11, 17.6],
      "us.anthropic.claude-haiku-4-5-20251001-v1:0": [
        1.1, 5.5, 0.11, 1.375, 2.2,
      ],
      "us.anthropic.claude-mythos-5": [11, 55, 1.1, 13.75, 22],
      "us.anthropic.claude-mythos-5-1": [11, 55, 0.275, 13.75, 22],
      "us.anthropic.claude-mythos-5-2": [8.8, 44, 0.22, 11, 17.6],
      "us.anthropic.claude-opus-4-1-20250805-v1:0": [15, 75, 1.5, 18.75],
      "us.anthropic.claude-opus-4-5-20251101-v1:0": [
        5.5, 27.5, 0.55, 6.875, 11,
      ],
      "us.anthropic.claude-opus-4-6-v1": [5.5, 27.5, 0.55, 6.875, 11],
      "us.anthropic.claude-opus-4-7": [5.5, 27.5, 0.55, 6.875, 11],
      "us.anthropic.claude-opus-4-8": [5.5, 27.5, 0.55, 6.875, 11],
      "us.anthropic.claude-opus-5": [5.5, 27.5, 0.55, 6.875, 11],
      "us.anthropic.claude-opus-5-5": [4.4, 22, 0.22, 5.5, 8.8],
      "us.anthropic.claude-sonnet-4-6": [3.3, 16.5, 0.33, 4.125, 6.6],
      "us.anthropic.claude-sonnet-5": [2.2, 11, 0.22, 2.75, 4.4],
      "us.anthropic.claude-sonnet-5-5": [2.2, 11, 0.11, 2.75, 4.4],
    },
  ),
  ...rows(
    {
      source: `${AWS_LIST}us-gov-west-1/index.json`,
      note: "Bedrock GovCloud route (standard usage types), the same in the us-gov-east-1 and us-gov-west-1 lists",
      checked: CHECKED,
    },
    {
      "bedrock_mantle/us-gov-west-1/anthropic.claude-fable-5-1": [
        12, 60, 0.3, 15, 24,
      ],
      "bedrock_mantle/us-gov-west-1/anthropic.claude-opus-4-8": [
        6, 30, 0.6, 7.5, 12,
      ],
      "bedrock_mantle/us-gov-west-1/anthropic.claude-opus-5": [
        6, 30, 0.6, 7.5, 12,
      ],
      "bedrock_mantle/us-gov-west-1/anthropic.claude-opus-5-5": [
        4.8, 24, 0.24, 6, 9.6,
      ],
      "bedrock_mantle/us-gov-west-1/anthropic.claude-sonnet-5": [
        2.4, 12, 0.24, 3, 4.8,
      ],
      "bedrock_mantle/us-gov-west-1/anthropic.claude-sonnet-5-5": [
        2.4, 12, 0.12, 3, 4.8,
      ],
      "bedrock/us-gov-east-1/anthropic.claude-fable-5-1": [12, 60, 0.3, 15, 24],
      "bedrock/us-gov-east-1/anthropic.claude-fable-5-2": [
        9.6, 48, 0.24, 12, 19.2,
      ],
      "bedrock/us-gov-east-1/anthropic.claude-mythos-5-2": [
        9.6, 48, 0.24, 12, 19.2,
      ],
      "bedrock/us-gov-east-1/anthropic.claude-opus-4-8": [6, 30, 0.6, 7.5, 12],
      "bedrock/us-gov-east-1/anthropic.claude-opus-5": [6, 30, 0.6, 7.5, 12],
      "bedrock/us-gov-east-1/anthropic.claude-opus-5-5": [
        4.8, 24, 0.24, 6, 9.6,
      ],
      "bedrock/us-gov-east-1/anthropic.claude-sonnet-5": [
        2.4, 12, 0.24, 3, 4.8,
      ],
      "bedrock/us-gov-east-1/anthropic.claude-sonnet-5-5": [
        2.4, 12, 0.12, 3, 4.8,
      ],
      "bedrock/us-gov-west-1/anthropic.claude-fable-5-1": [12, 60, 0.3, 15, 24],
      "bedrock/us-gov-west-1/anthropic.claude-fable-5-2": [
        9.6, 48, 0.24, 12, 19.2,
      ],
      "bedrock/us-gov-west-1/anthropic.claude-mythos-5-2": [
        9.6, 48, 0.24, 12, 19.2,
      ],
      "bedrock/us-gov-west-1/anthropic.claude-opus-4-8": [6, 30, 0.6, 7.5, 12],
      "bedrock/us-gov-west-1/anthropic.claude-opus-5": [6, 30, 0.6, 7.5, 12],
      "bedrock/us-gov-west-1/anthropic.claude-opus-5-5": [
        4.8, 24, 0.24, 6, 9.6,
      ],
      "bedrock/us-gov-west-1/anthropic.claude-sonnet-5": [
        2.4, 12, 0.24, 3, 4.8,
      ],
      "bedrock/us-gov-west-1/anthropic.claude-sonnet-5-5": [
        2.4, 12, 0.12, 3, 4.8,
      ],
      "us-gov.anthropic.claude-fable-5-1": [12, 60, 0.3, 15, 24],
      "us-gov.anthropic.claude-fable-5-2": [9.6, 48, 0.24, 12, 19.2],
      "us-gov.anthropic.claude-mythos-5-2": [9.6, 48, 0.24, 12, 19.2],
      "us-gov.anthropic.claude-opus-4-8": [6, 30, 0.6, 7.5, 12],
      "us-gov.anthropic.claude-opus-5": [6, 30, 0.6, 7.5, 12],
      "us-gov.anthropic.claude-opus-5-5": [4.8, 24, 0.24, 6, 9.6],
      "us-gov.anthropic.claude-opus-5-6": [4.8, 24, 0.24, 6, 9.6],
      "us-gov.anthropic.claude-sonnet-5-6": [2.4, 12, 0.12, 3, 4.8],
      "bedrock/us-gov-east-1/anthropic.claude-opus-5-6": [
        4.8, 24, 0.24, 6, 9.6,
      ],
      "bedrock/us-gov-east-1/anthropic.claude-sonnet-5-6": [
        2.4, 12, 0.12, 3, 4.8,
      ],
      "bedrock/us-gov-west-1/anthropic.claude-opus-5-6": [
        4.8, 24, 0.24, 6, 9.6,
      ],
      "bedrock/us-gov-west-1/anthropic.claude-sonnet-5-6": [
        2.4, 12, 0.12, 3, 4.8,
      ],
      "us-gov.anthropic.claude-sonnet-5": [2.4, 12, 0.24, 3, 4.8],
      "us-gov.anthropic.claude-sonnet-5-5": [2.4, 12, 0.12, 3, 4.8],
    },
  ),
  ...rows(
    {
      source: ANTHROPIC,
      note: "Claude Platform on AWS bills at the model pricing table's rates (Anthropic's page, Claude Platform on AWS pricing)",
      checked: CHECKED,
    },
    {
      "bedrock/claude_platform/claude-fable-5": [10, 50, 1, 12.5, 20],
      "bedrock/claude_platform/claude-fable-5-1": [10, 50, 0.25, 12.5, 20],
      "bedrock/claude_platform/claude-fable-5-2": [8, 40, 0.2, 10, 16],
      "bedrock/claude_platform/claude-haiku-4-5": [1, 5, 0.1, 1.25, 2],
      "bedrock/claude_platform/claude-opus-4-5": [5, 25, 0.5, 6.25, 10],
      "bedrock/claude_platform/claude-opus-4-6": [5, 25, 0.5, 6.25, 10],
      "bedrock/claude_platform/claude-opus-4-7": [5, 25, 0.5, 6.25, 10],
      "bedrock/claude_platform/claude-opus-4-8": [5, 25, 0.5, 6.25, 10],
      "bedrock/claude_platform/claude-opus-5": [5, 25, 0.5, 6.25, 10],
      "bedrock/claude_platform/claude-opus-5-5": [4, 20, 0.2, 5, 8],
      "bedrock/claude_platform/claude-opus-5-6": [4, 20, 0.2, 5, 8],
      "bedrock/claude_platform/claude-sonnet-5-6": [2, 10, 0.1, 2.5, 4],
      "bedrock/claude_platform/claude-sonnet-4-6": [3, 15, 0.3, 3.75, 6],
      "bedrock/claude_platform/claude-sonnet-5": [2, 10, 0.2, 2.5, 4],
      "bedrock/claude_platform/claude-sonnet-5-5": [2, 10, 0.1, 2.5, 4],
    },
  ),
};
