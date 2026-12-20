import { describe, expect, test } from "bun:test";
import {
  buildRainSpells,
  buildWindSpells,
  findNextFineSummary,
  formatDurationCompact,
  spellConfidence,
  type PointTimelineSample,
} from "../src/time/spells.ts";

const ISSUED_MS = Date.parse("2026-12-19T12:00:00Z");

describe("Fine/Wet and Wind spell grouping", () => {
  test("groups contiguous fine and wet periods with peak intensity and total mm", () => {
    const samples: PointTimelineSample[] = [
      { hour: 0, rain3HrMm: 0.0, windKnots: 8 },
      { hour: 3, rain3HrMm: 0.1, windKnots: 9 },   // fine (0..3)
      { hour: 6, rain3HrMm: 0.0, windKnots: 12 },  // fine (3..6)
      { hour: 9, rain3HrMm: 1.2, windKnots: 18 },  // wet light (6..9)
      { hour: 12, rain3HrMm: 5.5, windKnots: 24 }, // wet moderate (9..12)
      { hour: 15, rain3HrMm: 0.2, windKnots: 7 },  // fine (12..15)
    ];

    const spells = buildRainSpells(samples, ISSUED_MS, 0, 15);
    expect(spells).toHaveLength(3);

    expect(spells[0]).toMatchObject({
      kind: "fine",
      intensity: "fine",
      startHour: 0,
      endHour: 6,
      durationHours: 6,
      label: "Fine 6h",
    });
    expect(spells[0]!.leftPct).toBeCloseTo(0, 4);
    expect(spells[0]!.widthPct).toBeCloseTo(40, 4);

    expect(spells[1]).toMatchObject({
      kind: "wet",
      intensity: "moderate",
      startHour: 6,
      endHour: 12,
      durationHours: 6,
      label: "Wet 6h",
    });
    expect(spells[1]!.totalMm).toBeCloseTo(6.7, 4);
    expect(spells[1]!.maxWindKnots).toBe(24);

    expect(spells[2]).toMatchObject({
      kind: "fine",
      startHour: 12,
      endHour: 15,
      durationHours: 3,
      label: "Fine 3h",
    });
  });

  test("groups contiguous wind bands (calm, breezy, strong, gale)", () => {
    const samples: PointTimelineSample[] = [
      { hour: 0, rain3HrMm: 0, windKnots: 5 },
      { hour: 3, rain3HrMm: 0, windKnots: 8 },  // calm
      { hour: 6, rain3HrMm: 0, windKnots: 9 },  // calm
      { hour: 9, rain3HrMm: 0, windKnots: 15 }, // breezy
      { hour: 12, rain3HrMm: 0, windKnots: 32 }, // gale
    ];

    const wind = buildWindSpells(samples, ISSUED_MS, 0, 12);
    expect(wind.map((w) => [w.band, w.durationHours])).toEqual([
      ["calm", 6],
      ["breezy", 3],
      ["gale", 3],
    ]);
  });

  test("formats durations cleanly in hours (<48h) and days (>=48h)", () => {
    expect(formatDurationCompact(6)).toBe("6h");
    expect(formatDurationCompact(36)).toBe("36h");
    expect(formatDurationCompact(48)).toBe("2d");
    expect(formatDurationCompact(60)).toBe("2.5d");
  });

  test("tapers spellConfidence after Day 4 (96h) and summarizes active/next fine spells", () => {
    expect(spellConfidence(24)).toBe(1);
    expect(spellConfidence(96)).toBe(1);
    expect(spellConfidence(168)).toBeLessThan(1);
    expect(spellConfidence(240)).toBeCloseTo(0.72, 2);

    const samples: PointTimelineSample[] = [
      { hour: 0, rain3HrMm: 0, windKnots: 10 },
      { hour: 3, rain3HrMm: 2.5, windKnots: 18 },
      { hour: 6, rain3HrMm: 4.0, windKnots: 22 },
      { hour: 9, rain3HrMm: 0.0, windKnots: 8 },
      { hour: 12, rain3HrMm: 0.0, windKnots: 6 },
    ];
    const spells = buildRainSpells(samples, ISSUED_MS, 0, 12);

    const duringWet = findNextFineSummary(spells, 3, ISSUED_MS);
    expect(duringWet?.status).toBe("upcoming");
    expect(duringWet?.targetHour).toBe(6);
    expect(duringWet?.label).toContain("Next fine:");

    const duringFine = findNextFineSummary(spells, 9, ISSUED_MS);
    expect(duringFine?.status).toBe("now");
    expect(duringFine?.label).toContain("Fine");
  });
});
