import { expect, test } from "bun:test";
import { maskedTarget } from "./masked-target.ts";

const masked = (host: string, target: string) =>
  maskedTarget(host, target.split("?")[0] ?? "", target);

test.each([
  [
    "/v1/customers/cus_8xK2/refunds?expand[]=charge",
    "/v1/customers/cus_8xK2/refunds?expand[]=***",
  ],
  ["/search?q=a&page=2", "/search?q=***&page=***"],
  ["/files?sig=ab12&sig=cd34", "/files?sig=***&sig=***"],
  ["/a?flag", "/a?***"],
  ["/a?q=1&abc&&sig=", "/a?q=***&***&&sig=***"],
  ["/a?q=***&***", "/a?q=***&***"],
  ["/a?", "/a?"],
  ["/a?=x&%zz", "/a?***"],
  ["/api/webhooks/1/abc", "/api/webhooks/1/abc"],
])("%s is recorded as %s", (target, recorded) => {
  expect(masked("example.com", target)).toBe(recorded);
});

test.each([
  ["hooks.slack.com", "/services/T0/B0/part", "/services/***"],
  ["Hooks.Slack.com", "/triggers/T0/part", "/triggers/***"],
  ["discord.com", "/api/v10/webhooks/1/part", "/api/v10/webhooks/1/***"],
  ["discordapp.com", "/api/webhooks/1/part", "/api/webhooks/1/***"],
  ["discord.com", "/api/channels/1", "/api/***"],
  ["a.b.webhook.office.com", "/webhookb2/part", "/webhookb2/***"],
  ["outlook.office.com", "/webhook/part", "/webhook/***"],
  ["api.telegram.org", "/botpart/sendMessage", "/bot***/sendMessage"],
  ["api.telegram.org", "/file/botpart/a/b", "/file/bot***/a/b"],
  ["api.telegram.org", "/other/part", "/***"],
  ["hooks.zapier.com", "/hooks/catch/1/part/", "/hooks/catch/1/***"],
])("%s%s hides its secret path", (host, target, recorded) => {
  expect(masked(host, target)).toBe(recorded);
});
