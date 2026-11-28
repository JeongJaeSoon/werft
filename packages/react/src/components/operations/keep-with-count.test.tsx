import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { keepWithCount } from "./keep-with-count.tsx";

const markup = (line: string, count: string) =>
  renderToStaticMarkup(<p>{keepWithCount(line, count)}</p>);
const kept = (text: string) => `<span class="whitespace-nowrap">${text}</span>`;

describe("keepWithCount", () => {
  test("keeps the count with the words after it", () => {
    expect(markup("+ 単価不明 2件", "2")).toBe(
      `<p>+ 単価不明 ${kept("2件")}</p>`,
    );
    expect(markup("4 at unknown price", "4")).toBe(
      `<p>${kept("4 at unknown price")}</p>`,
    );
  });

  test("keeps a plus with the count it leads", () => {
    expect(markup("+ 2 at unknown price", "2")).toBe(
      `<p>${kept("+ 2 at unknown price")}</p>`,
    );
  });

  test("leaves a line without the count alone", () => {
    expect(markup("Cost unknown", "2")).toBe("<p>Cost unknown</p>");
  });
});
