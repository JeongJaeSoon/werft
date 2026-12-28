import { describe, expect, test } from "bun:test";
import { useId } from "react";

import { setupDom } from "../test-support/dom.ts";
import { Avatar, avatarInitials, personInitials } from "./avatar.tsx";

const { fireEvent, render } = await setupDom();

describe("Avatar", () => {
  test("이름 없이 그리면 장식으로 숨는다", () => {
    const { container } = render(<Avatar initials="JS" />);
    const avatar = container.querySelector("[data-slot=avatar]");
    expect(avatar?.getAttribute("aria-hidden")).toBe("true");
    expect(avatar?.getAttribute("role")).toBeNull();
    expect(avatar?.textContent).toBe("JS");
  });

  test("aria 속성을 넘겨도 장식 규칙을 뒤집지 못한다", () => {
    const { container } = render(
      <Avatar initials="JS" aria-hidden={false} role="img" />,
    );
    const avatar = container.querySelector("[data-slot=avatar]");
    expect(avatar?.getAttribute("aria-hidden")).toBe("true");
    expect(avatar?.getAttribute("role")).toBeNull();
  });

  test("aria-labelledby를 넘겨도 이름은 label이다", () => {
    function Labelled() {
      const other = useId();
      return (
        <>
          <span id={other}>다른 이름</span>
          <Avatar initials="JS" label="정재순" aria-labelledby={other} />
        </>
      );
    }
    const { getByRole, queryByRole } = render(<Labelled />);
    expect(getByRole("img", { name: "정재순" }).textContent).toBe("JS");
    expect(queryByRole("img", { name: "다른 이름" })).toBeNull();
  });

  test("label을 주면 그 이름의 이미지로 읽힌다", () => {
    const { getByRole } = render(<Avatar initials="JS" label="정재순" />);
    const avatar = getByRole("img", { name: "정재순" });
    expect(avatar.getAttribute("aria-hidden")).toBeNull();
    expect(avatar.textContent).toBe("JS");
  });

  test("사진은 이니셜 위에 장식으로 얹히고, 이름은 label 하나뿐이다", () => {
    const { container, getAllByRole } = render(
      <Avatar initials="JS" label="정재순" photo="/photo?v=1" />,
    );
    const image = container.querySelector("img");
    expect(image?.getAttribute("src")).toBe("/photo?v=1");
    expect(image?.getAttribute("alt")).toBe("");
    expect(
      getAllByRole("img").map((it) => it.getAttribute("aria-label")),
    ).toEqual(["정재순"]);
    expect(container.textContent).toBe("JS");
  });

  test("사진이 없으면 전과 같은 마크업이다", () => {
    const { container } = render(<Avatar initials="JS" photo={undefined} />);
    const avatar = container.querySelector("[data-slot=avatar]");
    expect(avatar?.innerHTML).toBe("JS");
    expect(avatar?.className.split(" ")).not.toContain("relative");
  });

  test("읽지 못한 사진은 이니셜로 돌아가고, 새 주소는 다시 읽어 본다", () => {
    const { container, rerender } = render(
      <Avatar initials="JS" photo="/photo?v=1" />,
    );
    const image = container.querySelector("img");
    if (image === null) throw new Error("no photo drawn");
    fireEvent.error(image);
    expect(container.querySelector("img") === null).toBe(true);
    expect(container.textContent).toBe("JS");
    rerender(<Avatar initials="JS" photo="/photo?v=2" />);
    expect(container.querySelector("img")?.getAttribute("src")).toBe(
      "/photo?v=2",
    );
  });
});

test("사람은 이름의 두 글자로 부른다: 한글 세 글자 이름은 뒤의 둘이다", () => {
  expect(personInitials("정서윤")).toBe("서윤");
  expect(personInitials("Mina Park")).toBe("MP");
  expect(personInitials("이준")).toBe("이준");
});

describe("avatarInitials", () => {
  test.each([
    ["Translator (EN)", "TE"],
    ["(Beta) Bot", "BB"],
    ["🦊 Fox", "F"],
    ["🦊 ✨ Fox", "F"],
    ["--- () Alice", "A"],
    ["릴리스 노트 작성", "릴노"],
    ["code-review", "CO"],
    ["Release 2", "R2"],
    ["정재순", "정재"],
  ])("%p → %p", (name, initials) => {
    expect(avatarInitials(name)).toBe(initials);
  });

  test("글자·숫자가 없는 이름은 빈 칸 대신 앞 기호를 쓴다", () => {
    expect(avatarInitials("🦊 ✨")).toBe("🦊✨");
    expect(avatarInitials("--")).toBe("--");
    // Nothing to draw: the avatar keeps its tone fill, as before.
    expect(avatarInitials("   ")).toBe("");
  });
});
