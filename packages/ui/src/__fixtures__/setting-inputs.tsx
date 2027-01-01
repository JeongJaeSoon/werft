import type { JSX } from "react";

import {
  SettingInput,
  type SettingInputKind,
} from "../patterns/setting-input.tsx";
import { Field, FieldLabel } from "../primitives/field.tsx";
import { NativeSelectOption } from "../primitives/native-select.tsx";

/** One field of every kind: a kind added without its own does not compile. */
const KINDS = {
  number: (
    <SettingInput
      kind="number"
      aria-label="숫자와 단위"
      defaultValue={180}
      unit="일"
    />
  ),
  choice: (
    <SettingInput kind="choice" aria-label="하나 고르기">
      <NativeSelectOption value="off">끄기</NativeSelectOption>
    </SettingInput>
  ),
  text: <SettingInput kind="text" aria-label="짧은 글" defaultValue="한빛랩" />,
  address: (
    <SettingInput
      kind="address"
      aria-label="주소"
      defaultValue="https://werft.example.com"
    />
  ),
  lines: (
    <SettingInput
      kind="lines"
      aria-label="여러 줄"
      defaultValue={"docs.example.com\nwiki.example.com"}
    />
  ),
  secret: (
    <SettingInput
      kind="secret"
      aria-label="비밀 값"
      placeholder="새 값을 붙여 넣으세요"
    />
  ),
} satisfies Record<SettingInputKind, JSX.Element>;

/** Every kind of a setting's field, as wide as its kind says. */
export function SettingInputs(): JSX.Element {
  return (
    <div className="flex max-w-120 flex-col gap-4" data-slot="setting-inputs">
      {Object.entries(KINDS).map(([kind, field]) => (
        <Field key={kind} data-kind={kind}>
          <FieldLabel>{field.props["aria-label"]}</FieldLabel>
          {field}
        </Field>
      ))}
    </div>
  );
}
