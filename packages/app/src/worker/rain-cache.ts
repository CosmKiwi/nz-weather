import { combinePrecip6Hr, type DecodedWeatherFrame } from "@cosmkiwi/nz-weather";

/**
 * Maintains decoded weather frames and an O(1)-updated rolling 6-hour
 * precipitation cache (summing `hour - 3` + `hour` when adjacent).
 */
export class FrameStore {
  readonly frames = new Map<number, DecodedWeatherFrame>();
  readonly rain6HrCache = new Map<number, Float32Array>();
  readonly sortedHours: number[] = [];

  clear() {
    this.frames.clear();
    this.rain6HrCache.clear();
    this.sortedHours.length = 0;
  }

  private computeRain6HrAt(hour: number) {
    const curr = this.frames.get(hour);
    if (!curr) return;
    const prev = this.frames.get(hour - 3) ?? null;
    this.rain6HrCache.set(hour, combinePrecip6Hr(prev ? prev.apcp : null, curr.apcp));
  }

  insertFrame(hour: number, decoded: DecodedWeatherFrame) {
    const existed = this.frames.has(hour);
    this.frames.set(hour, decoded);
    if (!existed) {
      let pos = this.sortedHours.length;
      while (pos > 0 && this.sortedHours[pos - 1]! > hour) pos--;
      this.sortedHours.splice(pos, 0, hour);
    }
    // O(1) incremental update: only `hour` and `hour + 3` depend on this frame
    this.computeRain6HrAt(hour);
    if (this.frames.has(hour + 3)) {
      this.computeRain6HrAt(hour + 3);
    }
  }
}
