import { describe, expect, test } from "bun:test";
import { useState } from "react";

import { setupDom, setupUser } from "../test-support/dom.ts";
import { buttonVariants } from "./button.tsx";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "./field.tsx";
import { Input } from "./input.tsx";
import { NativeSelect, NativeSelectOption } from "./native-select.tsx";
import { Textarea } from "./textarea.tsx";

const { render, waitFor } = await setupDom();
// Radix decides at import time whether a DOM exists; see test-support/dom.ts.
const { Checkbox } = await import("./checkbox.tsx");
const { RadioGroup, RadioGroupItem } = await import("./radio-group.tsx");

function describedBy(element: HTMLElement): string[] {
  return (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? `missing:${id}`);
}

describe("Field", () => {
  test("label·설명·오류를 입력과 잇는다", () => {
    const { getByRole } = render(
      <Field>
        <FieldLabel>에이전트 이름</FieldLabel>
        <Input />
        <FieldDescription>팀 안에서 겹치지 않아야 합니다.</FieldDescription>
        <FieldError>이미 쓰는 이름입니다.</FieldError>
      </Field>,
    );
    const input = getByRole("textbox", { name: "에이전트 이름" });
    expect(describedBy(input)).toEqual([
      "팀 안에서 겹치지 않아야 합니다.",
      "이미 쓰는 이름입니다.",
    ]);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(getByRole("alert").textContent).toBe("이미 쓰는 이름입니다.");
  });

  test("없는 부분은 aria-describedby에 넣지 않고 오류가 없으면 invalid가 아니다", () => {
    const { getByRole } = render(
      <Field>
        <FieldLabel>설명</FieldLabel>
        <Textarea />
        <FieldError>{undefined}</FieldError>
      </Field>,
    );
    const textarea = getByRole("textbox", { name: "설명" });
    expect(textarea.hasAttribute("aria-describedby")).toBe(false);
    expect(textarea.hasAttribute("aria-invalid")).toBe(false);
  });

  test("오류가 사라지면 연결과 invalid도 걷힌다", async () => {
    function Harness() {
      const [error, setError] = useState<string | undefined>("필수입니다.");
      return (
        <>
          <Field>
            <FieldLabel>팀 이름</FieldLabel>
            <Input />
            <FieldError>{error}</FieldError>
          </Field>
          <button type="button" onClick={() => setError(undefined)}>
            고침
          </button>
        </>
      );
    }
    const { getByRole } = render(<Harness />);
    const input = getByRole("textbox", { name: "팀 이름" });
    expect(describedBy(input)).toEqual(["필수입니다."]);
    await (await setupUser()).click(getByRole("button", { name: "고침" }));
    expect(input.hasAttribute("aria-describedby")).toBe(false);
    expect(input.hasAttribute("aria-invalid")).toBe(false);
  });

  describe("보내서 생긴 오류", () => {
    function Harness({ typing = false }: { readonly typing?: boolean }) {
      const [values, setValues] = useState({ name: "", address: "" });
      const [sent, setSent] = useState(typing);
      const field = (key: "name" | "address") => (
        <Field>
          <FieldLabel>{key}</FieldLabel>
          <Input
            value={values[key]}
            onChange={(event) =>
              setValues({ ...values, [key]: event.target.value })
            }
          />
          <FieldError>
            {sent && values[key].length < 2 ? `${key} is short` : null}
          </FieldError>
        </Field>
      );
      return (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setSent(true);
          }}
        >
          {field("name")}
          {field("address")}
          <button type="submit">Save</button>
        </form>
      );
    }
    const note = () => document.querySelector("[data-refusal-note]");
    const lines = () =>
      document.querySelectorAll("[data-slot=field-error]:not([hidden])");

    test("누른 버튼 곁에 첫 까닭만 뜨고, 칸마다 제 까닭을 갖는다", async () => {
      const user = await setupUser();
      const view = render(<Harness />);
      const save = view.getByRole("button", { name: "Save" });
      await user.click(save);
      expect(note()?.textContent).toBe("name is short");
      expect(lines()).toHaveLength(0);
      const name = view.getByRole("textbox", { name: "name" });
      const address = view.getByRole("textbox", { name: "address" });
      expect(describedBy(name)).toEqual(["name is short"]);
      expect(describedBy(address)).toEqual(["address is short"]);
      expect(address.getAttribute("aria-invalid")).toBe("true");

      // Marked wrong only while it is said why; asked again on sending.
      await user.type(name, "a");
      expect(note() === null).toBe(true);
      expect(describedBy(name)).toEqual([]);
      expect(name.getAttribute("aria-invalid")).toBe(null);
      await user.click(save);
      await waitFor(() => expect(note()?.textContent).toBe("name is short"));
      expect(describedBy(name)).toEqual(["name is short"]);
      expect(name.getAttribute("aria-invalid")).toBe("true");

      await user.type(name, "b");
      expect(note() === null).toBe(true);
      expect(lines()).toHaveLength(0);
      expect(describedBy(address)).toEqual(["address is short"]);
      await user.click(save);
      await waitFor(() => expect(note()?.textContent).toBe("address is short"));
      expect(lines()).toHaveLength(0);
      // Enter in a field sends it just as well.
      await user.keyboard("{Escape}");
      expect(note() === null).toBe(true);
      await user.type(name, "c{Enter}");
      await waitFor(() => expect(note()?.textContent).toBe("address is short"));
    });

    test("틀린 칸에서 고른 값은 표시가 풀리는 사이에 사라지지 않는다", async () => {
      function Choice() {
        const [value, setValue] = useState("");
        const [sent, setSent] = useState(false);
        return (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setSent(true);
            }}
          >
            <Field>
              <FieldLabel>channel</FieldLabel>
              <NativeSelect
                value={value}
                onChange={(event) => setValue(event.target.value)}
              >
                <NativeSelectOption value="">Pick one</NativeSelectOption>
                <NativeSelectOption value="deploys">deploys</NativeSelectOption>
              </NativeSelect>
              <FieldError>
                {sent && value === "" ? "pick a channel" : null}
              </FieldError>
            </Field>
            <button type="submit">Save</button>
          </form>
        );
      }
      const user = await setupUser();
      const view = render(<Choice />);
      await user.click(view.getByRole("button", { name: "Save" }));
      const select = view.getByRole("combobox") as HTMLSelectElement;
      expect(select.getAttribute("aria-invalid")).toBe("true");
      await user.selectOptions(select, "deploys");
      expect(select.value).toBe("deploys");
      await waitFor(() =>
        expect(select.getAttribute("aria-invalid")).toBe(null),
      );
    });

    test("적는 동안 생긴 오류는 칸 아래의 줄로 남는다", async () => {
      const user = await setupUser();
      const view = render(<Harness typing={true} />);
      expect(lines()).toHaveLength(2);
      await user.click(view.getByRole("button", { name: "Save" }));
      expect(lines()).toHaveLength(2);
      expect(note() === null).toBe(true);
    });
  });

  test("호출자가 준 id·aria-describedby는 남기고 Field의 것을 덧붙인다", () => {
    const [hintId, inputId] = ["hint", "own"];
    const { getByRole } = render(
      <>
        <p id={hintId}>공통 안내</p>
        <Field>
          <FieldLabel htmlFor={inputId}>주소</FieldLabel>
          <Input id={inputId} aria-describedby={hintId} />
          <FieldDescription>https로 시작합니다.</FieldDescription>
        </Field>
      </>,
    );
    const input = getByRole("textbox", { name: "주소" });
    expect(input.id).toBe(inputId);
    expect(describedBy(input)).toEqual(["공통 안내", "https로 시작합니다."]);
  });

  test("설명·오류에 준 id가 그대로 연결된다", () => {
    const [descriptionId, errorId] = ["own-description", "own-error"];
    const { getByRole } = render(
      <Field>
        <FieldLabel>주소</FieldLabel>
        <Input />
        <FieldDescription id={descriptionId}>
          https로 시작합니다.
        </FieldDescription>
        <FieldError id={errorId}>주소 형식이 아닙니다.</FieldError>
      </Field>,
    );
    const input = getByRole("textbox", { name: "주소" });
    expect(input.getAttribute("aria-describedby")).toBe(
      `${descriptionId} ${errorId}`,
    );
  });

  test("설명이 둘이면 둘 다 잇고, 하나가 빠져도 남은 것은 이어진다", async () => {
    function Harness() {
      const [extra, setExtra] = useState(true);
      return (
        <>
          <Field>
            <FieldLabel>이름</FieldLabel>
            <Input />
            <FieldDescription>영문 소문자만 씁니다.</FieldDescription>
            {extra ? (
              <FieldDescription>나중에 못 바꿉니다.</FieldDescription>
            ) : null}
          </Field>
          <button type="button" onClick={() => setExtra(false)}>
            줄이기
          </button>
        </>
      );
    }
    const { getByRole } = render(<Harness />);
    const input = getByRole("textbox", { name: "이름" });
    expect(describedBy(input)).toEqual([
      "영문 소문자만 씁니다.",
      "나중에 못 바꿉니다.",
    ]);
    await (await setupUser()).click(getByRole("button", { name: "줄이기" }));
    expect(describedBy(input)).toEqual(["영문 소문자만 씁니다."]);
  });

  test("빈 문자열 오류는 오류가 아니다", () => {
    const { getByRole, queryByRole } = render(
      <Field>
        <FieldLabel>팀 이름</FieldLabel>
        <Input />
        <FieldError>{""}</FieldError>
      </Field>,
    );
    const input = getByRole("textbox", { name: "팀 이름" });
    expect(queryByRole("alert")).toBeNull();
    expect(input.hasAttribute("aria-invalid")).toBe(false);
  });

  test("Field 밖의 입력은 아무것도 덧붙이지 않는다", () => {
    const { getByRole } = render(<Input aria-label="검색" />);
    const input = getByRole("textbox", { name: "검색" });
    expect(input.hasAttribute("id")).toBe(false);
    expect(input.hasAttribute("aria-describedby")).toBe(false);
  });

  test("Checkbox도 자기 Field의 label로 이름을 얻고, label을 누르면 바뀐다", async () => {
    const user = await setupUser();
    const { getByRole, getByText } = render(
      <FieldSet>
        <FieldLegend>알림</FieldLegend>
        <Field orientation="horizontal">
          <Checkbox />
          <FieldLabel>승인 요청이 오면 알립니다</FieldLabel>
        </Field>
        <Field orientation="horizontal">
          <Checkbox defaultChecked={true} />
          <FieldLabel>세션이 끝나면 알립니다</FieldLabel>
        </Field>
      </FieldSet>,
    );
    const first = getByRole("checkbox", { name: "승인 요청이 오면 알립니다" });
    expect(
      getByRole("checkbox", { name: "세션이 끝나면 알립니다" }).id,
    ).not.toBe(first.id);
    await user.click(getByText("승인 요청이 오면 알립니다"));
    expect(first.getAttribute("aria-checked")).toBe("true");
  });

  test("NativeSelect는 label·오류와 이어지고 이름으로 폼에 제출된다", () => {
    const { getByRole, container } = render(
      <form>
        <Field>
          <FieldLabel>모델</FieldLabel>
          <NativeSelect name="model" defaultValue="deep">
            <NativeSelectOption value="fast">빠른 모델</NativeSelectOption>
            <NativeSelectOption value="deep">깊은 모델</NativeSelectOption>
          </NativeSelect>
          <FieldError>이 모델은 지금 쓸 수 없습니다.</FieldError>
        </Field>
      </form>,
    );
    const select = getByRole("combobox", { name: "모델" });
    expect(describedBy(select)).toEqual(["이 모델은 지금 쓸 수 없습니다."]);
    expect(select.getAttribute("aria-invalid")).toBe("true");
    const form = container.querySelector("form") as HTMLFormElement;
    expect(new FormData(form).get("model")).toBe("deep");
  });

  // happy-dom computes no layout, so the height is pinned by class.
  test("NativeSelect 기본·sm은 Input·Button과 같은 컨트롤 높이 토큰을 쓴다", () => {
    const { getByRole } = render(
      <>
        <NativeSelect aria-label="기본">
          <NativeSelectOption>멤버</NativeSelectOption>
        </NativeSelect>
        <NativeSelect aria-label="작게" size="sm">
          <NativeSelectOption>멤버</NativeSelectOption>
        </NativeSelect>
        <Input aria-label="입력" />
      </>,
    );
    const base = getByRole("combobox", { name: "기본" });
    const small = getByRole("combobox", { name: "작게" });
    expect(base.dataset.size).toBe("default");
    expect(small.dataset.size).toBe("sm");
    expect(base.classList.contains("h-[var(--werft-control-height)]")).toBe(
      true,
    );
    expect(
      small.classList.contains(
        "md:data-[size=sm]:h-[var(--werft-control-height-sm)]",
      ),
    ).toBe(true);
    expect(
      getByRole("textbox", { name: "입력" }).classList.contains(
        "h-[var(--werft-control-height)]",
      ),
    ).toBe(true);
    expect(buttonVariants()).toContain("h-[var(--werft-control-height)]");
    expect(buttonVariants({ size: "sm" })).toContain(
      "h-[var(--werft-control-height-sm)]",
    );
  });

  test("RadioGroupItem은 각자 자기 Field의 label로 이름을 얻는다", async () => {
    const user = await setupUser();
    const legendId = "where";
    const { getByRole, getByText } = render(
      <FieldSet>
        <FieldLegend id={legendId}>실행 위치</FieldLegend>
        <RadioGroup defaultValue="local" aria-labelledby={legendId}>
          <Field orientation="horizontal">
            <RadioGroupItem value="local" />
            <FieldLabel>로컬</FieldLabel>
          </Field>
          <Field orientation="horizontal">
            <RadioGroupItem value="remote" />
            <FieldLabel>원격</FieldLabel>
          </Field>
        </RadioGroup>
      </FieldSet>,
    );
    expect(getByRole("radiogroup", { name: "실행 위치" })).toBeTruthy();
    const local = getByRole("radio", { name: "로컬" });
    const remote = getByRole("radio", { name: "원격" });
    expect(local.getAttribute("aria-checked")).toBe("true");
    expect(remote.id).not.toBe(local.id);
    await user.click(getByText("원격"));
    expect(remote.getAttribute("aria-checked")).toBe("true");
  });
});
