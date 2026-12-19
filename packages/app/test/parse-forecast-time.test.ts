import { describe, expect, test } from "bun:test";
import {
  getNowHourFloat,
  nzWallClockToUtcMs,
  parseForecastTime,
  type ForecastWindow,
} from "../src/time/parse-forecast-time.ts";

// Issued: Sat 19 Dec 2026 00:00 UTC = Sat 19 Dec 2026 13:00 NZDT (UTC+13)
// Now:    Sat 19 Dec 2026 03:00 UTC = Sat 19 Dec 2026 16:00 NZDT (f003.0h)
const BASE_WINDOW: ForecastWindow = {
  issuedAtMs: Date.parse("2026-12-19T00:00:00Z"),
  minHour: 0,
  maxHour: 240,
  totalMaxHour: 240,
  nowMs: Date.parse("2026-12-19T03:00:00Z"),
};

describe("parseForecastTime (NZDT Pacific/Auckland)", () => {
  test("parses quick keywords: now, start/init, end", () => {
    expect(getNowHourFloat(BASE_WINDOW)).toBe(3);

    const nowRes = parseForecastTime("now", BASE_WINDOW);
    expect(nowRes.status).toBe("ok");
    if (nowRes.status === "ok") expect(nowRes.hourFloat).toBe(3);

    const startRes = parseForecastTime("init", BASE_WINDOW);
    expect(startRes.status).toBe("ok");
    if (startRes.status === "ok") expect(startRes.hourFloat).toBe(0);

    const endRes = parseForecastTime("end", BASE_WINDOW);
    expect(endRes.status).toBe("ok");
    if (endRes.status === "ok") expect(endRes.hourFloat).toBe(240);
  });

  test("parses forecast offsets: +24h, h48, 24h, f048, in 6h, in 2 days, d3 6pm", () => {
    const p24 = parseForecastTime("+24h", BASE_WINDOW);
    expect(p24.status).toBe("ok");
    if (p24.status === "ok") expect(p24.hourFloat).toBe(24);

    const h48 = parseForecastTime("h48", BASE_WINDOW);
    expect(h48.status).toBe("ok");
    if (h48.status === "ok") expect(h48.hourFloat).toBe(48);

    const bare24h = parseForecastTime("24h", BASE_WINDOW);
    expect(bare24h.status).toBe("ok");
    if (bare24h.status === "ok") expect(bare24h.hourFloat).toBe(24);

    const f48 = parseForecastTime("f048", BASE_WINDOW);
    expect(f48.status).toBe("ok");
    if (f48.status === "ok") expect(f48.hourFloat).toBe(48);

    const in6 = parseForecastTime("in 6h", BASE_WINDOW);
    expect(in6.status).toBe("ok");
    if (in6.status === "ok") expect(in6.hourFloat).toBe(9); // now (3h) + 6h

    const in2d = parseForecastTime("in 2 days", BASE_WINDOW);
    expect(in2d.status).toBe("ok");
    if (in2d.status === "ok") expect(in2d.hourFloat).toBe(51); // 3h + 48h

    // d0 = today (Sat 19 Dec 16:00 NZDT = f003h), d1 = tomorrow (Sun 20 Dec 12:00 NZDT = f023h)
    const d0 = parseForecastTime("d0", BASE_WINDOW);
    expect(d0.status).toBe("ok");
    if (d0.status === "ok") expect(d0.hourFloat).toBe(3);

    const d1 = parseForecastTime("d1", BASE_WINDOW);
    expect(d1.status).toBe("ok");
    if (d1.status === "ok") expect(d1.hourFloat).toBe(23);

    // d2 6pm = Mon 21 Dec 18:00 NZDT (+2 NZ calendar days from Sat 19) = 21 Dec 05:00 UTC = +53h
    const d2 = parseForecastTime("d2 6pm", BASE_WINDOW);
    expect(d2.status).toBe("ok");
    if (d2.status === "ok") expect(d2.hourFloat).toBe(53);

    // +2d 6pm alias
    const plus2d = parseForecastTime("+2d 6pm", BASE_WINDOW);
    expect(plus2d.status).toBe("ok");
    if (plus2d.status === "ok") expect(plus2d.hourFloat).toBe(53);
  });

  test("parses relative days: today, tonight, tomorrow 9am", () => {
    // today = Sat 19 Dec 16:00 NZDT = f003h
    const today = parseForecastTime("today", BASE_WINDOW);
    expect(today.status).toBe("ok");
    if (today.status === "ok") expect(today.hourFloat).toBe(3);

    // tonight = Sat 19 Dec 20:00 NZDT = 07:00 UTC = f007h
    const tonight = parseForecastTime("tonight", BASE_WINDOW);
    expect(tonight.status).toBe("ok");
    if (tonight.status === "ok") expect(tonight.hourFloat).toBe(7);

    // tomorrow 9am = Sun 20 Dec 09:00 NZDT = Sat 19 Dec 20:00 UTC = f020h
    const tmr9 = parseForecastTime("tomorrow 9am", BASE_WINDOW);
    expect(tmr9.status).toBe("ok");
    if (tmr9.status === "ok") expect(tmr9.hourFloat).toBe(20);
  });

  test("parses forward-anchored weekdays: Sat 18:00, Sunday morning, Mon, and past-hour wrap", () => {
    // Sat 18:00 NZDT (2 hours ahead of now 16:00) = 05:00 UTC = f005h
    const sat18 = parseForecastTime("Sat 18:00", BASE_WINDOW);
    expect(sat18.status).toBe("ok");
    if (sat18.status === "ok") expect(sat18.hourFloat).toBe(5);

    // Sat 10:00 NZDT is in the past relative to 16:00 -> wraps forward to next Sat 26 Dec 10:00 NZDT = 25 Dec 21:00 UTC = f165h
    const sat10 = parseForecastTime("Sat 10:00", BASE_WINDOW);
    expect(sat10.status).toBe("ok");
    if (sat10.status === "ok") expect(sat10.hourFloat).toBe(165);

    // Sunday morning (09:00 NZDT Sun 20 Dec) = f020h
    const sunMorn = parseForecastTime("Sunday morning", BASE_WINDOW);
    expect(sunMorn.status).toBe("ok");
    if (sunMorn.status === "ok") expect(sunMorn.hourFloat).toBe(20);

    // Mon (default 12:00 NZDT Mon 21 Dec) = Sun 20 Dec 23:00 UTC = f047h
    const mon = parseForecastTime("Mon", BASE_WINDOW);
    expect(mon.status).toBe("ok");
    if (mon.status === "ok") expect(mon.hourFloat).toBe(47);
  });

  test("parses NZ calendar dates (DD/MM strictly, named months, ISO YYYY-MM-DD)", () => {
    // 25 Dec 6pm = 25 Dec 18:00 NZDT = 25 Dec 05:00 UTC = 6*24 + 5 = f149h
    const xmasEve = parseForecastTime("25 Dec 6pm", BASE_WINDOW);
    expect(xmasEve.status).toBe("ok");
    if (xmasEve.status === "ok") expect(xmasEve.hourFloat).toBe(149);

    // 25/12 09:00 (NZ DD/MM, NOT US MM/DD) = 24 Dec 20:00 UTC = 5*24 + 20 = f140h
    const xmasMorn = parseForecastTime("25/12 09:00", BASE_WINDOW);
    expect(xmasMorn.status).toBe("ok");
    if (xmasMorn.status === "ok") expect(xmasMorn.hourFloat).toBe(140);

    // 2026-12-22 15:00 NZDT = 22 Dec 02:00 UTC = 3*24 + 2 = f074h
    const iso = parseForecastTime("2026-12-22 15:00", BASE_WINDOW);
    expect(iso.status).toBe("ok");
    if (iso.status === "ok") expect(iso.hourFloat).toBe(74);
  });

  test("handles DST transitions accurately across NZDT -> NZST (April) and NZST -> NZDT (September)", () => {
    // April 2026: DST ends first Sunday (5 April 2026).
    // 4 Apr 12:00 NZDT (UTC+13) = 3 Apr 23:00 UTC
    expect(nzWallClockToUtcMs(2026, 4, 4, 12, 0)).toBe(Date.parse("2026-04-03T23:00:00Z"));
    // 6 Apr 12:00 NZST (UTC+12) = 6 Apr 00:00 UTC
    expect(nzWallClockToUtcMs(2026, 4, 6, 12, 0)).toBe(Date.parse("2026-04-06T00:00:00Z"));

    const aprilWindow: ForecastWindow = {
      issuedAtMs: Date.parse("2026-04-04T00:00:00Z"),
      minHour: 0,
      maxHour: 240,
      totalMaxHour: 240,
      nowMs: Date.parse("2026-04-04T00:00:00Z"),
    };
    // 6 Apr 12:00 NZST = 2026-04-06T00:00:00Z -> exactly +48h from 2026-04-04T00:00:00Z
    const postDst = parseForecastTime("6 Apr 12:00", aprilWindow);
    expect(postDst.status).toBe("ok");
    if (postDst.status === "ok") expect(postDst.hourFloat).toBe(48);

    // September 2026: DST starts last Sunday (27 September 2026).
    // 26 Sep 12:00 NZST (UTC+12) = 26 Sep 00:00 UTC
    expect(nzWallClockToUtcMs(2026, 9, 26, 12, 0)).toBe(Date.parse("2026-09-26T00:00:00Z"));
    // 28 Sep 12:00 NZDT (UTC+13) = 27 Sep 23:00 UTC
    expect(nzWallClockToUtcMs(2026, 9, 28, 12, 0)).toBe(Date.parse("2026-09-27T23:00:00Z"));
  });

  test("returns streaming, out_of_range, and invalid states cleanly", () => {
    const partialWindow: ForecastWindow = {
      ...BASE_WINDOW,
      maxHour: 48, // Wave 1 loaded, Wave 2 still streaming up to 240h
      totalMaxHour: 240,
    };

    const streaming = parseForecastTime("h96", partialWindow);
    expect(streaming.status).toBe("streaming");
    if (streaming.status === "streaming") {
      expect(streaming.targetHour).toBe(96);
      expect(streaming.message).toContain("+96h");
      expect(streaming.message).toContain("+48h");
    }

    const tooEarly = parseForecastTime("18 Dec 12:00", BASE_WINDOW);
    expect(tooEarly.status).toBe("out_of_range");

    const tooLate = parseForecastTime("31 Dec 12:00", BASE_WINDOW);
    expect(tooLate.status).toBe("out_of_range");

    const gibberish = parseForecastTime("asdf", BASE_WINDOW);
    expect(gibberish.status).toBe("invalid");
  });
});
