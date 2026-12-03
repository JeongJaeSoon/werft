import { describe, expect, test } from "bun:test";
import { pullRequestAddress } from "./usage.ts";

describe("pullRequestAddress", () => {
  test("a pull request's address is kept as it is", () => {
    expect(pullRequestAddress("https://github.com/acme/shop/pull/412")).toBe(
      "https://github.com/acme/shop/pull/412",
    );
  });

  test("a review's anchor is dropped for its pull request's address", () => {
    expect(
      pullRequestAddress(
        "https://github.com/acme/shop/pull/412#pullrequestreview-2345678901",
      ),
    ).toBe("https://github.com/acme/shop/pull/412");
  });

  test("another host is refused", () => {
    expect(
      pullRequestAddress("https://gitlab.com/acme/shop/pull/412"),
    ).toBeNull();
  });

  test("a host under github.com is refused", () => {
    expect(
      pullRequestAddress("https://www.github.com/acme/shop/pull/412"),
    ).toBeNull();
  });

  test("a port is refused", () => {
    expect(
      pullRequestAddress("https://github.com:8443/acme/shop/pull/412"),
    ).toBeNull();
  });

  test("plain http is refused", () => {
    expect(
      pullRequestAddress("http://github.com/acme/shop/pull/412"),
    ).toBeNull();
  });

  test("credentials in the link are refused", () => {
    expect(
      pullRequestAddress("https://someone@github.com/acme/shop/pull/412"),
    ).toBeNull();
  });

  test("an issue is refused", () => {
    expect(
      pullRequestAddress("https://github.com/acme/shop/issues/3"),
    ).toBeNull();
  });

  test("a page under the pull request is refused", () => {
    expect(
      pullRequestAddress("https://github.com/acme/shop/pull/412/files"),
    ).toBeNull();
  });

  test("a query is refused", () => {
    expect(
      pullRequestAddress("https://github.com/acme/shop/pull/412?diff=split"),
    ).toBeNull();
  });

  test("an anchor other than a review's is refused", () => {
    expect(
      pullRequestAddress(
        "https://github.com/acme/shop/pull/412#issuecomment-5",
      ),
    ).toBeNull();
  });

  test("a console path is refused", () => {
    expect(
      pullRequestAddress("/sessions/9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d"),
    ).toBeNull();
  });
});
