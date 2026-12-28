import type { AgentCharacter } from "@werft-ai/contracts";
import {
  Button,
  CHARACTER_KINDS,
  CharacterFigure,
  CharacterTile,
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  RadioGroup,
  RadioGroupTile,
  Text,
} from "@werft-ai/ui";
import { useId, useState } from "react";
import { useI18n } from "../i18n/i18n.tsx";
import { COLORS } from "./character-value.ts";

const FIRST: AgentCharacter = { kind: "boat", color: "red" };

const GRID =
  "grid-cols-5 justify-items-center gap-0 max-md:gap-1 md:grid-cols-10";

/**
 * A button that opens every kind and color at once. Nothing leaves the board
 * until its own button is pressed, so arrow keys may walk over the choices.
 */
export function CharacterPicker({
  label,
  value,
  busy = false,
  onPick,
}: {
  readonly label: string;
  readonly value: AgentCharacter | undefined;
  /** The last pick is still being saved. */
  readonly busy?: boolean;
  readonly onPick: (character: AgentCharacter) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(FIRST);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next && busy) return;
        if (next) setDraft(value ?? FIRST);
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-disabled={busy || undefined}
        >
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t("character.title")}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col items-center gap-2">
          <CharacterFigure character={draft} />
          <Text as="span" variant="sub">
            {t(`character.kind.${draft.kind}`)} ·{" "}
            {t(`character.color.${draft.color}`)}
          </Text>
        </div>
        <div className="flex flex-col gap-2">
          <Text id={`${id}kind`} weight="medium">
            {t("character.kind")}
          </Text>
          <RadioGroup
            aria-labelledby={`${id}kind`}
            className={GRID}
            value={draft.kind}
            onValueChange={(kind) =>
              setDraft({ ...draft, kind: kind as AgentCharacter["kind"] })
            }
          >
            {CHARACTER_KINDS.map((kind) => (
              <RadioGroupTile
                key={kind}
                value={kind}
                aria-label={t(`character.kind.${kind}`)}
              >
                <CharacterTile character={{ ...draft, kind }} size="lg" />
              </RadioGroupTile>
            ))}
          </RadioGroup>
        </div>
        <div className="flex flex-col gap-2">
          <Text id={`${id}color`} weight="medium">
            {t("character.color")}
          </Text>
          <RadioGroup
            aria-labelledby={`${id}color`}
            className={GRID}
            value={draft.color}
            onValueChange={(color) =>
              setDraft({ ...draft, color: color as AgentCharacter["color"] })
            }
          >
            {COLORS.map((color) => (
              <RadioGroupTile
                key={color}
                value={color}
                aria-label={t(`character.color.${color}`)}
              >
                <CharacterTile character={{ ...draft, color }} size="lg" />
              </RadioGroupTile>
            ))}
          </RadioGroup>
        </div>
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t("common.cancel")}
            </Button>
          </DialogClose>
          <Button
            type="button"
            onClick={() => {
              setOpen(false);
              onPick(draft);
            }}
          >
            {t("character.use")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
