import { describe, expect, test } from "bun:test";
import { parseGfsIdx, selectShortIntervalApcp, selectWeatherTargets } from "../src/idx.ts";

const SAMPLE_IDX = [
  "1:0:d=2026121900:PRMSL:mean sea level:3 hour fcst:",
  "2:842100:d=2026121900:UGRD:10 m above ground:3 hour fcst:",
  "3:1512345:d=2026121900:VGRD:10 m above ground:3 hour fcst:",
  "4:2190000:d=2026121900:APCP:surface:0-3 hour acc fcst:",
  "5:2650000:d=2026121900:TMP:2 m above ground:3 hour fcst:",
].join("\n");

describe("parseGfsIdx", () => {
  test("extracts exact inclusive byte ranges and selects all 4 targets", () => {
    const entries = parseGfsIdx(SAMPLE_IDX);
    expect(entries).toHaveLength(5);
    expect(entries[0]?.byteStart).toBe(0);
    expect(entries[0]?.byteEnd).toBe(842099);
    expect(entries[4]?.byteEnd).toBeUndefined();

    const targets = selectWeatherTargets(entries);
    expect(targets.prmsl?.byteStart).toBe(0);
    expect(targets.prmsl?.byteEnd).toBe(842099);
    expect(targets.u10?.byteStart).toBe(842100);
    expect(targets.v10?.byteStart).toBe(1512345);
    expect(targets.apcpAll).toHaveLength(1);
    expect(targets.apcpAll[0]?.forecastInfo).toBe("0-3 hour acc fcst");
  });

  test("selectShortIntervalApcp picks shortest <= 6h resetting bucket and returns undefined for f000", () => {
    const idxF006 = parseGfsIdx(
      [
        "1:0:d=2026121900:APCP:surface:0-6 hour acc fcst:",
        "2:500:d=2026121900:APCP:surface:3-6 hour acc fcst:",
      ].join("\n"),
    );
    const picked6 = selectShortIntervalApcp(selectWeatherTargets(idxF006).apcpAll, 6);
    expect(picked6?.forecastInfo).toBe("3-6 hour acc fcst");

    const idxF012 = parseGfsIdx(
      [
        "1:0:d=2026121900:APCP:surface:0-12 hour acc fcst:",
        "2:500:d=2026121900:APCP:surface:6-12 hour acc fcst:",
      ].join("\n"),
    );
    const picked12 = selectShortIntervalApcp(selectWeatherTargets(idxF012).apcpAll, 12);
    expect(picked12?.forecastInfo).toBe("6-12 hour acc fcst");

    expect(selectShortIntervalApcp(selectWeatherTargets(idxF006).apcpAll, 0)).toBeUndefined();
  });
});
