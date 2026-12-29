<script lang="ts">
  import { onDestroy, onMount, untrack } from "svelte";
  import { AddressComplete, type ResolvedAddress } from "@cosmkiwi/anz-address-svelte";
  import {
    detectRegionForCoordinate,
    getRegionProfile,
    windFromUV,
    type CatchmentForecast,
    type CatchmentsPayload,
    type RegionSlug,
    type WeatherManifest,
  } from "@cosmkiwi/nz-weather";
  import type { SortingState } from "@tanstack/svelte-table";
  import type {
    CatchmentChartMetric,
    CatchmentFilterGroup,
    CatchmentTableGrouping,
  } from "./time/catchment-analytics.ts";
  import ForecastView from "./components/ForecastView.svelte";
  import SpellBar from "./components/SpellBar.svelte";
  import TimeJump from "./components/TimeJump.svelte";
  import { isTraceEnabled, traceLog } from "./debug/trace.ts";
  import { NZ_CATCHMENT_OUTLINES, NZ_CATCHMENT_OUTLINE_BY_ID } from "./map/catchments.ts";
  import {
    RAIN_BAND_PALETTE,
    type PlaceLabelMode,
    type RenderedStation,
  } from "./map/layers.ts";
  import {
    clampViewport,
    createDefaultViewport,
    effectiveWindStride,
    panViewport,
    zoomViewportAt,
    type MapProjection,
    type ViewportState,
  } from "./map/projection.ts";
  import { NZ_TASMAN_PLACES } from "./map/places.ts";
  import { renderSynopticCanvas } from "./map/renderer.ts";
  import {
    buildDailyForecastCards,
    pickWeatherIcon,
    type WeatherIconKind,
  } from "./time/forecast-cards.ts";
  import {
    getNowHourFloat,
    nzWallClockToUtcMs,
    utcMsToNzParts,
    type ForecastWindow,
  } from "./time/parse-forecast-time.ts";
  import {
    buildShareUrl,
    parseShareUrl,
    resolveSharedHourFloat,
    timezoneForPin,
  } from "./time/share-url.ts";
  import type { PointTimelineSample } from "./time/spells.ts";
  import type {
    IsolinePayload,
    PinSample,
    PlaceSamplesPayload,
    PressureCenter,
    RainBandPayload,
    WindBarbPayload,
    WorkerRequest,
    WorkerResponse,
    WorkerTelemetry,
  } from "./worker/protocol.ts";

  declare const __APP_VERSION__: string;
  const APP_VERSION = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "dev";

  let manifest = $state<WeatherManifest | null>(null);
  let spatialVersion = $state<string>("");
  let loadedHours = $state<number[]>([]);
  let errorMsg = $state<string | null>(null);

  let hourFloat = $state<number>(6);
  let playing = $state<boolean>(false);

  const initialMobile = typeof window !== "undefined" && window.innerWidth < 768;
  const LAYER_PREFS_KEY = "nz-weather:layers-v1";

  interface LayerPrefs {
    showRain?: boolean;
    showIsobars?: boolean;
    showWind?: boolean;
    showPlaces?: boolean;
    showCatchments?: "off" | "hydro" | "all";
    placeLabelMode?: PlaceLabelMode;
    pinPanelOpen?: boolean;
    showTelemetry?: boolean;
    windStride?: number;
    playbackSpeed?: 1 | 2 | 4;
    viewMode?: "forecast" | "map";
    region?: RegionSlug;
    pin?: { lon: number; lat: number; label: string };
    geoPrompted?: boolean;
  }

  function loadLayerPrefs(): LayerPrefs {
    try {
      const raw = typeof localStorage !== "undefined" ? localStorage.getItem(LAYER_PREFS_KEY) : null;
      return raw ? (JSON.parse(raw) as LayerPrefs) : {};
    } catch {
      return {};
    }
  }

  const DEFAULT_REGION_PINS: Record<RegionSlug, { lon: number; lat: number; label: string }> = {
    nz: { lon: 174.7762, lat: -41.2865, label: "Wellington" },
    "au-east": { lon: 151.2093, lat: -33.8688, label: "Sydney" },
    "au-west": { lon: 115.8605, lat: -31.9505, label: "Perth" },
    "sw-pacific": { lon: 178.4419, lat: -18.1416, label: "Suva" },
    oceania: { lon: 174.7762, lat: -41.2865, label: "Wellington" },
  };

  const REGION_LABELS: readonly { slug: RegionSlug; label: string }[] = [
    { slug: "oceania", label: "Oceania" },
    { slug: "au-west", label: "AU West" },
    { slug: "au-east", label: "AU East" },
    { slug: "nz", label: "NZ" },
    { slug: "sw-pacific", label: "Pacific" },
  ];

  const savedPrefs = loadLayerPrefs();
  const sharedParams =
    typeof window !== "undefined" ? parseShareUrl(window.location.search) : null;
  let pendingSharedEpochMs: number | null = sharedParams?.targetEpochMs ?? null;

  const initialRegion: RegionSlug =
    sharedParams?.region ??
    (savedPrefs.region === "nz" ||
    savedPrefs.region === "au-east" ||
    savedPrefs.region === "au-west" ||
    savedPrefs.region === "sw-pacific" ||
    savedPrefs.region === "oceania"
      ? savedPrefs.region
      : "oceania");

  let viewMode = $state<"forecast" | "map" | "catchments">(
    sharedParams?.viewMode ??
      (savedPrefs.viewMode === "forecast" || savedPrefs.viewMode === "map"
        ? savedPrefs.viewMode
        : initialMobile
          ? "forecast"
          : "map"),
  );
  let activeRegion = $state<RegionSlug>(initialRegion);
  let catchmentsData = $state<CatchmentsPayload | null>(null);
  let selectedCatchmentId = $state<string | null>(null);
  let highlightedCatchmentId = $state<string | null>(null);
  let catchmentGroupFilter = $state<CatchmentFilterGroup>("all");
  let catchmentGrouping = $state<CatchmentTableGrouping>("flat");
  let catchmentChartMetric = $state<CatchmentChartMetric>("rainMm");
  let catchmentSorting = $state<SortingState>([]);
  let catchmentSearchQuery = $state<string>("");
  let autoHealedCacheForRun = false;
  let locating = $state<boolean>(false);
  let locationError = $state<string | null>(null);
  let geoPrompted = $state<boolean>(savedPrefs.geoPrompted ?? false);
  let shareCopied = $state<boolean>(false);
  let shareCopiedTimer: ReturnType<typeof setTimeout> | null = null;

  let showRain = $state<boolean>(savedPrefs.showRain ?? true);
  let showIsobars = $state<boolean>(savedPrefs.showIsobars ?? true);
  let showWind = $state<boolean>(savedPrefs.showWind ?? true);
  let showPlaces = $state<boolean>(savedPrefs.showPlaces ?? true);
  let showCatchments = $state<"off" | "hydro" | "all">(
    savedPrefs.showCatchments === "hydro" || savedPrefs.showCatchments === "all"
      ? savedPrefs.showCatchments
      : "off",
  );
  const catchmentRain72hById = $derived.by(() => {
    if (!catchmentsData) return null;
    const m = new Map<string, number>();
    for (const c of catchmentsData.catchments) m.set(c.id, c.totalsMm.h72);
    return m;
  });
  const activeCatchmentForecast = $derived.by(() => {
    if (activeRegion !== "nz" || !highlightedCatchmentId || !catchmentsData) return null;
    return catchmentsData.catchments.find((c) => c.id === highlightedCatchmentId) ?? null;
  });

  function catchmentBarColor(mm: number): string {
    if (mm >= 15) return "#ef4444";
    if (mm >= 8) return "#f59e0b";
    if (mm >= 3) return "#38bdf8";
    if (mm >= 0.5) return "#818cf8";
    return "#334155";
  }

  let basinSparkDragging = false;

  function scrubBasinMiniChart(event: PointerEvent) {
    const hours = catchmentsData?.hours;
    if (!hours || hours.length === 0) return;
    const svg = event.currentTarget as SVGSVGElement;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const hFirst = hours[0] ?? minHour;
    const hLast = hours[hours.length - 1] ?? maxHour;
    const targetH = Math.max(minHour, Math.min(maxHour, hFirst + ratio * (hLast - hFirst)));
    if (playing) stopPlay();
    hourFloat = Math.round(targetH * 10) / 10;
  }

  function handleBasinMiniChartDown(event: PointerEvent) {
    event.stopPropagation();
    const svg = event.currentTarget as SVGSVGElement;
    svg.setPointerCapture(event.pointerId);
    basinSparkDragging = true;
    scrubBasinMiniChart(event);
  }

  function handleBasinMiniChartMove(event: PointerEvent) {
    if (!basinSparkDragging) return;
    event.stopPropagation();
    scrubBasinMiniChart(event);
  }

  function handleBasinMiniChartUp(event: PointerEvent) {
    if (!basinSparkDragging) return;
    basinSparkDragging = false;
    const svg = event.currentTarget as SVGSVGElement;
    if (svg.hasPointerCapture(event.pointerId)) {
      svg.releasePointerCapture(event.pointerId);
    }
  }

  const activeCatchmentLive = $derived.by(() => {
    const c = activeCatchmentForecast;
    const hours = catchmentsData?.hours;
    if (!c || !hours || hours.length === 0) return null;

    // Find nearest / bracketing 3-hour step for current scrubbed hourFloat
    let idx = 0;
    for (let i = 0; i < hours.length; i++) {
      if (hours[i]! <= hourFloat) idx = i;
      else break;
    }
    const nextIdx = Math.min(hours.length - 1, idx + 1);
    const h0 = hours[idx]!;
    const h1 = hours[nextIdx]!;
    const frac = h1 > h0 ? Math.max(0, Math.min(1, (hourFloat - h0) / (h1 - h0))) : 0;

    const p0 = c.precipMm[idx] ?? 0;
    const p1 = c.precipMm[nextIdx] ?? p0;
    const rain3h = p0 + (p1 - p0) * frac;

    const t0 = c.tmp2mC[idx];
    const t1 = c.tmp2mC[nextIdx];
    const tempC =
      typeof t0 === "number" && typeof t1 === "number"
        ? t0 + (t1 - t0) * frac
        : typeof t0 === "number"
          ? t0
          : null;

    // Rolling next-24h and next-72h totals from current scrubbed hour
    let next24Mm = 0;
    let next72Mm = 0;
    for (let i = 0; i < hours.length; i++) {
      const h = hours[i]!;
      if (h > hourFloat && h <= hourFloat + 24) next24Mm += c.precipMm[i] ?? 0;
      if (h > hourFloat && h <= hourFloat + 72) next72Mm += c.precipMm[i] ?? 0;
    }
    // Instantaneous rainwater input rate over the basin (m³/s equivalent of 3h rain: mm * km² * 1000 / 10800s)
    const rainInputM3s = (rain3h * c.areaKm2 * 1000) / 10_800;
    const vol72Mm3 = next72Mm * c.areaKm2 * 0.001;

    return { rain3h, tempC, next24Mm, next72Mm, rainInputM3s, vol72Mm3 };
  });
  let placeLabelMode = $state<PlaceLabelMode>(
    savedPrefs.placeLabelMode === "compact" ||
      savedPrefs.placeLabelMode === "codes" ||
      savedPrefs.placeLabelMode === "names"
      ? savedPrefs.placeLabelMode
      : "codes",
  );
  let windStride = $state<number>(
    typeof savedPrefs.windStride === "number" && savedPrefs.windStride >= 3 && savedPrefs.windStride <= 8
      ? savedPrefs.windStride
      : initialMobile
        ? 7
        : 5,
  );
  let showTelemetry = $state<boolean>(savedPrefs.showTelemetry ?? false);
  let playbackSpeed = $state<1 | 2 | 4>(
    savedPrefs.playbackSpeed === 2 || savedPrefs.playbackSpeed === 4 ? savedPrefs.playbackSpeed : 1,
  );
  let pinPanelOpen = $state<boolean>(
    typeof savedPrefs.pinPanelOpen === "boolean" ? savedPrefs.pinPanelOpen : !initialMobile,
  );
  let layersOpen = $state<boolean>(false);
  let aboutOpen = $state<boolean>(false);
  let timeJumpOpen = $state<boolean>(false);

  const savedPin =
    savedPrefs.pin &&
    typeof savedPrefs.pin.lon === "number" &&
    typeof savedPrefs.pin.lat === "number" &&
    typeof savedPrefs.pin.label === "string"
      ? savedPrefs.pin
      : null;
  let pin = $state<{ lon: number; lat: number; label: string } | null>(
    sharedParams?.pin ?? savedPin ?? DEFAULT_REGION_PINS[initialRegion],
  );
  let pinSample = $state<PinSample | null>(null);
  let timelineSamples = $state<readonly PointTimelineSample[]>([]);

  let isolines = $state<IsolinePayload | null>(null);
  let rainBands = $state<RainBandPayload | null>(null);
  let windBarbs = $state<WindBarbPayload | null>(null);
  let centers = $state<readonly PressureCenter[]>([]);
  let placeSamples = $state<PlaceSamplesPayload | null>(null);
  let telemetry = $state<WorkerTelemetry | null>(null);
  let drawMs = $state<number>(0);

  let canvasEl: HTMLCanvasElement | undefined = $state();
  let scrubberEl: HTMLInputElement | undefined = $state();
  let lastProjection: MapProjection | null = null;
  let renderedStations: RenderedStation[] = [];
  let hoveredStation = $state<RenderedStation | null>(null);
  let lockedStation = $state<RenderedStation | null>(null);
  let activeStation = $derived(lockedStation ?? hoveredStation);
  let viewport = $state<ViewportState | null>(null);
  let isPanning = $state<boolean>(false);

  let zoomLevel = $derived(viewport?.zoom ?? 1);
  let adaptiveWindStride = $derived(effectiveWindStride(windStride, zoomLevel));

  // Pointer/touch gesture tracking (pan + two-finger pinch zoom)
  const activePointers = new Map<number, { x: number; y: number }>();
  let dragPointerId: number | null = null;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragMoved = false;
  let pinchStartDist = 0;
  let pinchStartZoom = 1;
  let lastPinchMidX = 0;
  let lastPinchMidY = 0;

  let worker: Worker | null = null;
  let activeSessionId = 0;
  let activeStreamController: AbortController | null = null;
  let nextReqId = 1;
  let inFlightCompute: { readonly sessionId: number; readonly requestId: number } | null = null;
  let pendingCompute = false;
  let rafId = 0;
  let lastPlayTs = 0;
  let lastTelemetryUpdateTs = 0;
  let pausedByVisibility = false;
  const MANIFEST_REFRESH_MS = 15 * 60 * 1000;

  function beginSession(reason: string): { sessionId: number; signal: AbortSignal } {
    const abortedPrev = activeStreamController !== null;
    if (activeStreamController) {
      activeStreamController.abort();
    }
    activeSessionId += 1;
    activeStreamController = new AbortController();
    inFlightCompute = null;
    pendingCompute = false;
    if (isTraceEnabled()) {
      traceLog("main", activeSessionId, "session.begin", { reason, abortedPrev });
    }
    return { sessionId: activeSessionId, signal: activeStreamController.signal };
  }

  // Start scrubber/playback at f003 (first frame with GFS accumulated precip) when available,
  // keeping f000 loaded for analysis/API without flashing a rain-free first frame.
  let minHour = $derived.by(() => {
    if (!loadedHours.length) return 3;
    const firstWithRain = loadedHours.find((h) => h >= 3);
    return firstWithRain ?? loadedHours[0]!;
  });
  let maxHour = $derived(loadedHours.length ? loadedHours[loadedHours.length - 1]! : 24);
  let totalExpectedFrames = $derived(manifest?.frames.length ?? 0);
  let totalMaxHour = $derived(
    manifest && manifest.frames.length > 0
      ? manifest.frames[manifest.frames.length - 1]!.hour
      : maxHour,
  );
  let forecastWindow = $derived.by((): ForecastWindow | null => {
    if (!manifest) return null;
    return {
      issuedAtMs: Date.parse(manifest.issuedAt),
      minHour,
      maxHour,
      totalMaxHour,
    };
  });
  let isStreaming = $derived(
    totalExpectedFrames > 0 && loadedHours.length < totalExpectedFrames,
  );

  interface ScrubberTick {
    readonly hour: number;
    readonly pct: number;
    readonly label: string;
    readonly kind: "midnight" | "noon" | "now";
  }

  let scrubberTicks = $derived.by((): ScrubberTick[] => {
    if (!manifest || maxHour <= minHour) return [];
    const issuedMs = Date.parse(manifest.issuedAt);
    const span = maxHour - minHour;
    const startMs = issuedMs + minHour * 3600_000;
    const endMs = issuedMs + maxHour * 3600_000;

    const ticks: ScrubberTick[] = [];
    const startNz = utcMsToNzParts(startMs);
    const dayFmt = new Intl.DateTimeFormat("en-NZ", {
      timeZone: "Pacific/Auckland",
      weekday: "short",
      day: "numeric",
    });

    // Walk NZ calendar days across the loaded window
    for (let d = 0; d <= 12; d++) {
      const dt = new Date(Date.UTC(startNz.year, startNz.month - 1, startNz.day + d));
      const y = dt.getUTCFullYear();
      const mo = dt.getUTCMonth() + 1;
      const day = dt.getUTCDate();

      const midnightMs = nzWallClockToUtcMs(y, mo, day, 0, 0);
      if (midnightMs >= startMs && midnightMs <= endMs) {
        const h = Math.round(((midnightMs - issuedMs) / 3600_000) * 10) / 10;
        ticks.push({
          hour: h,
          pct: ((h - minHour) / span) * 100,
          label: dayFmt.format(new Date(midnightMs)),
          kind: "midnight",
        });
      }

      const noonMs = nzWallClockToUtcMs(y, mo, day, 12, 0);
      if (noonMs >= startMs && noonMs <= endMs) {
        const h = Math.round(((noonMs - issuedMs) / 3600_000) * 10) / 10;
        ticks.push({
          hour: h,
          pct: ((h - minHour) / span) * 100,
          label: `${dayFmt.format(new Date(noonMs))} Noon`,
          kind: "noon",
        });
      }
    }

    if (forecastWindow) {
      const nowH = getNowHourFloat(forecastWindow);
      if (nowH > minHour && nowH < maxHour) {
        ticks.push({
          hour: nowH,
          pct: ((nowH - minHour) / span) * 100,
          label: "Now",
          kind: "now",
        });
      }
    }

    return ticks;
  });

  let snappedTick = $state<ScrubberTick | null>(null);

  function handleScrubberInput(event: Event) {
    const raw = Number((event.currentTarget as HTMLInputElement).value);
    if (playing) stopPlay();

    // Always track raw pointer position continuously with zero drag resistance;
    // magnetic snapping only engages when the user releases near a tick.
    hourFloat = raw;

    const snapRadius = Math.max(0.4, (maxHour - minHour) * 0.007);
    let best: ScrubberTick | null = null;
    let bestDist = snapRadius;
    for (const t of scrubberTicks) {
      const dist = Math.abs(raw - t.hour);
      if (dist <= bestDist) {
        bestDist = dist;
        best = t;
      }
    }
    snappedTick = best;
  }

  function handleScrubberRelease() {
    if (snappedTick) {
      hourFloat = snappedTick.hour;
    }
    snappedTick = null;
  }

  let isStale = $derived.by(() => {
    if (!manifest) return false;
    return Date.now() > Date.parse(manifest.expiresAt);
  });

  let modelResLabel = $derived(
    `${(manifest?.source.resolutionDeg ?? 0.25).toFixed(2)}°`,
  );

  const userTimeZone =
    typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "Pacific/Auckland";

  let validTimeLabel = $derived.by(() => {
    if (!manifest) return "—";
    const validMs = Date.parse(manifest.issuedAt) + hourFloat * 3600 * 1000;
    const dt = new Date(validMs);
    const pinTz = timezoneForPin(pin, activeRegion);
    const dayStr = new Intl.DateTimeFormat("en-NZ", {
      timeZone: pinTz,
      weekday: "short",
      day: "numeric",
      month: "short",
    }).format(dt);
    const timeStr = new Intl.DateTimeFormat("en-NZ", {
      timeZone: pinTz,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZoneName: "short",
    }).format(dt);
    const userTimeStr = new Intl.DateTimeFormat("en-NZ", {
      timeZone: userTimeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZoneName: "short",
    }).format(dt);
    return userTimeStr !== timeStr
      ? `${dayStr} · ${timeStr} (${userTimeStr})`
      : `${dayStr} · ${timeStr}`;
  });

  let pinWind = $derived.by(() => {
    if (!pinSample || !Number.isFinite(pinSample.u10Ms) || !Number.isFinite(pinSample.v10Ms)) {
      return null;
    }
    return windFromUV(pinSample.u10Ms, pinSample.v10Ms);
  });

  let pinWeatherIcon = $derived.by((): WeatherIconKind => {
    if (!pinSample || !manifest) return "sun";
    const validMs = Date.parse(manifest.issuedAt) + hourFloat * 3600 * 1000;
    const localHour = Number(
      new Intl.DateTimeFormat("en-NZ", {
        timeZone: "Pacific/Auckland",
        hour: "2-digit",
        hour12: false,
      }).format(new Date(validMs)),
    );
    const isNight = localHour < 6 || localHour >= 20;
    const rain6 = Number.isFinite(pinSample.rain6HrMm) ? pinSample.rain6HrMm : 0;
    const cloud = Number.isFinite(pinSample.tcdcPct) ? pinSample.tcdcPct : null;
    return pickWeatherIcon(rain6, cloud, isNight);
  });

  let pinDailyCards = $derived.by(() => {
    if (!manifest || timelineSamples.length < 2) return [];
    return buildDailyForecastCards(
      timelineSamples,
      Date.parse(manifest.issuedAt),
      activeRegion,
    );
  });

  let pinActiveCard = $derived.by(() => {
    if (!manifest || pinDailyCards.length === 0) return null;
    const validMs = Date.parse(manifest.issuedAt) + hourFloat * 3600 * 1000;
    const p = utcMsToNzParts(validMs);
    const key = `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
    return pinDailyCards.find((c) => c.dateKey === key) ?? pinDailyCards[0] ?? null;
  });

  let pinLiveSummary = $derived.by((): string | null => {
    if (!pinSample) return null;
    const rain = Number.isFinite(pinSample.rain6HrMm) ? pinSample.rain6HrMm : 0;
    const cloud = Number.isFinite(pinSample.tcdcPct) ? pinSample.tcdcPct : null;
    const windKmh = pinWind ? Math.round(pinWind.speedKnots * 1.852) : 0;

    let sky: string;
    if (rain >= 15) sky = "Heavy rain";
    else if (rain >= 5) sky = "Steady rain";
    else if (rain >= 1) sky = "Light rain";
    else if (rain >= 0.3) sky = "Passing showers";
    else if (cloud !== null) {
      if (cloud >= 80) sky = "Overcast, dry";
      else if (cloud >= 55) sky = "Mostly cloudy, dry";
      else if (cloud >= 25) sky = "Partly cloudy, dry";
      else sky = "Mostly clear";
    } else {
      sky = "Dry";
    }

    let windDesc: string;
    if (windKmh >= 60) windDesc = "gale winds";
    else if (windKmh >= 40) windDesc = "strong winds";
    else if (windKmh >= 22) windDesc = "breezy";
    else if (windKmh >= 10) windDesc = "light winds";
    else windDesc = "calm";

    return `${sky}, ${windDesc}`;
  });

  function compassDir(deg: number): string {
    const dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
    return dirs[Math.round(deg / 22.5) % 16]!;
  }

  function requestTimelineSample(sessionId = activeSessionId) {
    if (!worker || !manifest || !pin || loadedHours.length < 2 || sessionId !== activeSessionId) {
      return;
    }
    worker.postMessage({
      type: "sampleTimeline",
      sessionId,
      pin: { lon: pin.lon, lat: pin.lat },
    } satisfies WorkerRequest);
  }

  function requestCompute() {
    if (!worker || !manifest || loadedHours.length === 0 || activeSessionId === 0) return;
    if (inFlightCompute !== null) {
      pendingCompute = true;
      if (isTraceEnabled()) {
        traceLog("main", activeSessionId, "worker.busy.coalesced", {
          inFlightReqId: inFlightCompute.requestId,
        });
      }
      return;
    }
    const requestId = nextReqId++;
    const sessionId = activeSessionId;
    inFlightCompute = { sessionId, requestId };
    pendingCompute = false;
    const req: WorkerRequest = {
      type: "compute",
      sessionId,
      requestId,
      hourFloat,
      showIsobars,
      showRain,
      showWind,
      showPlaces,
      windStride: adaptiveWindStride,
      pin: pin ? { lon: pin.lon, lat: pin.lat } : null,
    };
    worker.postMessage(req);
  }

  function ensureViewport(): ViewportState | null {
    if (!canvasEl || !manifest) return null;
    const rect = canvasEl.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    if (!viewport) {
      viewport = createDefaultViewport(manifest.grid, w, h);
    } else if (viewport.widthPx !== w || viewport.heightPx !== h) {
      viewport = clampViewport(manifest.grid, { ...viewport, widthPx: w, heightPx: h });
    }
    return viewport;
  }

  function redrawCanvas() {
    if (!canvasEl || !manifest) return;
    const vp = ensureViewport();
    const validEpochSec = Math.round(Date.parse(manifest.issuedAt) / 1000 + hourFloat * 3600);
    const res = renderSynopticCanvas(canvasEl, {
      grid: manifest.grid,
      viewport: vp,
      isolines,
      rainBands,
      windBarbs,
      centers,
      showPlaces,
      placeSamples,
      placeLabelMode,
      validEpochSec,
      hoveredPlaceIdx: activeStation?.placeIdx ?? null,
      pinBadge: pinSample
        ? {
            tmp2mC: pinSample.tmp2mC,
            rain6HrMm: pinSample.rain6HrMm,
            tcdcPct: pinSample.tcdcPct,
            u10Ms: pinSample.u10Ms,
            v10Ms: pinSample.v10Ms,
            validEpochSec,
          }
        : null,
      pin,
      highlightedCatchment:
        activeRegion === "nz" && highlightedCatchmentId
          ? (NZ_CATCHMENT_OUTLINE_BY_ID.get(highlightedCatchmentId) ?? null)
          : null,
      showCatchmentsMode: activeRegion === "nz" ? showCatchments : "off",
      catchmentRain72hById,
    });
    drawMs = res.drawMs;
    lastProjection = res.projection;
    renderedStations = res.stations;
    if (lockedStation) {
      const updated = renderedStations.find((s) => s.placeIdx === lockedStation!.placeIdx) ?? null;
      lockedStation = updated;
    }
    if (hoveredStation) {
      const updated = renderedStations.find((s) => s.placeIdx === hoveredStation!.placeIdx) ?? null;
      hoveredStation = updated;
    }
  }

  function findStationAt(px: number, py: number, maxRadius: number): RenderedStation | null {
    let best: RenderedStation | null = null;
    let bestD = maxRadius;
    for (const st of renderedStations) {
      const d = Math.hypot(px - st.x, py - st.y);
      if (d <= Math.max(st.r, bestD)) {
        if (!best || d < bestD) {
          best = st;
          bestD = d;
        }
      }
    }
    return best;
  }

  function pinStation(st: RenderedStation) {
    const p = NZ_TASMAN_PLACES[st.placeIdx];
    if (!p) return;
    highlightedCatchmentId =
      activeRegion === "nz" && showCatchments !== "off"
        ? (findCatchmentAtLonLat(p.lon, p.lat)?.id ?? null)
        : null;
    pin = { lon: p.lon, lat: p.lat, label: p.name };
    lockedStation = null;
    hoveredStation = null;
    requestCompute();
    requestTimelineSample();
  }

  function unpinLocation() {
    highlightedCatchmentId = null;
    pin = null;
    pinSample = null;
    timelineSamples = [];
    requestCompute();
    redrawCanvas();
  }

  async function copyShareLink(targetHourOverride?: number, viewOverride?: "forecast" | "map") {
    const targetPin = pin ?? DEFAULT_REGION_PINS[activeRegion];
    const targetView = viewOverride ?? (viewMode === "catchments" ? "map" : viewMode);
    const h = targetHourOverride ?? hourFloat;
    const validEpochMs = manifest ? Date.parse(manifest.issuedAt) + h * 3600 * 1000 : null;
    const shareUrl = buildShareUrl({
      baseUrl: `${window.location.origin}${window.location.pathname}`,
      pin: targetPin,
      viewMode: targetView,
      activeRegion,
      validEpochMs,
    });
    try {
      await navigator.clipboard.writeText(shareUrl);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = shareUrl;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    shareCopied = true;
    if (shareCopiedTimer) clearTimeout(shareCopiedTimer);
    shareCopiedTimer = setTimeout(() => {
      shareCopied = false;
    }, 1500);
  }

  function stationWeatherIcon(st: RenderedStation): WeatherIconKind {
    const p = NZ_TASMAN_PLACES[st.placeIdx];
    let isNight = false;
    if (manifest && p) {
      const validEpochSec = Date.parse(manifest.issuedAt) / 1000 + hourFloat * 3600;
      const solarHr = (((validEpochSec / 3600 + p.lon / 15) % 24) + 24) % 24;
      isNight = solarHr < 6 || solarHr >= 20;
    }
    return pickWeatherIcon(
      Number.isFinite(st.rain6HrMm) ? st.rain6HrMm : 0,
      Number.isFinite(st.tcdcPct) ? st.tcdcPct : null,
      isNight,
    );
  }

  const CATCHMENTS_SMALLEST_FIRST = [...NZ_CATCHMENT_OUTLINES].sort(
    (a, b) => a.areaKm2 - b.areaKm2,
  );

  function pointInFlatRing(lon: number, lat: number, ring: readonly number[]): boolean {
    let inside = false;
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const xi = ring[i]!;
      const yi = ring[i + 1]!;
      const xj = ring[j]!;
      const yj = ring[j + 1]!;
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  function findCatchmentAtLonLat(lon: number, lat: number) {
    for (const c of CATCHMENTS_SMALLEST_FIRST) {
      if (showCatchments === "hydro" && c.group !== "hydro") continue;
      const [minLon, minLat, maxLon, maxLat] = c.bbox;
      if (lon < minLon || lon > maxLon || lat < minLat || lat > maxLat) continue;
      for (const ring of c.rings) {
        if (pointInFlatRing(lon, lat, ring)) return c;
      }
    }
    return null;
  }

  function pinAtCanvasPoint(px: number, py: number) {
    if (!lastProjection) return;
    const [lon, lat] = lastProjection.unproject(px, py);
    if (
      lon < lastProjection.lonMin ||
      lon > lastProjection.lonMax ||
      lat < lastProjection.latMin ||
      lat > lastProjection.latMax
    ) {
      return;
    }
    const hitCatchment =
      activeRegion === "nz" && showCatchments !== "off" ? findCatchmentAtLonLat(lon, lat) : null;
    highlightedCatchmentId = hitCatchment?.id ?? null;
    if (hitCatchment) selectedCatchmentId = hitCatchment.id;
    const displayLon = lon > 180 ? `${(360 - lon).toFixed(2)}°W` : `${lon.toFixed(2)}°E`;
    pin = { lon, lat, label: `${Math.abs(lat).toFixed(2)}°S, ${displayLon}` };
    requestCompute();
    requestTimelineSample();
    redrawCanvas();
  }

  function handlePointerDown(event: PointerEvent) {
    if (!canvasEl || !manifest) return;
    if (event.button !== 0 && event.pointerType === "mouse") return;
    canvasEl.setPointerCapture(event.pointerId);
    const rect = canvasEl.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    activePointers.set(event.pointerId, { x, y });

    if (activePointers.size === 1) {
      dragPointerId = event.pointerId;
      dragStartX = x;
      dragStartY = y;
      dragMoved = false;
    } else if (activePointers.size === 2) {
      // Transition to two-finger pinch zoom
      dragPointerId = null;
      dragMoved = true;
      const pts = [...activePointers.values()];
      pinchStartDist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
      pinchStartZoom = ensureViewport()?.zoom ?? 1;
      lastPinchMidX = (pts[0]!.x + pts[1]!.x) * 0.5;
      lastPinchMidY = (pts[0]!.y + pts[1]!.y) * 0.5;
    }
  }

  function handlePointerMove(event: PointerEvent) {
    if (!canvasEl || !manifest) return;
    const rect = canvasEl.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    // Desktop hover hit-test over station dots when not dragging/panning
    if (!activePointers.has(event.pointerId)) {
      if (event.pointerType === "mouse" && showPlaces && !lockedStation && renderedStations.length > 0) {
        const hit = findStationAt(x, y, 14);
        if ((hit?.placeIdx ?? null) !== (hoveredStation?.placeIdx ?? null)) {
          hoveredStation = hit;
          redrawCanvas();
        }
      }
      return;
    }

    const prev = activePointers.get(event.pointerId)!;
    activePointers.set(event.pointerId, { x, y });

    if (activePointers.size === 2) {
      const vp = ensureViewport();
      if (!vp || pinchStartDist < 1) return;
      lockedStation = null;
      hoveredStation = null;
      const pts = [...activePointers.values()];
      const dist = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
      const midX = (pts[0]!.x + pts[1]!.x) * 0.5;
      const midY = (pts[0]!.y + pts[1]!.y) * 0.5;
      const nextZoom = pinchStartZoom * (dist / pinchStartDist);
      let nextVp = panViewport(manifest.grid, vp, midX - lastPinchMidX, midY - lastPinchMidY);
      nextVp = zoomViewportAt(manifest.grid, nextVp, midX, midY, nextZoom);
      viewport = nextVp;
      lastPinchMidX = midX;
      lastPinchMidY = midY;
      redrawCanvas();
      return;
    }

    if (event.pointerId === dragPointerId) {
      const totalDist = Math.hypot(x - dragStartX, y - dragStartY);
      if (totalDist > 5) {
        dragMoved = true;
        isPanning = true;
        lockedStation = null;
        hoveredStation = null;
      }
      if (dragMoved) {
        const vp = ensureViewport();
        if (vp && vp.zoom > 1) {
          viewport = panViewport(manifest.grid, vp, x - prev.x, y - prev.y);
          redrawCanvas();
        }
      }
    }
  }

  function handlePointerLeave() {
    if (hoveredStation) {
      hoveredStation = null;
      redrawCanvas();
    }
  }

  function handlePointerUp(event: PointerEvent) {
    if (!canvasEl) return;
    if (canvasEl.hasPointerCapture(event.pointerId)) {
      canvasEl.releasePointerCapture(event.pointerId);
    }
    const wasSingleTap =
      event.pointerId === dragPointerId && !dragMoved && activePointers.size === 1;
    const pt = activePointers.get(event.pointerId);
    activePointers.delete(event.pointerId);

    if (activePointers.size === 0) {
      dragPointerId = null;
      isPanning = false;
      if (wasSingleTap && pt) {
        const hitRadius = event.pointerType === "touch" ? 20 : 14;
        const stationHit = showPlaces ? findStationAt(pt.x, pt.y, hitRadius) : null;
        if (stationHit) {
          pinStation(stationHit);
        } else {
          pinAtCanvasPoint(pt.x, pt.y);
        }
      }
    } else if (activePointers.size === 1) {
      // One finger lifted from pinch -> cleanly resume single-pointer tracking without pinning
      const [remainingId, remainingPt] = [...activePointers.entries()][0]!;
      dragPointerId = remainingId;
      dragStartX = remainingPt.x;
      dragStartY = remainingPt.y;
      dragMoved = true;
    }
  }

  function handleWheel(event: WheelEvent) {
    if (!canvasEl || !manifest) return;
    event.preventDefault();
    lockedStation = null;
    hoveredStation = null;
    const vp = ensureViewport();
    if (!vp) return;
    const rect = canvasEl.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    const factor = Math.exp(-event.deltaY * 0.0018);
    viewport = zoomViewportAt(manifest.grid, vp, px, py, vp.zoom * factor);
    redrawCanvas();
  }

  function handleDblClick(event: MouseEvent) {
    if (!canvasEl || !manifest) return;
    const vp = ensureViewport();
    if (!vp) return;
    const rect = canvasEl.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    const targetZoom = vp.zoom >= 7.5 ? 1 : Math.min(8, vp.zoom * 1.6);
    viewport = zoomViewportAt(manifest.grid, vp, px, py, targetZoom);
    redrawCanvas();
  }

  function zoomByStep(factor: number) {
    if (!canvasEl || !manifest) return;
    const vp = ensureViewport();
    if (!vp) return;
    viewport = zoomViewportAt(manifest.grid, vp, vp.widthPx * 0.5, vp.heightPx * 0.5, vp.zoom * factor);
    redrawCanvas();
  }

  function resetZoom() {
    if (!canvasEl || !manifest) return;
    const rect = canvasEl.getBoundingClientRect();
    viewport = createDefaultViewport(
      manifest.grid,
      Math.max(1, Math.floor(rect.width)),
      Math.max(1, Math.floor(rect.height)),
    );
    redrawCanvas();
  }

  const dataBase =
    (import.meta.env.VITE_DATA_BASE_URL as string | undefined)?.replace(/\/+$/, "") || "./data";

  async function fetchRegionManifest(
    regionSlug: RegionSlug,
    signal?: AbortSignal,
  ): Promise<WeatherManifest> {
    const t0 = performance.now();
    let res = await fetch(`${dataBase}/${regionSlug}/manifest.json`, {
      cache: "no-cache",
      signal,
    });
    if (!res.ok && regionSlug === "nz") {
      res = await fetch(`${dataBase}/manifest.json`, { cache: "no-cache", signal });
    }
    if (!res.ok) {
      throw new Error(
        `Could not load ${regionSlug.toUpperCase()} forecast manifest (HTTP ${res.status}).`,
      );
    }
    const parsed = (await res.json()) as WeatherManifest;
    if (isTraceEnabled()) {
      traceLog("main", activeSessionId, "manifest.fetch", {
        region: regionSlug,
        status: res.status,
        runId: parsed.runId,
        frames: parsed.frames.length,
        ms: Math.round(performance.now() - t0),
      });
    }
    return parsed;
  }

  function frameUrlForRegion(regionSlug: RegionSlug, relPath: string): string {
    return regionSlug === "nz" ? `${dataBase}/${relPath}` : `${dataBase}/${regionSlug}/${relPath}`;
  }

  /**
   * Self-healing Service Worker frame cache eviction: removes cached `.bin` entries
   * for the affected region from `nz-weather-frames-*` so a Retry or decode error
   * fetches clean payloads from the network.
   */
  async function evictRegionFrameCache(regionSlug: RegionSlug): Promise<number> {
    if (typeof caches === "undefined") return 0;
    let deleted = 0;
    try {
      const names = await caches.keys();
      const frameCaches = names.filter((n) => n.startsWith("nz-weather-frames-"));
      const otherRegions = ["au-east", "au-west", "sw-pacific", "oceania"];
      for (const name of frameCaches) {
        const cache = await caches.open(name);
        const reqs = await cache.keys();
        for (const req of reqs) {
          const p = new URL(req.url).pathname;
          const matchesRegion =
            regionSlug === "nz"
              ? p.includes("/data/nz/") || !otherRegions.some((r) => p.includes(`/data/${r}/`))
              : p.includes(`/data/${regionSlug}/`);
          if (matchesRegion) {
            if (await cache.delete(req)) deleted += 1;
          }
        }
      }
    } catch {
      // CacheStorage unavailable (e.g. private browsing restrictions)
    }
    return deleted;
  }

  async function fetchNzCatchments(
    m: WeatherManifest,
    signal?: AbortSignal,
  ): Promise<void> {
    if (activeRegion !== "nz") return;
    const candidates = [
      ...(m.catchmentsUrl ? [`${dataBase}/${m.catchmentsUrl}`, `${dataBase}/nz/${m.catchmentsUrl}`] : []),
      `${dataBase}/nz/catchments.json`,
      `${dataBase}/catchments.json`,
    ];
    for (const url of candidates) {
      try {
        const res = await fetch(url, { cache: "no-cache", signal });
        if (res.ok) {
          const parsed = (await res.json()) as CatchmentsPayload;
          if (parsed && parsed.schemaVersion === 1 && Array.isArray(parsed.catchments)) {
            catchmentsData = parsed;
            return;
          }
        }
      } catch {
        if (signal?.aborted) return;
      }
    }
  }

  function handleViewCatchmentOnMap(c: CatchmentForecast, targetHour?: number) {
    highlightedCatchmentId = c.id;
    pin = { lon: c.centroid[1], lat: c.centroid[0], label: c.name };
    viewMode = "map";
    if (playing) stopPlay();
    const jumpHour = targetHour ?? c.peak3hHour;
    if (jumpHour >= minHour && jumpHour <= maxHour) {
      hourFloat = jumpHour;
    }
    requestCompute();
    requestTimelineSample();

    // Auto-zoom & center cleanly on the basin once the map canvas mounts
    const outline = NZ_CATCHMENT_OUTLINE_BY_ID.get(c.id);
    requestAnimationFrame(() => {
      if (!canvasEl || !manifest) return;
      const rect = canvasEl.getBoundingClientRect();
      const w = Math.max(1, Math.floor(rect.width));
      const h = Math.max(1, Math.floor(rect.height));
      let targetZoom = 4.0;
      let centerLon = c.centroid[1];
      let centerLat = c.centroid[0];
      if (outline) {
        const [minLon, minLat, maxLon, maxLat] = outline.bbox;
        centerLon = (minLon + maxLon) * 0.5;
        centerLat = (minLat + maxLat) * 0.5;
        const g = manifest.grid;
        const gridLonSpan = (g.width - 1) * g.dx;
        const gridLatSpan = (g.height - 1) * g.dy;
        const spanLon = Math.max(0.25, maxLon - minLon);
        const spanLat = Math.max(0.25, maxLat - minLat);
        // Frame basin to ~32% of viewport width/height, clamped cleanly to [2.2x, 5.2x]
        const fitZoom = Math.min((gridLonSpan / spanLon) * 0.32, (gridLatSpan / spanLat) * 0.32);
        targetZoom = Math.max(2.2, Math.min(5.2, fitZoom));
      }
      viewport = clampViewport(manifest.grid, {
        centerLon,
        centerLat,
        zoom: targetZoom,
        widthPx: w,
        heightPx: h,
      });
      redrawCanvas();
    });
  }

  async function switchRegion(nextRegion: RegionSlug, keepCurrentPin = false) {
    if (playing) stopPlay();
    const prevRegion = activeRegion;
    const { sessionId, signal } = beginSession(`region.switch:${prevRegion}->${nextRegion}`);
    activeRegion = nextRegion;
    if (nextRegion !== "nz") {
      if (viewMode === "catchments") viewMode = "map";
      highlightedCatchmentId = null;
    }
    errorMsg = null;
    if (!keepCurrentPin) {
      if (pin) {
        const nextProfile = getRegionProfile(nextRegion);
        if (nextProfile) {
          const g = nextProfile.grid;
          const wLon = pin.lon < 0 ? pin.lon + 360 : pin.lon;
          const lonMax = g.lonMin + (g.width - 1) * g.dx;
          const latMax = g.latMin + (g.height - 1) * g.dy;
          const inBounds =
            wLon >= g.lonMin && wLon <= lonMax && pin.lat >= g.latMin && pin.lat <= latMax;
          if (!inBounds) {
            pin = DEFAULT_REGION_PINS[nextRegion];
          }
        }
      } else if (viewMode === "forecast") {
        pin = DEFAULT_REGION_PINS[nextRegion];
      }
    }
    viewport = null;
    loadedHours = [];
    timelineSamples = [];
    pinSample = null;
    isolines = null;
    rainBands = null;
    windBarbs = null;
    centers = [];
    placeSamples = null;
    renderedStations = [];
    hoveredStation = null;
    lockedStation = null;
    try {
      const m = await fetchRegionManifest(nextRegion, signal);
      if (signal.aborted || sessionId !== activeSessionId) return;
      manifest = m;
      if (m.frames.length > 0) {
        const lastH = m.frames[m.frames.length - 1]!.hour;
        hourFloat = getNowHourFloat({
          issuedAtMs: Date.parse(m.issuedAt),
          minHour: Math.max(3, m.frames[0]!.hour),
          maxHour: lastH,
          totalMaxHour: lastH,
        });
      }
      worker?.postMessage({
        type: "init",
        sessionId,
        manifest: m,
        trace: isTraceEnabled(),
      } satisfies WorkerRequest);
      if (nextRegion === "nz") {
        void fetchNzCatchments(m, signal);
      }
      redrawCanvas();
    } catch (err) {
      if (signal.aborted || sessionId !== activeSessionId) return;
      errorMsg = err instanceof Error ? err.message : String(err);
    }
  }

  function handleAddressSelect(addr: ResolvedAddress) {
    if (typeof addr.lat !== "number" || typeof addr.lon !== "number") return;
    locationError = null;
    highlightedCatchmentId =
      activeRegion === "nz" && showCatchments !== "off"
        ? (findCatchmentAtLonLat(addr.lon, addr.lat)?.id ?? null)
        : null;
    pin = {
      lon: addr.lon,
      lat: addr.lat,
      label: addr.fullAddress.split(",")[0] ?? addr.fullAddress,
    };
    const detected = detectRegionForCoordinate(addr.lon, addr.lat);
    if (detected && detected.slug !== activeRegion) {
      void switchRegion(detected.slug, true);
      return;
    }
    requestCompute();
    requestTimelineSample();
  }

  function handleMyLocation(silent = false) {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      if (!silent) locationError = "Geolocation is not supported in this browser.";
      return;
    }
    geoPrompted = true;
    locating = true;
    if (!silent) locationError = null;
    if (isTraceEnabled()) {
      traceLog("main", activeSessionId, "geo.start", { silent });
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        void (async () => {
          try {
            const { latitude: lat, longitude: lon } = pos.coords;
            const detected = detectRegionForCoordinate(lon, lat);
            const triggeredSwitch = Boolean(detected && detected.slug !== activeRegion);
            if (isTraceEnabled()) {
              traceLog("main", activeSessionId, "geo.resolved", {
                detectedRegion: detected?.slug ?? null,
                activeRegion,
                triggeredSwitch,
              });
            }
            if (!detected) {
              if (!silent) {
                locationError = `Location (${lat.toFixed(2)}, ${lon.toFixed(2)}) is outside Oceania coverage.`;
              }
              return;
            }
            let label = `${Math.abs(lat).toFixed(2)}°S, ${(lon < 0 ? 360 + lon : lon).toFixed(2)}°E`;
            let resolvedPlace = false;
            try {
              const rev = await fetch(
                `https://cosm.kiwi/anz-address/api/reverse?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&limit=1&maxDistanceMeters=2000`,
              );
              if (rev.ok) {
                const j = (await rev.json()) as {
                  matches?: Array<{
                    fullAddress?: string;
                    suburb?: string;
                    townCity?: string;
                    locality?: string;
                  }>;
                  fullAddress?: string;
                  suburb?: string;
                  townCity?: string;
                  address?: { fullAddress?: string; suburb?: string; townCity?: string };
                };
                const addr = j.matches?.[0] ?? j.address ?? j;
                const picked =
                  addr.suburb ||
                  addr.townCity ||
                  ("locality" in addr ? addr.locality : undefined) ||
                  (addr.fullAddress ? addr.fullAddress.split(",")[0] : undefined);
                if (picked) {
                  label = picked;
                  resolvedPlace = true;
                }
              }
            } catch {
              // Fall back cleanly to nearest place or formatted coordinates
            }
            if (!resolvedPlace) {
              const wLon = lon < 0 ? lon + 360 : lon;
              let bestPlace: { name: string; d2: number } | null = null;
              for (const p of NZ_TASMAN_PLACES) {
                const dLat = p.lat - lat;
                const dLon = (p.lon - wLon) * Math.cos((lat * Math.PI) / 180);
                const d2 = dLat * dLat + dLon * dLon;
                if (d2 < 0.35 * 0.35 && (!bestPlace || d2 < bestPlace.d2)) {
                  bestPlace = { name: p.name, d2 };
                }
              }
              if (bestPlace) label = bestPlace.name;
            }
            pin = { lon, lat, label };
            if (detected.slug !== activeRegion) {
              await switchRegion(detected.slug, true);
            } else {
              requestCompute();
              requestTimelineSample();
            }
          } finally {
            locating = false;
          }
        })();
      },
      (err) => {
        locating = false;
        if (!silent) {
          locationError = err.message || "Could not determine your location.";
        }
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
    );
  }

  function handleViewOnMap(targetHour: number) {
    viewMode = "map";
    if (playing) stopPlay();
    hourFloat = targetHour;
  }

  function tickPlay(ts: number) {
    if (!playing) return;
    if (lastPlayTs === 0) lastPlayTs = ts;
    const dtSec = (ts - lastPlayTs) / 1000;
    lastPlayTs = ts;
    // Smooth 60 FPS continuous playback (3h/s at 1x, 6h/s at 2x, 12h/s at 4x)
    let next = hourFloat + dtSec * 3.0 * playbackSpeed;
    if (next > maxHour) next = minHour;
    hourFloat = next;
    rafId = requestAnimationFrame(tickPlay);
  }

  function cyclePlaybackSpeed() {
    playbackSpeed = playbackSpeed === 1 ? 2 : playbackSpeed === 2 ? 4 : 1;
  }

  function stopPlay() {
    playing = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function togglePlay() {
    if (playing) {
      stopPlay();
    } else {
      playing = true;
      lastPlayTs = 0;
      rafId = requestAnimationFrame(tickPlay);
    }
  }

  function handleTimeJump(targetHour: number) {
    if (playing) stopPlay();
    hourFloat = targetHour;
  }

  $effect(() => {
    // React to layer/stride/slider changes only (untrack loadedHours so streaming frames don't re-trigger)
    void showRain;
    void showIsobars;
    void showWind;
    void showPlaces;
    void adaptiveWindStride;
    void hourFloat;
    untrack(() => requestCompute());
  });

  $effect(() => {
    // Keep native <input type="range"> thumb in sync whenever minHour/maxHour expand during streaming
    // (otherwise the browser clamps the thumb when the first frame loads and leaves it stuck left).
    if (scrubberEl) {
      void minHour;
      void maxHour;
      scrubberEl.value = String(hourFloat);
    }
  });

  $effect(() => {
    void showPlaces;
    void showCatchments;
    void placeLabelMode;
    void pinPanelOpen;
    if (viewMode === "map") {
      requestAnimationFrame(() => redrawCanvas());
    }
  });

  $effect(() => {
    try {
      localStorage.setItem(
        LAYER_PREFS_KEY,
        JSON.stringify({
          showRain,
          showIsobars,
          showWind,
          showPlaces,
          showCatchments,
          placeLabelMode,
          pinPanelOpen,
          showTelemetry,
          windStride,
          playbackSpeed,
          viewMode: viewMode === "catchments" ? "map" : viewMode,
          region: activeRegion,
          pin: pin ?? undefined,
          geoPrompted,
        }),
      );
    } catch {
      // Ignore storage quota / private-mode errors
    }
  });

  function handleKeyDown(event: KeyboardEvent) {
    if (event.code === "Escape") {
      if (lockedStation) {
        lockedStation = null;
        redrawCanvas();
        return;
      }
      if (layersOpen) {
        layersOpen = false;
        return;
      }
      if (timeJumpOpen) {
        timeJumpOpen = false;
        return;
      }
      if (aboutOpen) {
        aboutOpen = false;
        return;
      }
    }
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (
      (event.code === "KeyT" || event.key === "/") &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      if (forecastWindow) timeJumpOpen = true;
      return;
    }
    if (event.code === "Space") {
      event.preventDefault();
      togglePlay();
    } else if (event.code === "ArrowRight") {
      event.preventDefault();
      const step = event.shiftKey ? 1 : 3;
      hourFloat = Math.min(maxHour, Math.round((hourFloat + step) * 10) / 10);
    } else if (event.code === "ArrowLeft") {
      event.preventDefault();
      const step = event.shiftKey ? 1 : 3;
      hourFloat = Math.max(minHour, Math.round((hourFloat - step) * 10) / 10);
    }
  }

  onMount(() => {
    let disposed = false;
    let refreshTimer: ReturnType<typeof setInterval> | null = null;
    let lastManifestCheckMs = Date.now();
    let manifestCheckInFlight = false;
    const RESUME_CHECK_THROTTLE_MS = 2 * 60 * 1000;

    const checkManifestForUpdates = (reason: string, force = false) => {
      if (disposed || document.hidden || !manifest || !worker || manifestCheckInFlight) return;
      const now = Date.now();
      if (!force && now - lastManifestCheckMs < RESUME_CHECK_THROTTLE_MS) return;
      lastManifestCheckMs = now;
      manifestCheckInFlight = true;
      const targetRegion = activeRegion;
      void (async () => {
        try {
          const nextM = await fetchRegionManifest(targetRegion);
          if (disposed || targetRegion !== activeRegion) return;
          if (
            nextM.runId !== manifest?.runId ||
            nextM.frames.length > (manifest?.frames.length ?? 0)
          ) {
            const { sessionId: nextSid } = beginSession(`manifest.refresh:${reason}`);
            manifest = nextM;
            loadedHours = [];
            if (nextM.frames.length > 0) {
              const lastH = nextM.frames[nextM.frames.length - 1]!.hour;
              hourFloat = getNowHourFloat({
                issuedAtMs: Date.parse(nextM.issuedAt),
                minHour: Math.max(3, nextM.frames[0]!.hour),
                maxHour: lastH,
                totalMaxHour: lastH,
              });
            }
            worker?.postMessage({
              type: "init",
              sessionId: nextSid,
              manifest: nextM,
              trace: isTraceEnabled(),
            } satisfies WorkerRequest);
          }
        } catch {
          // Keep current run on transient network errors
        } finally {
          manifestCheckInFlight = false;
        }
      })();
    };

    const onResize = () => redrawCanvas();
    const onVisibilityChange = () => {
      if (document.hidden) {
        if (playing) {
          pausedByVisibility = true;
          stopPlay();
        }
      } else {
        checkManifestForUpdates("visibility.resume", false);
        if (pausedByVisibility) {
          pausedByVisibility = false;
          playing = true;
          lastPlayTs = 0;
          rafId = requestAnimationFrame(tickPlay);
        }
      }
    };
    const onPageShow = (ev: PageTransitionEvent) => {
      if (ev.persisted) {
        checkManifestForUpdates("pageshow.bfcache", true);
      }
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibilityChange);
    // Paint the basemap immediately so the canvas is never blank while frames load
    redrawCanvas();

    if (isTraceEnabled()) {
      const swCtrl = typeof navigator !== "undefined" ? navigator.serviceWorker?.controller : null;
      traceLog("main", activeSessionId, "mount", {
        region: activeRegion,
        viewMode,
        swControlled: Boolean(swCtrl),
        swScript: swCtrl?.scriptURL ?? null,
      });
    }

    const streamFramesForManifest = async (
      targetManifest: WeatherManifest,
      regionSlug: RegionSlug,
      sessionId: number,
      signal: AbortSignal,
    ) => {
      const wave1 = targetManifest.frames.filter((f) => f.hour <= 48);
      const wave2 = targetManifest.frames.filter((f) => f.hour > 48);

      const fetchBatch = async (
        waveName: "wave1" | "wave2",
        list: typeof targetManifest.frames,
        concurrency: number,
      ) => {
        if (list.length === 0) return;
        if (isTraceEnabled()) {
          traceLog("main", sessionId, `${waveName}.start`, { count: list.length });
        }
        let idx = 0;
        const runWorker = async () => {
          while (idx < list.length) {
            if (disposed || signal.aborted || sessionId !== activeSessionId) {
              if (isTraceEnabled()) {
                traceLog("main", sessionId, "frame.drop", {
                  reason: signal.aborted ? "aborted" : "stale_session",
                });
              }
              return;
            }
            const f = list[idx++]!;
            let r: Response;
            try {
              r = await fetch(frameUrlForRegion(regionSlug, f.path), { signal });
            } catch {
              if (isTraceEnabled()) {
                traceLog("main", sessionId, "frame.drop", {
                  hour: f.hour,
                  reason: signal.aborted ? "aborted" : "http_error",
                });
              }
              return;
            }
            if (!r.ok) {
              if (isTraceEnabled()) {
                traceLog("main", sessionId, "frame.drop", {
                  hour: f.hour,
                  reason: "http_error",
                  status: r.status,
                });
              }
              continue;
            }
            const buf = await r.arrayBuffer();
            if (disposed || signal.aborted || sessionId !== activeSessionId) {
              if (isTraceEnabled()) {
                traceLog("main", sessionId, "frame.drop", {
                  hour: f.hour,
                  reason: signal.aborted ? "aborted" : "stale_session",
                });
              }
              return;
            }
            worker?.postMessage(
              { type: "loadFrame", sessionId, hour: f.hour, buffer: buf } satisfies WorkerRequest,
              [buf],
            );
          }
        };
        await Promise.all(
          Array.from({ length: Math.min(concurrency, list.length) }, () => runWorker()),
        );
        if (isTraceEnabled() && !disposed && !signal.aborted && sessionId === activeSessionId) {
          traceLog("main", sessionId, `${waveName}.done`);
        }
      };

      await fetchBatch("wave1", wave1, 4);
      if (disposed || signal.aborted || sessionId !== activeSessionId) return;
      requestTimelineSample(sessionId);
      await fetchBatch("wave2", wave2, 4);
      if (disposed || signal.aborted || sessionId !== activeSessionId) return;
      requestTimelineSample(sessionId);
    };

    const bootstrap = async () => {
      const { sessionId, signal } = beginSession("mount.bootstrap");
      try {
        let m: WeatherManifest;
        try {
          m = await fetchRegionManifest(activeRegion, signal);
        } catch (primaryErr) {
          if (disposed || signal.aborted || sessionId !== activeSessionId) return;
          if (activeRegion !== "nz") {
            activeRegion = "nz";
            pin = DEFAULT_REGION_PINS.nz;
            m = await fetchRegionManifest("nz", signal);
          } else {
            throw primaryErr;
          }
        }
        if (disposed || signal.aborted || sessionId !== activeSessionId) return;

        manifest = m;
        if (activeRegion === "nz") {
          void fetchNzCatchments(m, signal);
        }
        redrawCanvas();
        if (m.frames.length > 0) {
          const lastH = m.frames[m.frames.length - 1]!.hour;
          const minH = Math.max(3, m.frames[0]!.hour);
          const nowH = getNowHourFloat({
            issuedAtMs: Date.parse(m.issuedAt),
            minHour: minH,
            maxHour: lastH,
            totalMaxHour: lastH,
          });
          if (pendingSharedEpochMs !== null) {
            hourFloat = resolveSharedHourFloat(
              pendingSharedEpochMs,
              Date.parse(m.issuedAt),
              minH,
              lastH,
              nowH,
            );
            pendingSharedEpochMs = null;
          } else {
            hourFloat = nowH;
          }
        }

        const w = new Worker(new URL("./worker/spatial.worker.ts", import.meta.url), {
          type: "module",
        });
        if (disposed) {
          w.terminate();
          return;
        }
        worker = w;

        w.onerror = (ev) => {
          inFlightCompute = null;
          pendingCompute = false;
          errorMsg = ev.message || "Spatial Web Worker crashed";
          if (isTraceEnabled()) {
            traceLog("main", activeSessionId, "worker.onerror", { message: errorMsg });
          }
        };

        w.onmessageerror = () => {
          inFlightCompute = null;
          pendingCompute = false;
          errorMsg = "Spatial Web Worker message deserialization failed";
          if (isTraceEnabled()) {
            traceLog("main", activeSessionId, "worker.onmessageerror");
          }
        };

        w.onmessage = (event: MessageEvent<WorkerResponse>) => {
          if (disposed) return;
          const msg = event.data;
          if (msg.sessionId !== activeSessionId) {
            if (isTraceEnabled()) {
              traceLog("main", msg.sessionId, `response.drop.${msg.type}`, {
                reason: "stale_session",
                activeSessionId,
              });
            }
            return;
          }

          if (msg.type === "ready") {
            spatialVersion = msg.spatialCoreVersion;
            if (manifest && activeStreamController) {
              void streamFramesForManifest(
                manifest,
                activeRegion,
                msg.sessionId,
                activeStreamController.signal,
              );
            }
          } else if (msg.type === "frameLoaded") {
            if (!loadedHours.includes(msg.hour)) {
              loadedHours = [...loadedHours, msg.hour].sort((a, b) => a - b);
            }
            const targetLo = Math.floor(hourFloat / 3) * 3;
            if (
              loadedHours.length === 1 ||
              msg.hour === 6 ||
              msg.hour === targetLo - 3 ||
              msg.hour === targetLo ||
              msg.hour === targetLo + 3
            ) {
              requestCompute();
            }
            if (manifest && loadedHours.length === manifest.frames.length) {
              requestTimelineSample(msg.sessionId);
            }
          } else if (msg.type === "timelineSampled") {
            timelineSamples = msg.samples;
          } else if (msg.type === "computeSkipped") {
            if (
              inFlightCompute &&
              inFlightCompute.sessionId === msg.sessionId &&
              inFlightCompute.requestId === msg.requestId
            ) {
              inFlightCompute = null;
              if (pendingCompute && loadedHours.length > 0) {
                requestCompute();
              }
            }
          } else if (msg.type === "computed") {
            if (
              inFlightCompute &&
              inFlightCompute.sessionId === msg.sessionId &&
              inFlightCompute.requestId === msg.requestId
            ) {
              inFlightCompute = null;
            }
            isolines = msg.isolines;
            rainBands = msg.rainBands;
            windBarbs = msg.windBarbs;
            centers = msg.centers;
            pinSample = msg.pinSample;
            placeSamples = msg.placeSamples;
            redrawCanvas();
            const now = performance.now();
            if (!pendingCompute || now - lastTelemetryUpdateTs >= 180) {
              telemetry = msg.telemetry;
              lastTelemetryUpdateTs = now;
            }
            if (pendingCompute) {
              requestCompute();
            }
          } else if (msg.type === "error") {
            if (
              inFlightCompute &&
              inFlightCompute.sessionId === msg.sessionId &&
              (msg.requestId === undefined || inFlightCompute.requestId === msg.requestId)
            ) {
              inFlightCompute = null;
            }
            const isCwxDecodeErr = /CWX1/i.test(msg.message);
            if (isCwxDecodeErr && !autoHealedCacheForRun) {
              autoHealedCacheForRun = true;
              void evictRegionFrameCache(activeRegion).then(() => {
                if (!disposed) void switchRegion(activeRegion, true);
              });
              return;
            }
            errorMsg = msg.message;
          }
        };

        w.postMessage({
          type: "init",
          sessionId,
          manifest: m,
          trace: isTraceEnabled(),
        } satisfies WorkerRequest);

        // Gently request browser location once on first visit (when no pin is saved or shared via URL)
        if (!savedPin && !sharedParams?.pin && !geoPrompted) {
          handleMyLocation(true);
        }

        // Periodic background manifest check (15 min) so unattended kiosk tabs pick up new GFS runs
        refreshTimer = setInterval(() => {
          checkManifestForUpdates("interval", true);
        }, MANIFEST_REFRESH_MS);
      } catch (err) {
        if (disposed || signal.aborted || sessionId !== activeSessionId) return;
        errorMsg = err instanceof Error ? err.message : String(err);
      }
    };

    void bootstrap();

    return () => {
      disposed = true;
      if (isTraceEnabled()) {
        traceLog("main", activeSessionId, "unmount");
      }
      if (activeStreamController) {
        activeStreamController.abort();
        activeStreamController = null;
      }
      if (refreshTimer) clearInterval(refreshTimer);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  });

  onDestroy(() => {
    if (rafId) cancelAnimationFrame(rafId);
    worker?.terminate();
  });
</script>

<div class="shell">
  <header class="topbar">
    <div class="brand">
      <strong>NZ Weather</strong>
      <div class="seg-group" role="tablist" aria-label="View mode">
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === "forecast"}
          class="seg-btn"
          class:active={viewMode === "forecast"}
          onclick={() => {
            if (playing) stopPlay();
            if (!pin) {
              pin = DEFAULT_REGION_PINS[activeRegion];
              requestCompute();
              requestTimelineSample();
            }
            viewMode = "forecast";
          }}
        >
          Forecast
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === "map"}
          class="seg-btn"
          class:active={viewMode === "map"}
          onclick={() => (viewMode = "map")}
        >
          Map
        </button>
        {#if activeRegion === "nz" && catchmentsData}
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === "catchments"}
            class="seg-btn"
            class:active={viewMode === "catchments"}
            onclick={() => {
              if (playing) stopPlay();
              viewMode = "catchments";
            }}
          >
            Catchments
          </button>
        {/if}
      </div>
      <div
        class="seg-group region-group"
        class:hide-mobile={viewMode === "forecast"}
        role="group"
        aria-label="Region"
      >
        {#each REGION_LABELS as reg}
          <button
            type="button"
            class="seg-btn"
            class:active={activeRegion === reg.slug}
            onclick={() => void switchRegion(reg.slug)}
          >
            {reg.label}
          </button>
        {/each}
      </div>
      {#if manifest}
        <span class="pill model-pill">{manifest.source.model} · {manifest.runId}</span>
        {#if isStale}
          <span class="pill stale">Stale (&gt;15h)</span>
        {/if}
      {/if}
      {#if viewMode === "map"}
        <button
          type="button"
          class="settings-toggle"
          class:active={layersOpen}
          onclick={() => (layersOpen = !layersOpen)}
          aria-expanded={layersOpen}
          aria-label="Map layers and settings"
          title="Map layers & settings"
        >
          <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="10" cy="10" r="2.8" />
            <path d="M16.2 12.1a1.3 1.3 0 0 0 .26 1.43l.05.05a1.58 1.58 0 1 1-2.23 2.23l-.05-.05a1.3 1.3 0 0 0-1.43-.26 1.3 1.3 0 0 0-.79 1.19v.13a1.58 1.58 0 1 1-3.16 0v-.07a1.3 1.3 0 0 0-.85-1.19 1.3 1.3 0 0 0-1.43.26l-.05.05a1.58 1.58 0 1 1-2.23-2.23l.05-.05a1.3 1.3 0 0 0 .26-1.43 1.3 1.3 0 0 0-1.19-.79h-.13a1.58 1.58 0 1 1 0-3.16h.07a1.3 1.3 0 0 0 1.19-.85 1.3 1.3 0 0 0-.26-1.43l-.05-.05a1.58 1.58 0 1 1 2.23-2.23l.05.05a1.3 1.3 0 0 0 1.43.26h.06a1.3 1.3 0 0 0 .79-1.19v-.13a1.58 1.58 0 1 1 3.16 0v.07a1.3 1.3 0 0 0 .79 1.19 1.3 1.3 0 0 0 1.43-.26l.05-.05a1.58 1.58 0 1 1 2.23 2.23l-.05.05a1.3 1.3 0 0 0-.26 1.43v.06a1.3 1.3 0 0 0 1.19.79h.13a1.58 1.58 0 1 1 0 3.16h-.07a1.3 1.3 0 0 0-1.19.79Z" />
          </svg>
        </button>
      {/if}
    </div>

    {#if viewMode === "map" && layersOpen}
      <div class="settings-popover" role="dialog" aria-label="Map layers and settings">
        <div class="settings-title">Map Layers</div>
        <label><input type="checkbox" bind:checked={showRain} /> 6h Rain</label>
        <label><input type="checkbox" bind:checked={showIsobars} /> Isobars</label>
        <label><input type="checkbox" bind:checked={showWind} /> Wind Barbs</label>
        <label><input type="checkbox" bind:checked={showPlaces} /> Place Stations</label>
        {#if showPlaces}
          <div class="settings-subrow">
            <span class="settings-sublabel">Station Style</span>
            <div class="seg-group settings-seg" role="group" aria-label="Station label style">
              <button
                type="button"
                class="seg-btn"
                class:active={placeLabelMode === "compact"}
                onclick={() => (placeLabelMode = "compact")}
              >
                Compact
              </button>
              <button
                type="button"
                class="seg-btn"
                class:active={placeLabelMode === "codes"}
                onclick={() => (placeLabelMode = "codes")}
              >
                Codes
              </button>
              <button
                type="button"
                class="seg-btn"
                class:active={placeLabelMode === "names"}
                onclick={() => (placeLabelMode = "names")}
              >
                Names
              </button>
            </div>
          </div>
        {/if}
        {#if activeRegion === "nz"}
          <div class="settings-subrow">
            <span class="settings-sublabel">NZ Catchments</span>
            <div class="seg-group settings-seg" role="group" aria-label="NZ Catchments map overlay">
              <button
                type="button"
                class="seg-btn"
                class:active={showCatchments === "off"}
                onclick={() => (showCatchments = "off")}
              >
                Off
              </button>
              <button
                type="button"
                class="seg-btn"
                class:active={showCatchments === "hydro"}
                onclick={() => (showCatchments = "hydro")}
              >
                Hydro
              </button>
              <button
                type="button"
                class="seg-btn"
                class:active={showCatchments === "all"}
                onclick={() => (showCatchments = "all")}
              >
                All
              </button>
            </div>
          </div>
        {/if}
        <label class="stride">
          <span>Barb Density</span>
          <input type="range" min="3" max="8" step="1" bind:value={windStride} />
        </label>
        <div class="settings-sep"></div>
        <label><input type="checkbox" bind:checked={showTelemetry} /> Perf HUD</label>
      </div>
    {/if}
  </header>

  {#if viewMode === "forecast"}
    <ForecastView
      pinLabel={pin?.label ?? DEFAULT_REGION_PINS[activeRegion].label}
      pinLat={pin?.lat ?? DEFAULT_REGION_PINS[activeRegion].lat}
      pinLon={pin?.lon ?? DEFAULT_REGION_PINS[activeRegion].lon}
      {pinSample}
      samples={timelineSamples}
      issuedAtMs={manifest ? Date.parse(manifest.issuedAt) : Date.now()}
      {hourFloat}
      {modelResLabel}
      region={activeRegion}
      {locating}
      {locationError}
      {shareCopied}
      onSelectAddress={handleAddressSelect}
      onMyLocation={() => handleMyLocation(false)}
      onViewOnMap={handleViewOnMap}
      onShareLink={(targetHour, targetView) => void copyShareLink(targetHour, targetView)}
    />
  {:else if viewMode === "catchments" && catchmentsData}
    {#await import("./components/CatchmentsView.svelte")}
      <div class="catchments-loading">Loading Catchments Analytics…</div>
    {:then { default: CatchmentsView }}
      <CatchmentsView
        payload={catchmentsData}
        selectedId={selectedCatchmentId}
        bind:groupFilter={catchmentGroupFilter}
        bind:grouping={catchmentGrouping}
        bind:chartMetric={catchmentChartMetric}
        bind:sorting={catchmentSorting}
        bind:searchQuery={catchmentSearchQuery}
        onSelectCatchment={(id) => (selectedCatchmentId = id)}
        onViewOnMap={handleViewCatchmentOnMap}
      />
    {/await}
  {:else}
  <main class="stage">
    {#if errorMsg}
      <div class="error-banner" role="alert">
        <span>{errorMsg}</span>
        <button
          type="button"
          class="error-retry-btn"
          onclick={() => {
            errorMsg = null;
            void evictRegionFrameCache(activeRegion).then(() => switchRegion(activeRegion, true));
          }}
        >
          Retry
        </button>
      </div>
    {/if}

    {#if activeRegion === "nz" && highlightedCatchmentId && !pinPanelOpen}
      {@const hc = NZ_CATCHMENT_OUTLINE_BY_ID.get(highlightedCatchmentId)}
      {@const hcRain72 = catchmentRain72hById?.get(highlightedCatchmentId)}
      {#if hc}
        <div class="catchment-chip">
          <span>
            Basin: <strong>{hc.name}</strong> ({hc.areaKm2.toLocaleString()} km²{#if hcRain72 !== undefined} · 72h {hcRain72.toFixed(1)} mm{/if})
          </span>
          <button
            type="button"
            class="catchment-chip-close"
            aria-label="Clear highlighted catchment"
            onclick={() => {
              highlightedCatchmentId = null;
              redrawCanvas();
            }}
          >
            ×
          </button>
        </div>
      {/if}
    {/if}

    {#if manifest}
      <div class="map-time-chip">
        <TimeJump
          {validTimeLabel}
          {hourFloat}
          window={forecastWindow}
          bind:open={timeJumpOpen}
          onJump={handleTimeJump}
        />
      </div>
    {/if}

    <canvas
      bind:this={canvasEl}
      class="synoptic-canvas"
      class:panning={isPanning}
      class:zoomed={zoomLevel > 1}
      class:station-hover={hoveredStation !== null}
      onpointerdown={handlePointerDown}
      onpointermove={handlePointerMove}
      onpointerleave={handlePointerLeave}
      onpointerup={handlePointerUp}
      onpointercancel={handlePointerUp}
      onwheel={handleWheel}
      ondblclick={handleDblClick}
    ></canvas>

    {#if activeStation}
      {@const stPlace = NZ_TASMAN_PLACES[activeStation.placeIdx]}
      {@const stWind =
        Number.isFinite(activeStation.u10Ms) && Number.isFinite(activeStation.v10Ms)
          ? windFromUV(activeStation.u10Ms, activeStation.v10Ms)
          : null}
      {@const stIcon = stationWeatherIcon(activeStation)}
      {@const cw = canvasEl?.clientWidth ?? 800}
      {@const ch = canvasEl?.clientHeight ?? 600}
      {@const popLeft = Math.max(10, Math.min(cw - 224, activeStation.x + 14))}
      {@const popTop = Math.max(50, Math.min(ch - 154, activeStation.y - 26))}
      {#if stPlace}
        <div
          class="station-popover"
          class:interactive={lockedStation !== null}
          style="left: {popLeft}px; top: {popTop}px;"
          role="dialog"
          aria-label="{stPlace.name} weather"
        >
          <div class="st-head">
            <div class="st-title">
              <strong>{stPlace.name}</strong>
              <span class="st-code">{stPlace.code}</span>
            </div>
            {#if lockedStation}
              <button
                type="button"
                class="st-close"
                onclick={() => {
                  lockedStation = null;
                  redrawCanvas();
                }}
                aria-label="Close"
              >
                ×
              </button>
            {/if}
          </div>
          <div class="st-hero">
            <span class="st-icon" aria-hidden="true">
              {#if stIcon === "sun"}
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none"><circle cx="12" cy="12" r="4.8" fill="#facc15" /><path d="M12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M5.3 5.3l1.7 1.7M17 17l1.7 1.7M18.7 5.3 17 7M7 17l-1.7 1.7" stroke="#facc15" stroke-width="1.8" stroke-linecap="round" /></svg>
              {:else if stIcon === "partly-cloudy"}
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none"><circle cx="9.2" cy="9.2" r="3.6" fill="#facc15" /><path d="M7.5 19h10.5a3.5 3.5 0 0 0 .4-6.97A4.8 4.8 0 0 0 9.1 10.9 3.3 3.3 0 0 0 7.5 19Z" fill="#cbd5e1" /></svg>
              {:else if stIcon === "moon"}
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none"><path d="M18.8 14.6A7 7 0 0 1 9.4 5.2a7.2 7.2 0 1 0 9.4 9.4Z" fill="#cbd5e1" /></svg>
              {:else if stIcon === "partly-cloudy-night"}
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none"><path d="M12.6 10.2A4.4 4.4 0 0 1 7 4.6a4.6 4.6 0 1 0 5.6 5.6Z" fill="#e2e8f0" /><path d="M7.5 19.2h10.4a3.4 3.4 0 0 0 .4-6.77A4.7 4.7 0 0 0 9.2 11.3 3.2 3.2 0 0 0 7.5 19.2Z" fill="#94a3b8" /></svg>
              {:else if stIcon === "cloud"}
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none"><path d="M6.5 18.5h11a3.8 3.8 0 0 0 .5-7.57 5.3 5.3 0 0 0-10.1-1.3A3.8 3.8 0 0 0 6.5 18.5Z" fill="#94a3b8" /></svg>
              {:else if stIcon === "light-rain"}
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none"><path d="M6.5 15h11a3.5 3.5 0 0 0 .4-6.97 5 5 0 0 0-9.6-1A3.5 3.5 0 0 0 6.5 15Z" fill="#94a3b8" /><path d="M9 17.5l-1 3M13.5 17.5l-1 3M17.5 17.5l-1 3" stroke="#60a5fa" stroke-width="1.8" stroke-linecap="round" /></svg>
              {:else}
                <svg viewBox="0 0 24 24" width="22" height="22" fill="none"><path d="M6.5 14.5h11a3.5 3.5 0 0 0 .4-6.97 5 5 0 0 0-9.6-1A3.5 3.5 0 0 0 6.5 14.5Z" fill="#64748b" /><path d="M8 17l-1.5 4M12 17l-1.5 4M16 17l-1.5 4M19.5 17l-1.5 4" stroke="#3b82f6" stroke-width="2" stroke-linecap="round" /></svg>
              {/if}
            </span>
            <strong class="st-temp">
              {Number.isFinite(activeStation.tmp2mC) ? `${Math.round(activeStation.tmp2mC)}°C` : "—"}
            </strong>
            {#if Number.isFinite(activeStation.tcdcPct)}
              <span class="st-cloud">{Math.round(activeStation.tcdcPct)}% cloud</span>
            {/if}
          </div>
          <div class="st-metrics">
            <span>
              {#if stWind}
                {Math.round(stWind.speedKnots * 1.852)} km/h {compassDir(stWind.fromDeg)}
              {:else}
                —
              {/if}
            </span>
            <span>· {Number.isFinite(activeStation.rain6HrMm) ? activeStation.rain6HrMm.toFixed(1) : "0.0"} mm</span>
            <span>· {Number.isFinite(activeStation.prmslHpa) ? activeStation.prmslHpa.toFixed(0) : "—"} hPa</span>
          </div>
          <div class="st-hint">Click to pin</div>
        </div>
      {/if}
    {/if}

    <div class="zoom-controls" aria-label="Map zoom controls">
      <button type="button" class="zoom-btn" onclick={() => zoomByStep(1.4)} disabled={zoomLevel >= 8} title="Zoom in">+</button>
      <button type="button" class="zoom-btn" onclick={() => zoomByStep(1 / 1.4)} disabled={zoomLevel <= 1} title="Zoom out">−</button>
      {#if zoomLevel > 1.01}
        <button type="button" class="zoom-btn zoom-reset" onclick={resetZoom} title="Reset zoom">
          {zoomLevel.toFixed(1)}× ↺
        </button>
      {/if}
    </div>

    <aside class="pin-panel" class:collapsed={!pinPanelOpen}>
      <div class="panel-toggle-row">
        <button
          class="panel-toggle"
          onclick={() => (pinPanelOpen = !pinPanelOpen)}
          aria-expanded={pinPanelOpen}
          title={pinPanelOpen ? "Hide location panel" : "Tap to search NZ address or view details"}
        >
          {#if pinPanelOpen}
            <span>Hide panel</span> <span class="loc-pill-chev" aria-hidden="true">▴</span>
          {:else if pin && pinSample}
            <span class="loc-pill-name">{pin.label}</span>
            <span class="loc-pill-vals">
              {#if Number.isFinite(pinSample.tmp2mC)}<strong>{Math.round(pinSample.tmp2mC)}°</strong> · {/if}{#if pinWind}{Math.round(pinWind.speedKnots * 1.852)} km/h {compassDir(pinWind.fromDeg)}{:else}—{/if}{#if pinSample.rain6HrMm >= 0.1} · {pinSample.rain6HrMm.toFixed(1)}mm{/if}
            </span>
            <span class="loc-pill-chev" aria-hidden="true">▾</span>
          {:else if pin}
            Pin: {pin.label} <span class="loc-pill-chev" aria-hidden="true">▾</span>
          {:else}
            Pin Address <span class="loc-pill-chev" aria-hidden="true">▾</span>
          {/if}
        </button>
        {#if !pinPanelOpen && pin}
          <button
            type="button"
            class="unpin-pill-btn"
            onclick={unpinLocation}
            title="Unpin {pin.label}"
            aria-label="Unpin {pin.label}"
          >
            ×
          </button>
        {/if}
      </div>

      {#if pinPanelOpen}
        <div class="address-row">
          <div class="address-box">
            <AddressComplete
              country="anz"
              mode="edge"
              placeholder="Pin any NZ or AU address…"
              onSelect={handleAddressSelect}
            />
          </div>
          <button
            type="button"
            class="pin-locate-btn"
            onclick={handleMyLocation}
            disabled={locating}
            title="Use my current location"
            aria-label="Use my current location"
          >
            <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
              <circle cx="10" cy="10" r="4" />
              <path d="M10 2v3M10 15v3M2 10h3M15 10h3" stroke-linecap="round" />
            </svg>
          </button>
        </div>

        {#if pin && pinSample}
          <div class="readout">
            <div class="readout-head">
              <div class="readout-wx-icon" aria-hidden="true">
                {#if pinWeatherIcon === "sun"}
                  <svg viewBox="0 0 24 24" width="28" height="28" fill="none">
                    <circle cx="12" cy="12" r="4.8" fill="#facc15" />
                    <path d="M12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M5.3 5.3l1.7 1.7M17 17l1.7 1.7M18.7 5.3 17 7M7 17l-1.7 1.7" stroke="#facc15" stroke-width="1.8" stroke-linecap="round" />
                  </svg>
                {:else if pinWeatherIcon === "partly-cloudy"}
                  <svg viewBox="0 0 24 24" width="28" height="28" fill="none">
                    <circle cx="9.2" cy="9.2" r="3.6" fill="#facc15" />
                    <path d="M7.5 19h10.5a3.5 3.5 0 0 0 .4-6.97A4.8 4.8 0 0 0 9.1 10.9 3.3 3.3 0 0 0 7.5 19Z" fill="#cbd5e1" />
                  </svg>
                {:else if pinWeatherIcon === "moon"}
                  <svg viewBox="0 0 24 24" width="28" height="28" fill="none">
                    <path d="M18.8 14.6A7 7 0 0 1 9.4 5.2a7.2 7.2 0 1 0 9.4 9.4Z" fill="#cbd5e1" />
                  </svg>
                {:else if pinWeatherIcon === "partly-cloudy-night"}
                  <svg viewBox="0 0 24 24" width="28" height="28" fill="none">
                    <path d="M12.6 10.2A4.4 4.4 0 0 1 7 4.6a4.6 4.6 0 1 0 5.6 5.6Z" fill="#e2e8f0" />
                    <path d="M7.5 19.2h10.4a3.4 3.4 0 0 0 .4-6.77A4.7 4.7 0 0 0 9.2 11.3 3.2 3.2 0 0 0 7.5 19.2Z" fill="#94a3b8" />
                  </svg>
                {:else if pinWeatherIcon === "cloud"}
                  <svg viewBox="0 0 24 24" width="28" height="28" fill="none">
                    <path d="M6.5 18.5h11a3.8 3.8 0 0 0 .5-7.57 5.3 5.3 0 0 0-10.1-1.3A3.8 3.8 0 0 0 6.5 18.5Z" fill="#94a3b8" />
                  </svg>
                {:else if pinWeatherIcon === "light-rain"}
                  <svg viewBox="0 0 24 24" width="28" height="28" fill="none">
                    <path d="M6.5 15h11a3.5 3.5 0 0 0 .4-6.97 5 5 0 0 0-9.6-1A3.5 3.5 0 0 0 6.5 15Z" fill="#94a3b8" />
                    <path d="M9 17.5l-1 3M13.5 17.5l-1 3M17.5 17.5l-1 3" stroke="#60a5fa" stroke-width="1.8" stroke-linecap="round" />
                  </svg>
                {:else}
                  <svg viewBox="0 0 24 24" width="28" height="28" fill="none">
                    <path d="M6.5 14.5h11a3.5 3.5 0 0 0 .4-6.97 5 5 0 0 0-9.6-1A3.5 3.5 0 0 0 6.5 14.5Z" fill="#64748b" />
                    <path d="M8 17l-1.5 4M12 17l-1.5 4M16 17l-1.5 4M19.5 17l-1.5 4" stroke="#3b82f6" stroke-width="2" stroke-linecap="round" />
                  </svg>
                {/if}
              </div>
              <div class="readout-head-copy">
                <div class="readout-title">
                  <span class="readout-place-name">{pin.label}</span>
                  {#if Number.isFinite(pinSample.tmp2mC)}
                    <strong class="readout-temp-big">{Math.round(pinSample.tmp2mC)}°C</strong>
                  {/if}
                </div>
                <div class="readout-sub-row">
                  <div class="readout-sub">
                    {#if Number.isFinite(pinSample.tcdcPct)}
                      <span>{Math.round(pinSample.tcdcPct)}% cloud</span>
                    {/if}
                    {#if pinActiveCard && pinActiveCard.highC !== null && pinActiveCard.lowC !== null}
                      <span>· {pinActiveCard.shortLabel} {pinActiveCard.highC}°/{pinActiveCard.lowC}°</span>
                    {/if}
                  </div>
                  <div class="readout-actions">
                    <button
                      type="button"
                      class="readout-act-btn"
                      class:copied={shareCopied}
                      onclick={() => void copyShareLink()}
                      title={shareCopied ? "Link copied!" : `Copy shareable link for ${pin.label}`}
                      aria-label={`Copy shareable link for ${pin.label}`}
                    >
                      {#if shareCopied}
                        <span>Copied ✓</span>
                      {:else}
                        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="M6.5 9.5a3 3 0 0 0 4.24 0l2-2a3 3 0 0 0-4.24-4.24l-1.1 1.1" />
                          <path d="M9.5 6.5a3 3 0 0 0-4.24 0l-2 2a3 3 0 0 0 4.24 4.24l1.1-1.1" />
                        </svg>
                        <span>Share</span>
                      {/if}
                    </button>
                    <button
                      type="button"
                      class="readout-act-btn unpin"
                      onclick={unpinLocation}
                      title="Unpin {pin.label}"
                      aria-label="Unpin {pin.label}"
                    >
                      <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
                        <path d="M4 4l8 8M12 4l-8 8" />
                      </svg>
                    </button>
                  </div>
                </div>
              </div>
            </div>
            {#if pinLiveSummary}
              <div class="readout-summary">{pinLiveSummary}</div>
            {/if}
            <div class="readout-grid">
              <div>
                <span class="k">Wind</span>
                <strong>
                  {#if pinWind}
                    {Math.round(pinWind.speedKnots * 1.852)} km/h {compassDir(pinWind.fromDeg)}
                  {:else}
                    —
                  {/if}
                </strong>
              </div>
              <div>
                <span class="k">6h Rain</span>
                <strong>{pinSample.rain6HrMm.toFixed(1)} mm</strong>
              </div>
              <div>
                <span class="k">MSLP</span>
                <strong>{pinSample.prmslHpa.toFixed(0)} hPa</strong>
              </div>
            </div>
            {#if activeCatchmentForecast && activeCatchmentLive}
              <div class="basin-card-section">
                <div class="basin-card-head">
                  <span class="basin-card-tag">
                    {activeCatchmentForecast.name} · {activeCatchmentForecast.group === "hydro" ? "Hydro" : "River"} · {activeCatchmentForecast.areaKm2.toLocaleString()} km²
                  </span>
                  <button
                    type="button"
                    class="basin-card-clear"
                    title="Clear basin highlight"
                    onclick={() => {
                      highlightedCatchmentId = null;
                      redrawCanvas();
                    }}
                  >
                    Clear ×
                  </button>
                </div>
                <div class="readout-grid basin-grid">
                  <div>
                    <span class="k">Basin 3h</span>
                    <strong>{activeCatchmentLive.rain3h.toFixed(1)} mm</strong>
                  </div>
                  <div>
                    <span class="k">Next 24h / 72h</span>
                    <strong>{activeCatchmentLive.next24Mm.toFixed(1)} / {activeCatchmentLive.next72Mm.toFixed(1)}</strong>
                  </div>
                  <div>
                    <span class="k">Rain Input</span>
                    <strong>
                      {#if activeCatchmentLive.rainInputM3s >= 10}
                        {Math.round(activeCatchmentLive.rainInputM3s)} m³/s
                      {:else}
                        {activeCatchmentLive.rainInputM3s.toFixed(1)} m³/s
                      {/if}
                    </strong>
                  </div>
                </div>
                <div class="basin-card-note">
                  {#if activeCatchmentLive.tempC !== null}Basin avg {activeCatchmentLive.tempC.toFixed(1)}°C{" · "}{/if}Next 72h ~{activeCatchmentLive.vol72Mm3 >= 10 ? Math.round(activeCatchmentLive.vol72Mm3) : activeCatchmentLive.vol72Mm3.toFixed(1)} Mm³ (model rain, not gauged flow).
                </div>
                {#if catchmentsData && activeCatchmentForecast.precipMm.length > 0}
                  {@const cBars = activeCatchmentForecast.precipMm}
                  {@const cHours = catchmentsData.hours}
                  {@const cMax = Math.max(5, ...cBars)}
                  {@const hFirst = cHours[0] ?? 3}
                  {@const hLast = cHours[cHours.length - 1] ?? 240}
                  {@const playX = hLast > hFirst ? Math.max(0, Math.min(240, ((hourFloat - hFirst) / (hLast - hFirst)) * 240)) : 0}
                  <svg
                    class="basin-mini-spark"
                    viewBox="0 0 240 32"
                    preserveAspectRatio="none"
                    role="slider"
                    tabindex="0"
                    aria-label="{activeCatchmentForecast.name} 10-day 3-hourly rainfall — click to jump to time"
                    aria-valuemin={hFirst}
                    aria-valuemax={hLast}
                    aria-valuenow={Math.round(hourFloat)}
                    onpointerdown={handleBasinMiniChartDown}
                    onpointermove={handleBasinMiniChartMove}
                    onpointerup={handleBasinMiniChartUp}
                    onpointercancel={handleBasinMiniChartUp}
                  >
                    {#each cBars as mm, i}
                      {@const bw = 240 / cBars.length}
                      {@const bh = Math.max(mm > 0 ? 1.5 : 0.8, (mm / cMax) * 28)}
                      <rect
                        x={i * bw + 0.25}
                        y={31 - bh}
                        width={Math.max(0.8, bw - 0.5)}
                        height={bh}
                        rx="0.5"
                        fill={catchmentBarColor(mm)}
                        opacity="0.92"
                      />
                    {/each}
                    <line
                      x1={playX}
                      y1="0"
                      x2={playX}
                      y2="32"
                      stroke="#f8fafc"
                      stroke-width="1.4"
                      opacity="0.95"
                    />
                  </svg>
                {/if}
              </div>
            {/if}
            <div class="readout-foot">
              <span class="disclaimer">
                {modelResLabel} GFS model · not terrain-adjusted.
              </span>
              <button
                type="button"
                class="readout-fc-btn"
                onclick={() => {
                  if (playing) stopPlay();
                  viewMode = "forecast";
                }}
              >
                10-Day →
              </button>
            </div>
          </div>
        {/if}
      {/if}
    </aside>

    <div class="legend">
      <span class="legend-title">6h Rain<span class="legend-unit"> (mm)</span></span>
      {#each RAIN_BAND_PALETTE as band}
        <span class="swatch">
          <i style:background={band.color}></i><span class="swatch-full">{band.label}</span><span class="swatch-short">{band.label.replace(" mm", "")}</span>
        </span>
      {/each}
    </div>

    {#if showTelemetry && telemetry}
      <div class="telemetry">
        <div><strong>spatial-core v{spatialVersion}</strong> · {loadedHours.length}/{manifest?.frames.length ?? 0} frames</div>
        <div>
          WASM: <strong>{telemetry.totalWasmMs.toFixed(2)} ms</strong>
          (lerp {telemetry.lerpMs.toFixed(1)} · iso {telemetry.isoMs.toFixed(1)} · bands {telemetry.bandsMs.toFixed(1)})
        </div>
        <div>
          Canvas2D: <strong>{drawMs.toFixed(2)} ms</strong> · verts: {telemetry.isoVertices} iso / {telemetry.bandVertices} rain
        </div>
      </div>
    {/if}
  </main>
  {/if}

  <footer class="bottom-chrome">
    {#if viewMode === "map"}
    <div class="scrubber-bar">
      <div class="play-group">
        <button
          class="play-btn"
          onclick={togglePlay}
          aria-label={playing ? "Pause forecast playback" : "Play forecast playback"}
          title={playing ? "Pause (Space)" : "Play (Space)"}
        >
          {#if playing}
            <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
              <rect x="3" y="2.5" width="3.8" height="11" rx="1" />
              <rect x="9.2" y="2.5" width="3.8" height="11" rx="1" />
            </svg>
          {:else}
            <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true">
              <path d="M4 2.5a.8.8 0 0 1 1.22-.68l8.6 5.5a.8.8 0 0 1 0 1.36l-8.6 5.5A.8.8 0 0 1 4 13.5v-11Z" />
            </svg>
          {/if}
        </button>
        <button
          type="button"
          class="speed-btn"
          class:fast={playbackSpeed > 1}
          onclick={cyclePlaybackSpeed}
          title="Playback speed: {playbackSpeed}× (click to cycle 1× / 2× / 4×)"
          aria-label="Playback speed {playbackSpeed}x"
        >
          {playbackSpeed}×
        </button>
      </div>
      <div class="scrubber-wrap">
        {#if manifest && pin && timelineSamples.length >= 2}
          <SpellBar
            pinLabel={pin.label}
            samples={timelineSamples}
            issuedAtMs={Date.parse(manifest.issuedAt)}
            {minHour}
            {maxHour}
            {hourFloat}
            onJump={handleTimeJump}
          />
        {/if}
        <div class="slider-row">
          <div class="tick-track" aria-hidden="true">
            {#each scrubberTicks as tick, tickIdx}
              {#if tick.kind === "midnight"}
                <button
                  type="button"
                  class="tick midnight"
                  class:snapped={snappedTick?.hour === tick.hour}
                  class:tick-alt={tickIdx % 2 === 1}
                  style:left="{tick.pct}%"
                  onclick={() => handleTimeJump(tick.hour)}
                  title="{tick.label} 00:00 NZ"
                >
                  <span class="tick-lbl">{tick.label}</span>
                </button>
              {:else if tick.kind === "now"}
                <span
                  class="tick now-tick"
                  class:snapped={snappedTick?.hour === tick.hour}
                  style:left="{tick.pct}%"
                  title="Now"
                ></span>
              {/if}
            {/each}
          </div>
          <input
            bind:this={scrubberEl}
            class="scrubber"
            class:is-snapped={snappedTick !== null}
            type="range"
            min={minHour}
            max={maxHour}
            step="0.1"
            value={hourFloat}
            oninput={handleScrubberInput}
            onpointerup={handleScrubberRelease}
            onpointercancel={handleScrubberRelease}
          />
          {#if snappedTick}
            <div class="snap-hint" style:left="{snappedTick.pct}%">
              {snappedTick.kind === "midnight" ? `${snappedTick.label} 00:00` : snappedTick.label}
            </div>
          {/if}
        </div>
      </div>
      {#if isStreaming}
        <span class="stream-badge">{loadedHours.length}/{totalExpectedFrames}</span>
      {/if}
    </div>
    {/if}

    <div class="legal-bar">
      <span class="legal-brand">
        © 2026 <a href="https://cosm.kiwi" target="_blank" rel="noopener noreferrer">CosmKiwi</a>
        <a
          class="gh-link"
          href="https://github.com/CosmKiwi/nz-weather"
          target="_blank"
          rel="noopener noreferrer"
          title="CosmKiwi/nz-weather on GitHub"
          aria-label="CosmKiwi/nz-weather on GitHub"
        >
          <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true">
            <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
          </svg>
        </a>
        (MIT) · <span class="app-ver">v{APP_VERSION}</span>
      </span>
      <span class="sep desktop-only">·</span>
      <span class="desktop-only">Weather: NOAA/NCEP GFS {modelResLabel} (Public Domain) — model grid estimate, not official warnings</span>
      <span class="sep desktop-only">·</span>
      <span class="desktop-only">Addresses: LINZ (CC BY 4.0) &amp; G-NAF</span>
      {#if activeRegion === "nz"}
        <span class="sep desktop-only">·</span>
        <span class="desktop-only">Catchments: NIWA REC2 (CC BY 4.0)</span>
      {/if}
      <span class="sep mobile-only">·</span>
      <span class="mobile-only">GFS {modelResLabel} model</span>
      <button class="legal-btn" onclick={() => (aboutOpen = true)}>Disclaimer & Licenses</button>
    </div>
  </footer>

  {#if aboutOpen}
    <div
      class="modal-backdrop"
      role="presentation"
      onclick={(e) => {
        if (e.target === e.currentTarget) aboutOpen = false;
      }}
    >
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="about-title">
        <div class="modal-header">
          <h2 id="about-title">Disclaimer, Attribution & Licenses</h2>
          <button class="modal-close" onclick={() => (aboutOpen = false)} aria-label="Close">✕</button>
        </div>

        <div class="modal-body">
          <section>
            <h3>Forecast Resolution &amp; Safety Disclaimer</h3>
            <p>
              All values shown are bilinearly interpolated from the <strong>NOAA/NCEP GFS 0.25°</strong>
              numerical weather prediction grid (~21 × 28 km resolution at 41°S). They are
              <strong>not</strong> terrain-adjusted local forecasts or station observations, and must
              <strong>not</strong> be used for aviation, marine, or life-safety decisions. For official
              New Zealand weather forecasts and severe weather warnings, consult
              <a href="https://www.metservice.com/" target="_blank" rel="noopener noreferrer">MetService</a>.
            </p>
          </section>

          <section>
            <h3>Data Attribution</h3>
            <ul>
              <li>
                <strong>Weather Model Data:</strong> Sourced from NOAA/NCEP Global Forecast System
                (GFS 0.25°, <code>noaa-gfs-bdp-pds</code>), Public Domain.
              </li>
              <li>
                <strong>Address Autocomplete:</strong> Powered by
                <a href="https://github.com/CosmKiwi/anz-address" target="_blank" rel="noopener noreferrer">@cosmkiwi/anz-address</a>.
                Contains data sourced from the LINZ Data Service licensed for reuse under
                <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>.
              </li>
              <li>
                <strong>Basemap Coastline, Places &amp; Time Zones:</strong> Made with
                <a href="https://www.naturalearthdata.com/" target="_blank" rel="noopener noreferrer">Natural Earth</a>
                1:10m Land, Populated Places &amp; Time Zones (Public Domain), simplified offline with <code>cosmkiwi-spatial-core</code>.
              </li>
              <li>
                <strong>NZ Hydro &amp; River Catchments:</strong> Sourced from
                <a href="https://data-niwa.opendata.arcgis.com/" target="_blank" rel="noopener noreferrer">NIWA</a>
                <em>NZ Large Catchments</em> &amp; <em>River Environment Classification (REC2 V5)</em>
                licensed under
                <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>,
                compiled offline with <code>@cosmkiwi/bun-polars</code>.
              </li>
            </ul>
          </section>

          <section>
            <h3>Location Privacy</h3>
            <p>
              <strong>We never record, store, or track your location.</strong> Your GPS coordinates
              and saved pin stay strictly in your browser (<code>localStorage</code>). When you tap
              <em>My Location</em>, your coordinates are sent once to our stateless
              <code>@cosmkiwi/anz-address</code> reverse-geocode endpoint solely to look up your
              suburb/town name and are immediately discarded.
            </p>
          </section>

          <section>
            <h3>Copyright &amp; Open-Source License</h3>
            <p>
              © 2026 CosmKiwi · <code>nz-weather v{APP_VERSION}</code>. Software licensed under the <strong>MIT License</strong>.
              <a href="https://github.com/CosmKiwi/nz-weather" target="_blank" rel="noopener noreferrer">Source on GitHub</a>
              ·
              <a href="https://cosmkiwi.github.io/nz-weather/" target="_blank" rel="noopener noreferrer">Documentation</a>
            </p>
          </section>
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .shell {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
  }

  .topbar {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 7px 14px;
    background: #0f172a;
    border-bottom: 1px solid #1e293b;
    font-size: 13px;
  }

  .brand {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .brand strong {
    white-space: nowrap;
  }

  .settings-toggle {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 30px;
    background: #1e293b;
    color: #cbd5e1;
    border: 1px solid #334155;
    border-radius: 7px;
    cursor: pointer;
    flex-shrink: 0;
  }

  .settings-toggle:hover,
  .settings-toggle.active {
    background: #2563eb;
    border-color: #60a5fa;
    color: #ffffff;
  }

  .settings-popover {
    position: absolute;
    top: calc(100% + 6px);
    right: 12px;
    z-index: 40;
    width: 210px;
    background: rgba(15, 23, 42, 0.96);
    backdrop-filter: blur(10px);
    border: 1px solid #334155;
    border-radius: 10px;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    font-size: 12.5px;
    color: #e2e8f0;
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.48);
  }

  .settings-title {
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: #94a3b8;
  }

  .settings-popover label {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
  }

  .settings-popover label.stride {
    justify-content: space-between;
  }

  .settings-sep {
    height: 1px;
    background: rgba(148, 163, 184, 0.18);
    margin: 2px 0;
  }

  .pill {
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 999px;
    background: #1e293b;
    color: #cbd5e1;
  }

  .pill.stale {
    background: #7f1d1d;
    color: #fecaca;
  }

  .stride input {
    width: 82px;
  }

  .stage {
    position: relative;
    flex: 1;
    min-height: 0;
  }

  .synoptic-canvas {
    width: 100%;
    height: 100%;
    display: block;
    cursor: crosshair;
    touch-action: none;
  }

  .synoptic-canvas.zoomed {
    cursor: grab;
  }

  .synoptic-canvas.panning {
    cursor: grabbing;
  }

  .zoom-controls {
    position: absolute;
    top: 12px;
    right: 12px;
    z-index: 10;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .zoom-btn {
    min-width: 30px;
    height: 30px;
    padding: 0 6px;
    background: rgba(15, 23, 42, 0.86);
    color: #e2e8f0;
    border: 1px solid rgba(148, 163, 184, 0.25);
    border-radius: 6px;
    font-size: 15px;
    font-weight: 700;
    line-height: 1;
    cursor: pointer;
    font-variant-numeric: tabular-nums;
  }

  .zoom-btn:hover:not(:disabled) {
    background: rgba(30, 41, 59, 0.96);
    border-color: rgba(148, 163, 184, 0.5);
  }

  .zoom-btn:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .zoom-reset {
    font-size: 10.5px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: #93c5fd;
  }

  .settings-subrow {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 2px 0 4px 18px;
  }

  .settings-sublabel {
    font-size: 11px;
    color: #94a3b8;
  }

  .settings-seg {
    display: inline-flex;
    width: fit-content;
  }

  .synoptic-canvas.station-hover {
    cursor: pointer;
  }

  .station-popover {
    position: absolute;
    z-index: 18;
    width: 212px;
    padding: 9px 11px;
    background: rgba(15, 23, 42, 0.94);
    border: 1px solid rgba(148, 163, 184, 0.3);
    border-radius: 9px;
    color: #f8fafc;
    box-shadow: 0 10px 26px rgba(2, 6, 23, 0.45);
    backdrop-filter: blur(8px);
    pointer-events: none;
  }

  .station-popover.interactive {
    pointer-events: auto;
  }

  .st-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    margin-bottom: 5px;
  }

  .st-title {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }

  .st-title strong {
    font-size: 13px;
    color: #f8fafc;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .st-code {
    font-size: 10px;
    font-weight: 700;
    color: #93c5fd;
    background: rgba(37, 99, 235, 0.22);
    border: 1px solid rgba(96, 165, 250, 0.3);
    border-radius: 4px;
    padding: 0 4px;
    letter-spacing: 0.03em;
  }

  .st-close {
    background: transparent;
    border: none;
    color: #94a3b8;
    font-size: 16px;
    line-height: 1;
    padding: 0 2px;
    cursor: pointer;
  }

  .st-close:hover {
    color: #ffffff;
  }

  .st-hero {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-bottom: 5px;
  }

  .st-icon {
    display: inline-flex;
    flex-shrink: 0;
  }

  .st-temp {
    font-size: 18px;
    font-weight: 700;
    color: #ffffff;
    font-variant-numeric: tabular-nums;
  }

  .st-cloud {
    font-size: 11px;
    color: #cbd5e1;
    margin-left: auto;
    font-variant-numeric: tabular-nums;
  }

  .st-metrics {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    font-size: 11px;
    color: #cbd5e1;
    font-variant-numeric: tabular-nums;
  }

  .st-hint {
    margin-top: 5px;
    font-size: 10px;
    color: #94a3b8;
  }

  .map-time-chip {
    position: absolute;
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 15;
  }

  .play-group {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .speed-btn {
    height: 36px;
    min-width: 34px;
    padding: 0 7px;
    border-radius: 6px;
    background: #1e293b;
    color: #cbd5e1;
    border: 1px solid #334155;
    font-size: 12px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }

  .speed-btn:hover {
    background: #334155;
    color: #ffffff;
  }

  .speed-btn.fast {
    background: rgba(37, 99, 235, 0.28);
    border-color: #60a5fa;
    color: #93c5fd;
  }

  .readout-head {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 6px;
  }

  .readout-wx-icon {
    flex-shrink: 0;
    display: inline-flex;
  }

  .readout-head-copy {
    flex: 1;
    min-width: 0;
  }

  .readout-temp-big {
    font-size: 17px;
    color: #ffffff;
    font-variant-numeric: tabular-nums;
  }

  .readout-sub {
    font-size: 11px;
    color: #94a3b8;
    display: flex;
    gap: 5px;
    flex-wrap: wrap;
    font-variant-numeric: tabular-nums;
  }

  .readout-summary {
    font-size: 11.5px;
    color: #cbd5e1;
    margin-bottom: 8px;
    line-height: 1.3;
  }

  .readout-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 8px;
    padding-top: 6px;
    border-top: 1px solid rgba(148, 163, 184, 0.16);
  }

  .readout-foot .disclaimer {
    margin-top: 0;
    padding-top: 0;
    border-top: none;
  }

  .readout-fc-btn {
    background: rgba(37, 99, 235, 0.22);
    color: #93c5fd;
    border: 1px solid rgba(59, 130, 246, 0.4);
    border-radius: 5px;
    padding: 3px 8px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .readout-fc-btn:hover {
    background: #2563eb;
    color: #ffffff;
  }

  .error-banner {
    position: absolute;
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 25;
    display: inline-flex;
    align-items: center;
    gap: 10px;
    background: #991b1b;
    color: #fff;
    padding: 8px 12px;
    border-radius: 6px;
    font-size: 13px;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
  }

  .error-retry-btn {
    background: rgba(255, 255, 255, 0.18);
    color: #ffffff;
    border: 1px solid rgba(255, 255, 255, 0.4);
    border-radius: 4px;
    padding: 3px 9px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    flex-shrink: 0;
  }

  .error-retry-btn:hover {
    background: rgba(255, 255, 255, 0.3);
  }

  .pin-panel {
    position: absolute;
    top: 12px;
    left: 12px;
    width: min(300px, calc(100vw - 24px));
    z-index: 10;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .pin-panel.collapsed {
    width: auto;
  }

  .panel-toggle {
    align-self: flex-start;
    background: rgba(15, 23, 42, 0.86);
    color: #e2e8f0;
    border: 1px solid rgba(148, 163, 184, 0.25);
    border-radius: 6px;
    padding: 4px 10px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }

  .panel-toggle:hover {
    background: rgba(30, 41, 59, 0.95);
  }

  .address-box {
    background: #ffffff;
    color: #0f172a;
    border-radius: 8px;
    box-shadow: 0 4px 16px rgba(15, 23, 42, 0.22);
    padding: 4px;
  }

  .readout {
    background: rgba(15, 23, 42, 0.88);
    backdrop-filter: blur(6px);
    color: #f8fafc;
    border-radius: 8px;
    padding: 10px 12px;
    font-size: 12px;
    box-shadow: 0 4px 16px rgba(15, 23, 42, 0.25);
  }

  .readout-title {
    font-weight: 600;
    margin-bottom: 6px;
    color: #fdba74;
  }

  .readout-grid {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
    margin-bottom: 6px;
  }

  .readout-grid .k {
    display: block;
    font-size: 10px;
    text-transform: uppercase;
    color: #94a3b8;
  }

  .disclaimer {
    font-size: 10px;
    line-height: 1.35;
    color: #94a3b8;
    border-top: 1px solid rgba(148, 163, 184, 0.2);
    padding-top: 6px;
  }

  .legend {
    position: absolute;
    bottom: 12px;
    left: 12px;
    display: flex;
    align-items: center;
    gap: 8px;
    background: rgba(255, 255, 255, 0.9);
    color: #0f172a;
    padding: 5px 10px;
    border-radius: 6px;
    font-size: 11px;
    box-shadow: 0 2px 8px rgba(15, 23, 42, 0.15);
  }

  .legend-title {
    font-weight: 700;
  }

  .swatch {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .swatch i {
    display: inline-block;
    width: 11px;
    height: 11px;
    border-radius: 2px;
    border: 1px solid rgba(15, 23, 42, 0.2);
  }

  .legend-unit,
  .swatch-short {
    display: none;
  }

  .telemetry {
    position: absolute;
    bottom: 12px;
    right: 12px;
    width: 330px;
    background: rgba(15, 23, 42, 0.85);
    color: #e2e8f0;
    padding: 6px 10px;
    border-radius: 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-variant-numeric: tabular-nums;
    font-size: 11px;
    line-height: 1.45;
    white-space: nowrap;
  }

  .bottom-chrome {
    background: #0f172a;
    border-top: 1px solid #1e293b;
  }

  .scrubber-bar {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 14px 6px;
  }

  .legal-bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    padding: 4px 14px 7px;
    font-size: 11px;
    color: #94a3b8;
    border-top: 1px solid rgba(30, 41, 59, 0.8);
  }

  .legal-bar a {
    color: #cbd5e1;
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .legal-brand {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .legal-bar a.gh-link {
    display: inline-flex;
    align-items: center;
    color: #94a3b8;
    text-decoration: none;
    margin: 0 1px;
  }

  .legal-bar a.gh-link:hover {
    color: #f8fafc;
  }

  .legal-bar .sep {
    color: #475569;
  }

  .legal-btn {
    margin-left: auto;
    background: transparent;
    color: #93c5fd;
    border: 1px solid rgba(147, 197, 253, 0.3);
    border-radius: 4px;
    padding: 2px 8px;
    font-size: 11px;
    cursor: pointer;
  }

  .legal-btn:hover {
    background: rgba(59, 130, 246, 0.15);
  }

  .modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 50;
    background: rgba(15, 23, 42, 0.68);
    backdrop-filter: blur(4px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }

  .modal-card {
    width: min(560px, 100%);
    max-height: 85vh;
    overflow-y: auto;
    background: #0f172a;
    color: #e2e8f0;
    border: 1px solid #334155;
    border-radius: 10px;
    box-shadow: 0 16px 48px rgba(0, 0, 0, 0.45);
  }

  .modal-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 12px 16px;
    border-bottom: 1px solid #1e293b;
  }

  .modal-header h2 {
    margin: 0;
    font-size: 15px;
    color: #f8fafc;
  }

  .modal-close {
    background: transparent;
    border: none;
    color: #94a3b8;
    font-size: 16px;
    cursor: pointer;
    padding: 2px 6px;
  }

  .modal-close:hover {
    color: #ffffff;
  }

  .modal-body {
    padding: 14px 16px 16px;
    font-size: 13px;
    line-height: 1.5;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .modal-body h3 {
    margin: 0 0 4px;
    font-size: 12px;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #93c5fd;
  }

  .modal-body p,
  .modal-body ul {
    margin: 0;
    color: #cbd5e1;
  }

  .modal-body ul {
    padding-left: 18px;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .modal-body a {
    color: #93c5fd;
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .modal-body code {
    font-size: 12px;
    background: #1e293b;
    padding: 1px 4px;
    border-radius: 3px;
  }

  .play-btn {
    background: #2563eb;
    color: #fff;
    border: none;
    border-radius: 6px;
    width: 40px;
    height: 40px;
    min-width: 40px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    flex-shrink: 0;
  }

  .play-btn:hover {
    background: #1d4ed8;
  }

  .scrubber-wrap {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
  }

  .slider-row {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding-bottom: 12px;
  }

  .tick-track {
    position: absolute;
    inset: 0 7px 0 7px;
    pointer-events: none;
  }

  .tick {
    position: absolute;
    top: 2px;
    transform: translateX(-50%);
    width: 1px;
    height: 16px;
    background: rgba(148, 163, 184, 0.35);
    border: none;
    padding: 0;
  }

  .tick.midnight {
    pointer-events: auto;
    cursor: pointer;
  }

  .tick.midnight:hover,
  .tick.snapped {
    background: #60a5fa;
    width: 2px;
  }

  .tick.now-tick {
    background: #22c55e;
    width: 2px;
    height: 18px;
  }

  .tick-lbl {
    position: absolute;
    top: 18px;
    left: 50%;
    transform: translateX(-50%);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 9.5px;
    color: #94a3b8;
    white-space: nowrap;
  }

  .tick.snapped .tick-lbl {
    color: #93c5fd;
    font-weight: 700;
  }

  .scrubber {
    position: relative;
    z-index: 2;
    width: 100%;
    margin: 0;
    accent-color: #3b82f6;
  }

  .scrubber.is-snapped {
    accent-color: #60a5fa;
    filter: drop-shadow(0 0 4px rgba(96, 165, 250, 0.7));
  }

  .snap-hint {
    position: absolute;
    bottom: calc(100% + 4px);
    transform: translateX(-50%);
    z-index: 20;
    background: #1d4ed8;
    color: #ffffff;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10.5px;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 4px;
    white-space: nowrap;
    pointer-events: none;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  }

  .stream-badge {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    padding: 2px 6px;
    border-radius: 4px;
    background: #1e293b;
    color: #93c5fd;
  }

  .seg-group {
    display: inline-flex;
    background: #1e293b;
    border: 1px solid #334155;
    border-radius: 6px;
    padding: 2px;
    gap: 2px;
  }

  .seg-btn {
    background: transparent;
    color: #94a3b8;
    border: none;
    border-radius: 4px;
    padding: 3px 8px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .seg-btn:hover {
    color: #e2e8f0;
  }

  .seg-btn.active {
    background: #2563eb;
    color: #ffffff;
  }

  .address-row {
    display: flex;
    align-items: stretch;
    gap: 6px;
  }

  .address-row .address-box {
    flex: 1;
    min-width: 0;
  }

  .pin-locate-btn {
    width: 36px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: rgba(15, 23, 42, 0.9);
    color: #e2e8f0;
    border: 1px solid rgba(148, 163, 184, 0.3);
    border-radius: 8px;
    cursor: pointer;
  }

  .pin-locate-btn:hover:not(:disabled) {
    background: #1e293b;
    border-color: #60a5fa;
  }

  .readout-title {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
  }

  .panel-toggle-row {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
  }

  .unpin-pill-btn {
    width: 24px;
    height: 24px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: rgba(15, 23, 42, 0.86);
    color: #94a3b8;
    border: 1px solid rgba(148, 163, 184, 0.25);
    border-radius: 6px;
    font-size: 14px;
    line-height: 1;
    cursor: pointer;
  }

  .unpin-pill-btn:hover {
    color: #f87171;
    border-color: rgba(248, 113, 113, 0.5);
  }

  .readout-place-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .readout-sub-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    margin-top: 2px;
  }

  .readout-actions {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .readout-act-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    height: 24px;
    padding: 0 7px;
    border-radius: 5px;
    border: 1px solid rgba(148, 163, 184, 0.3);
    background: rgba(30, 41, 59, 0.9);
    color: #cbd5e1;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .readout-act-btn:hover {
    background: #334155;
    border-color: #60a5fa;
    color: #ffffff;
  }

  .readout-act-btn.copied {
    background: rgba(22, 163, 74, 0.25);
    border-color: rgba(74, 222, 128, 0.55);
    color: #86efac;
  }

  .readout-act-btn.unpin {
    width: 24px;
    padding: 0;
  }

  .readout-act-btn.unpin:hover {
    background: rgba(248, 113, 113, 0.2);
    border-color: rgba(248, 113, 113, 0.55);
    color: #fca5a5;
  }

  .loc-pill-name {
    color: #fdba74;
    margin-right: 6px;
  }

  .loc-pill-vals {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10.5px;
    color: #cbd5e1;
    font-weight: 500;
  }

  .loc-pill-chev {
    margin-left: 5px;
    color: #94a3b8;
    font-size: 10px;
  }

  .mobile-only {
    display: none;
  }

  /* Mobile-first responsive layout (< 768px) */
  @media (max-width: 767px) {
    .topbar {
      position: relative;
      padding: 6px 10px;
      gap: 6px;
    }

    .brand {
      width: 100%;
      flex-wrap: wrap;
      gap: 6px;
    }

    .region-group {
      max-width: 100%;
      overflow-x: auto;
      scrollbar-width: none;
    }

    .region-group::-webkit-scrollbar {
      display: none;
    }

    .region-group.hide-mobile {
      display: none;
    }

    .model-pill {
      display: none;
    }

    .map-time-chip {
      top: 8px;
    }

    .pin-panel {
      top: 48px;
      left: 8px;
      width: min(320px, calc(100vw - 56px));
    }

    .pin-panel.collapsed {
      max-width: calc(100vw - 56px);
    }

    .panel-toggle {
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      padding: 5px 9px;
    }

    .zoom-controls {
      top: 48px;
      right: 8px;
    }

    .legend {
      bottom: 8px;
      left: 8px;
      right: 8px;
      gap: 5px;
      padding: 4px 7px;
      font-size: 9.5px;
      overflow-x: auto;
      scrollbar-width: none;
      white-space: nowrap;
      justify-content: space-between;
    }

    .legend::-webkit-scrollbar {
      display: none;
    }

    .legend-unit,
    .swatch-short {
      display: inline;
    }

    .swatch-full {
      display: none;
    }

    .swatch i {
      width: 8px;
      height: 8px;
    }

    .telemetry {
      bottom: 36px;
      right: 8px;
      left: 8px;
      width: auto;
      font-size: 10px;
      padding: 5px 8px;
    }

    .scrubber-bar {
      padding: 6px 10px 10px;
      gap: 8px;
    }

    .play-btn {
      width: 38px;
      height: 38px;
      min-width: 38px;
      padding: 0;
    }

    .desktop-only {
      display: none;
    }

    .mobile-only {
      display: inline;
    }

    .legal-bar {
      padding: 4px 10px;
      font-size: 10px;
      gap: 5px;
    }
  }

  .catchment-chip {
    position: absolute;
    top: 52px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 25;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    background: rgba(15, 23, 42, 0.9);
    border: 1px solid rgba(56, 189, 248, 0.5);
    color: #e0f2fe;
    padding: 4px 10px;
    border-radius: 999px;
    font-size: 0.76rem;
    backdrop-filter: blur(8px);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3);
  }

  .catchment-chip-close {
    border: none;
    background: transparent;
    color: #94a3b8;
    font-size: 0.95rem;
    line-height: 1;
    cursor: pointer;
    padding: 0 2px;
  }

  .catchment-chip-close:hover {
    color: #ffffff;
  }

  .basin-card-section {
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid rgba(56, 189, 248, 0.25);
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .basin-card-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .basin-card-tag {
    font-size: 0.68rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #7dd3fc;
  }

  .basin-card-clear {
    border: none;
    background: transparent;
    color: #94a3b8;
    font-size: 0.7rem;
    cursor: pointer;
    padding: 0 2px;
  }

  .basin-card-clear:hover {
    color: #f8fafc;
  }

  .basin-grid strong {
    font-size: 0.78rem;
    font-variant-numeric: tabular-nums;
  }

  .basin-card-note {
    font-size: 0.66rem;
    color: #94a3b8;
  }

  .basin-mini-spark {
    width: 100%;
    height: 32px;
    display: block;
    margin-top: 2px;
    background: rgba(2, 6, 23, 0.55);
    border-radius: 5px;
    border: 1px solid rgba(148, 163, 184, 0.16);
    cursor: pointer;
    touch-action: none;
  }

  .catchments-loading {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #0b1120;
    color: #94a3b8;
    font-size: 0.85rem;
  }

  @media (max-width: 520px) {
    .tick.tick-alt .tick-lbl {
      display: none;
    }
  }
</style>
