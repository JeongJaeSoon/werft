import { describe, expect, test } from "bun:test";
import {
  CONVERSATION_TURN_PRIORITY_CLASS_VALUES,
  type ConversationCallClass,
  type ConversationTurnPriorityClass,
} from "@werft-ai/contracts";
import { providerCallGrade } from "./provider-call-grade.ts";

const session = (sentByPerson: boolean, fromPersonMessage: boolean) =>
  providerCallGrade({
    call: "session",
    turn: { sentByPerson, fromPersonMessage },
    attemptEndedTurn: true,
  });

const conversation = (
  callClass: ConversationCallClass | null,
  priorityClass: ConversationTurnPriorityClass | null,
) => providerCallGrade({ call: "conversation", callClass, priorityClass });

describe("providerCallGrade", () => {
  test("a task turn a person sent, or one their message handed on, is first", () => {
    expect(session(true, false)).toBe("first");
    expect(session(false, true)).toBe("first");
    expect(session(true, true)).toBe("first");
  });

  test("any other task turn is second", () => {
    expect(session(false, false)).toBe("second");
  });

  test("a session call between the attempt's turns is second", () => {
    expect(
      providerCallGrade({
        call: "session",
        turn: null,
        attemptEndedTurn: true,
      }),
    ).toBe("second");
  });

  test("a session call before the attempt's first turn ended is first", () => {
    expect(
      providerCallGrade({
        call: "session",
        turn: null,
        attemptEndedTurn: false,
      }),
    ).toBe("first");
  });

  test("a running turn a person sent stays first, whatever the attempt ended before", () => {
    for (const attemptEndedTurn of [false, true]) {
      expect(
        providerCallGrade({
          call: "session",
          turn: { sentByPerson: true, fromPersonMessage: false },
          attemptEndedTurn,
        }),
      ).toBe("first");
    }
  });

  test("an m2 turn a person called for or a thread reply is first, an overheard one second", () => {
    expect(conversation("m2", "called")).toBe("first");
    expect(conversation("m2", "engaged")).toBe("first");
    expect(conversation("m2", "overheard")).toBe("second");
  });

  test("an m2 turn that woke on a schedule is second; called and engaged stay first", () => {
    expect(conversation("m2", "scheduled")).toBe("second");
    expect(conversation("m2", "called")).toBe("first");
    expect(conversation("m2", "engaged")).toBe("first");
    expect(conversation(null, "scheduled")).toBe("first");
  });

  test("judgment and summary calls are second, whatever the turn", () => {
    for (const priority of [null, ...CONVERSATION_TURN_PRIORITY_CLASS_VALUES]) {
      expect(conversation("m1", priority)).toBe("second");
      expect(conversation("summary", priority)).toBe("second");
    }
  });

  test("a check of an answer is second", () => {
    expect(
      providerCallGrade({
        call: "conversation",
        callClass: null,
        priorityClass: null,
        checksAnswer: true,
      }),
    ).toBe("second");
  });

  test("a conversation call whose class or turn cannot be told is first", () => {
    expect(conversation("m2", null)).toBe("first");
    expect(conversation(null, null)).toBe("first");
    expect(conversation(null, "overheard")).toBe("first");
  });
});
