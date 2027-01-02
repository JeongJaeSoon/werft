import { describe, expect, test } from "bun:test";

import { inTimeZone } from "../test-support/time-zone.ts";
import {
  formatClockTime,
  formatDay,
  formatDuration,
  formatTableDateTime,
  formatTimestamp,
  zonedDay,
} from "./format-timestamp.ts";

// 2026-11-11 09:42 and 15:05 in Seoul.
const MORNING = "2026-11-11T00:42:00.000Z";
const AFTERNOON = "2026-11-11T06:05:00.000Z";

describe("formatClockTime", () => {
  test("ko·en·ja 모두 24시간제로, 자정은 00시로 적는다", () => {
    for (const locale of ["ko", "en", "ja"] as const) {
      expect(formatClockTime(AFTERNOON, locale)).toBe("15:05");
      expect(formatClockTime("2026-11-10T15:30:00.000Z", locale)).toBe("00:30");
    }
  });
});

describe("formatTimestamp", () => {
  test("러너의 시간대·ICU와 무관하게 세 언어 모두 서울 시각의 같은 문자열을 만든다", () => {
    // Pinned literally: `dateStyle: "short"` rendered the year as "26" on
    // macOS and "2026" on the CI runner.
    for (const [at, locale, text] of [
      ["2026-09-21T02:15:00.000Z", "ko", "2026. 09. 21. 11:15"],
      // An instant before 15:00Z still belongs to that day; the next one
      // rolls over, at hour 00 rather than 24.
      ["2026-09-21T14:59:59.000Z", "ko", "2026. 09. 21. 23:59"],
      ["2026-09-21T15:00:00.000Z", "ko", "2026. 09. 22. 00:00"],
      ["2026-09-21T02:15:00.000Z", "en", "Sep 21, 2026, 11:15"],
      ["2026-09-21T15:00:00.000Z", "en", "Sep 22, 2026, 00:00"],
      ["2026-09-21T02:15:00.000Z", "ja", "2026/09/21 11:15"],
      ["2026-09-21T15:00:00.000Z", "ja", "2026/09/22 00:00"],
    ] as const) {
      expect(formatTimestamp(at, locale)).toBe(text);
    }
  });

  test("날짜가 아니면 받은 문자열을 그대로 둔다", () => {
    expect(formatTimestamp("나중에")).toBe("나중에");
  });
});

describe("formatTableDateTime", () => {
  test("연도 없이 월·일과 24시간제 시각을 적는다", () => {
    expect(formatTableDateTime(MORNING, "ko")).toBe("11월 11일 09:42");
    expect(formatTableDateTime(AFTERNOON, "ko")).toBe("11월 11일 15:05");
    expect(formatTableDateTime(MORNING, "en")).toBe("Nov 11, 09:42");
    expect(formatTableDateTime(AFTERNOON, "en")).toBe("Nov 11, 15:05");
    expect(formatTableDateTime(MORNING, "ja")).toBe("11月11日 9:42");
    expect(formatTableDateTime(AFTERNOON, "ja")).toBe("11月11日 15:05");
  });

  test("시각이 아니면 받은 글자를 그대로 돌려준다", () => {
    expect(formatTableDateTime("not-a-time")).toBe("not-a-time");
    expect(formatTableDateTime("not-a-time", "ko", { now: Date.now() })).toBe(
      "not-a-time",
    );
  });

  test("서울 시각으로 날짜가 넘어간다", () => {
    expect(formatTableDateTime("2026-11-10T15:30:00.000Z", "ko")).toBe(
      "11월 11일 00:30",
    );
    expect(formatTimestamp("2026-11-10T15:30:00.000Z", "ko")).toBe(
      "2026. 11. 11. 00:30",
    );
  });
});

describe("formatTableDateTime 오늘·어제", () => {
  // 2026-12-18 14:00 in Seoul.
  const NOW = Date.parse("2026-12-18T05:00:00.000Z");
  const SEOUL = { now: NOW, timeZone: "Asia/Seoul" };

  test("오늘과 어제는 말과 시각만, 그보다 앞은 날짜와 시각을 적는다", () => {
    const today = "2026-12-18T04:52:00.000Z";
    const yesterday = "2026-12-17T08:31:00.000Z";
    const older = "2026-12-09T00:02:00.000Z";
    expect(formatTableDateTime(today, "ko", SEOUL)).toBe("오늘 13:52");
    expect(formatTableDateTime(yesterday, "ko", SEOUL)).toBe("어제 17:31");
    expect(formatTableDateTime(older, "ko", SEOUL)).toBe("12월 9일 09:02");
    expect(formatTableDateTime(today, "en", SEOUL)).toBe("Today 13:52");
    expect(formatTableDateTime(yesterday, "en", SEOUL)).toBe("Yesterday 17:31");
    expect(formatTableDateTime(older, "en", SEOUL)).toBe("Dec 9, 09:02");
    expect(formatTableDateTime(today, "ja", SEOUL)).toBe("今日 13:52");
    expect(formatTableDateTime(yesterday, "ja", SEOUL)).toBe("昨日 17:31");
    expect(formatTableDateTime(older, "ja", SEOUL)).toBe("12月9日 9:02");
  });

  test("inSentence는 영어의 오늘·어제를 소문자로 적고 날짜와 ko·ja는 그대로다", () => {
    const inSentence = { ...SEOUL, inSentence: true };
    expect(
      formatTableDateTime("2026-12-18T04:52:00.000Z", "en", inSentence),
    ).toBe("today 13:52");
    expect(
      formatTableDateTime("2026-12-17T08:31:00.000Z", "en", inSentence),
    ).toBe("yesterday 17:31");
    expect(
      formatTableDateTime("2026-12-09T00:02:00.000Z", "en", inSentence),
    ).toBe("Dec 9, 09:02");
    expect(
      formatTableDateTime("2026-12-18T04:52:00.000Z", "ko", inSentence),
    ).toBe("오늘 13:52");
  });

  test("그저께 자정 직전은 날짜로 적는다", () => {
    expect(formatTableDateTime("2026-12-16T14:59:59.000Z", "ko", SEOUL)).toBe(
      "12월 16일 23:59",
    );
  });

  test("now 없이는 오늘이어도 날짜를 적는다", () => {
    expect(formatTableDateTime("2026-12-18T04:52:00.000Z", "ko")).toBe(
      "12월 18일 13:52",
    );
  });

  test("서울 자정 직전과 직후에 오늘과 어제가 갈린다", () => {
    const beforeMidnight = "2026-12-17T14:59:59.000Z";
    const atMidnight = "2026-12-17T15:00:00.000Z";
    const justAfter = { now: Date.parse(atMidnight), timeZone: "Asia/Seoul" };
    expect(formatTableDateTime(beforeMidnight, "ko", justAfter)).toBe(
      "어제 23:59",
    );
    expect(formatTableDateTime(atMidnight, "ko", justAfter)).toBe("오늘 00:00");
    const justBefore = {
      now: Date.parse("2026-12-17T14:59:59.999Z"),
      timeZone: "Asia/Seoul",
    };
    expect(formatTableDateTime(beforeMidnight, "ko", justBefore)).toBe(
      "오늘 23:59",
    );
    expect(
      formatTableDateTime("2026-12-16T15:00:00.000Z", "ko", justBefore),
    ).toBe("오늘 00:00");
    expect(
      formatTableDateTime("2026-12-16T14:59:59.000Z", "ko", justBefore),
    ).toBe("어제 23:59");
  });

  test("같은 순간도 시간대가 다른 두 사람에게는 다른 날이다", () => {
    const at = "2026-12-17T20:00:00.000Z";
    const now = Date.parse("2026-12-18T01:00:00.000Z");
    expect(formatTableDateTime(at, "ko", { now, timeZone: "Asia/Seoul" })).toBe(
      "오늘 05:00",
    );
    expect(formatTableDateTime(at, "ko", { now, timeZone: "UTC" })).toBe(
      "어제 20:00",
    );
    expect(formatTableDateTime(at, "en", { now, timeZone: "UTC" })).toBe(
      "Yesterday 20:00",
    );
  });

  test("UTC 자정 직전과 직후에 오늘과 어제가 갈린다", () => {
    const now = Date.parse("2026-12-18T00:00:00.000Z");
    const beforeMidnight = "2026-12-17T23:59:59.000Z";
    expect(
      formatTableDateTime(beforeMidnight, "ko", { now, timeZone: "UTC" }),
    ).toBe("어제 23:59");
    expect(
      formatTableDateTime(beforeMidnight, "ko", {
        now,
        timeZone: "Asia/Seoul",
      }),
    ).toBe("오늘 08:59");
    expect(
      formatTableDateTime("2026-12-16T23:59:59.000Z", "ko", {
        now,
        timeZone: "UTC",
      }),
    ).toBe("12월 16일 23:59");
    expect(
      formatTableDateTime("2026-12-18T00:00:00.000Z", "ko", {
        now,
        timeZone: "UTC",
      }),
    ).toBe("오늘 00:00");
    const justBefore = {
      now: Date.parse("2026-12-17T23:59:59.999Z"),
      timeZone: "UTC",
    };
    expect(formatTableDateTime(beforeMidnight, "ko", justBefore)).toBe(
      "오늘 23:59",
    );
    expect(
      formatTableDateTime("2026-12-16T23:59:59.000Z", "ko", justBefore),
    ).toBe("어제 23:59");
  });

  test("새해 첫날의 어제는 지난해 12월 31일이다", () => {
    const newYear = {
      now: Date.parse("2027-01-01T03:00:00.000Z"),
      timeZone: "Asia/Seoul",
    };
    expect(formatTableDateTime("2026-12-31T14:00:00.000Z", "ko", newYear)).toBe(
      "어제 23:00",
    );
    expect(formatTableDateTime("2026-12-30T14:00:00.000Z", "ko", newYear)).toBe(
      "12월 30일 23:00",
    );
  });

  test("오늘 안의 뒤 시각은 오늘로, 내일은 날짜로 적는다", () => {
    expect(formatTableDateTime("2026-12-18T08:00:00.000Z", "ko", SEOUL)).toBe(
      "오늘 17:00",
    );
    expect(formatTableDateTime("2026-12-19T00:00:00.000Z", "ko", SEOUL)).toBe(
      "12월 19일 09:00",
    );
  });
});

describe("보는 사람의 시간대", () => {
  test("시간대를 주지 않으면 브라우저 시간대의 날짜와 시각으로 적는다", async () => {
    // 2026-11-10 19:42 in New York (EST).
    await inTimeZone("America/New_York", () => {
      expect(formatTimestamp(MORNING, "ko")).toBe("2026. 11. 10. 19:42");
      expect(formatTimestamp(MORNING, "en")).toBe("Nov 10, 2026, 19:42");
      expect(formatTableDateTime(MORNING, "ko")).toBe("11월 10일 19:42");
      expect(formatTableDateTime(MORNING, "ja")).toBe("11月10日 19:42");
      expect(formatClockTime(MORNING, "en")).toBe("19:42");
      // 01:05 on the 11th there: the evening before is yesterday.
      expect(
        formatTableDateTime(MORNING, "ko", { now: Date.parse(AFTERNOON) }),
      ).toBe("어제 19:42");
    });
    expect(formatTableDateTime(MORNING, "ko")).toBe("11월 11일 09:42");
  });
});

describe("zonedDay", () => {
  test("시간대의 벽시계로 날과 그날 안의 시각을 센다", () => {
    const at = Date.parse("2026-12-17T15:00:00.250Z");
    const seoul = zonedDay(at, "Asia/Seoul");
    const utc = zonedDay(at, "UTC");
    expect(seoul.day - utc.day).toBe(1);
    expect(seoul.msIntoDay).toBe(250);
    expect(utc.msIntoDay).toBe(15 * 3_600_000 + 250);
    expect(utc.day).toBe(Date.UTC(2026, 11, 17) / 86_400_000);
  });
});

describe("formatDay", () => {
  test("오늘과 어제는 말로, 그 앞은 날짜로, 읽는 사람의 달력을 따른다", async () => {
    // 00:30 on the 12th in Seoul, still the 11th in New York.
    const now = Date.parse("2026-11-11T15:30:00.000Z");
    await inTimeZone("Asia/Seoul", () => {
      expect(formatDay("2026-11-11T15:01:00.000Z", "ko", now)).toBe("오늘");
      expect(formatDay(AFTERNOON, "ko", now)).toBe("어제");
      expect(formatDay(AFTERNOON, "en", now)).toBe("Yesterday");
      expect(formatDay("2026-11-10T06:05:00.000Z", "ko", now)).toBe(
        "11월 10일",
      );
      expect(formatDay("2026-11-10T06:05:00.000Z", "en", now)).toBe("Nov 10");
      expect(formatDay("2026-11-10T06:05:00.000Z", "ja", now)).toBe("11月10日");
    });
    await inTimeZone("America/New_York", () => {
      expect(formatDay(AFTERNOON, "ja", now)).toBe("今日");
    });
  });
});

describe("formatDuration", () => {
  const MINUTE = 60_000;

  test("분 단위로, 1시간부터는 시간과 분으로 적는다", () => {
    expect(formatDuration(0.5 * MINUTE, "ko")).toBe("1분 미만");
    expect(formatDuration(18 * MINUTE, "ko")).toBe("18분");
    expect(formatDuration(65 * MINUTE, "ko")).toBe("1시간 5분");
    expect(formatDuration(120 * MINUTE, "ko")).toBe("2시간");
    expect(formatDuration(18 * MINUTE, "en")).toBe("18 min");
    expect(formatDuration(65 * MINUTE, "en")).toBe("1 h 5 min");
    expect(formatDuration(0.5 * MINUTE, "en")).toBe("<1 min");
    expect(formatDuration(65 * MINUTE, "ja")).toBe("1時間5分");
    expect(formatDuration(0.5 * MINUTE, "ja")).toBe("1分未満");
  });

  test("음수이거나 수가 아니면 null이다", () => {
    expect(formatDuration(-1)).toBeNull();
    expect(formatDuration(Number.NaN)).toBeNull();
  });
});
