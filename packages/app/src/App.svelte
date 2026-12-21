<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { AddressComplete, type ResolvedAddress } from "@cosmkiwi/anz-address-svelte";
  import {
    detectRegionForCoordinate,
    windFromUV,
    type RegionSlug,
    type WeatherManifest,
  } from "@cosmkiwi/nz-weather";
  import ForecastView from "./components/ForecastView.svelte";
  import SpellBar from "./components/SpellBar.svelte";
  import TimeJump from "./components/TimeJump.svelte";
  import { RAIN_BAND_PALETTE } from "./map/layers.ts";
  import {
    clampViewport,
    createDefaultViewport,
    effectiveWindStride,
    panViewport,
    zoomViewportAt,
    type MapProjection,
    type ViewportState,
  } from "./map/projection.ts";
  import { renderSynopticCanvas } from "./map/renderer.ts";
  import {
    getNowHourFloat,
    nzWallClockToUtcMs,
    utcMsToNzParts,
    type ForecastWindow,
  } from "./time/parse-forecast-time.ts";
  import type { PointTimelineSample } from "./time/spells.ts";
  import type {
    IsolinePayload,
    PinSample,
    PressureCenter,
    RainBandPayload,
    WindBarbPayload,
    WorkerRequest,
    WorkerResponse,
    WorkerTelemetry,
  } from "./worker/protocol.ts";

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
    showTelemetry?: boolean;
    windStride?: number;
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
  const initialRegion: RegionSlug =
    savedPrefs.region === "nz" ||
    savedPrefs.region === "au-east" ||
    savedPrefs.region === "au-west" ||
    savedPrefs.region === "sw-pacific" ||
    savedPrefs.region === "oceania"
      ? savedPrefs.region
      : "oceania";

  let viewMode = $state<"forecast" | "map">(
    savedPrefs.viewMode === "forecast" || savedPrefs.viewMode === "map"
      ? savedPrefs.viewMode
      : initialMobile
        ? "forecast"
        : "map",
  );
  let activeRegion = $state<RegionSlug>(initialRegion);
  let locating = $state<boolean>(false);
  let locationError = $state<string | null>(null);
  let geoPrompted = $state<boolean>(savedPrefs.geoPrompted ?? false);

  let showRain = $state<boolean>(savedPrefs.showRain ?? true);
  let showIsobars = $state<boolean>(savedPrefs.showIsobars ?? true);
  let showWind = $state<boolean>(savedPrefs.showWind ?? true);
  let showPlaces = $state<boolean>(savedPrefs.showPlaces ?? true);
  let windStride = $state<number>(
    typeof savedPrefs.windStride === "number" && savedPrefs.windStride >= 3 && savedPrefs.windStride <= 8
      ? savedPrefs.windStride
      : initialMobile
        ? 7
        : 5,
  );
  let showTelemetry = $state<boolean>(savedPrefs.showTelemetry ?? !initialMobile);
  let pinPanelOpen = $state<boolean>(!initialMobile);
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
    savedPin ?? DEFAULT_REGION_PINS[initialRegion],
  );
  let pinSample = $state<PinSample | null>(null);
  let timelineSamples = $state<readonly PointTimelineSample[]>([]);

  let isolines = $state<IsolinePayload | null>(null);
  let rainBands = $state<RainBandPayload | null>(null);
  let windBarbs = $state<WindBarbPayload | null>(null);
  let centers = $state<readonly PressureCenter[]>([]);
  let telemetry = $state<WorkerTelemetry | null>(null);
  let drawMs = $state<number>(0);

  let canvasEl: HTMLCanvasElement | undefined = $state();
  let lastProjection: MapProjection | null = null;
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
  let nextReqId = 1;
  let workerBusy = false;
  let pendingCompute = false;
  let rafId = 0;
  let lastPlayTs = 0;
  let lastTelemetryUpdateTs = 0;
  let pausedByVisibility = false;
  const MANIFEST_REFRESH_MS = 15 * 60 * 1000;

  let minHour = $derived(loadedHours.length ? loadedHours[0]! : 0);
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
  let lastScrubRaw = 0;
  let lastScrubTs = 0;

  function handleScrubberInput(event: Event) {
    const raw = Number((event.currentTarget as HTMLInputElement).value);
    if (playing) stopPlay();

    const now = performance.now();
    const dtSec = lastScrubTs > 0 ? Math.max(0.008, (now - lastScrubTs) / 1000) : 1;
    const speedHoursPerSec = lastScrubTs > 0 ? Math.abs(raw - lastScrubRaw) / dtSec : 0;
    lastScrubRaw = raw;
    lastScrubTs = now;

    // Bypass magnetic detents during fast back-and-forth scrubbing (> 35 forecast hours/sec)
    if (speedHoursPerSec > 35) {
      hourFloat = raw;
      snappedTick = null;
      return;
    }

    // Gentle magnetic detent when scrubbing slowly near Now, NZ midnights, or NZ noons
    const snapRadius = Math.max(0.5, (maxHour - minHour) * 0.008);
    let best: ScrubberTick | null = null;
    let bestDist = snapRadius;
    for (const t of scrubberTicks) {
      const dist = Math.abs(raw - t.hour);
      if (dist <= bestDist) {
        bestDist = dist;
        best = t;
      }
    }

    if (best) {
      hourFloat = best.hour;
      snappedTick = best;
    } else {
      hourFloat = raw;
      snappedTick = null;
    }
  }

  let isStale = $derived.by(() => {
    if (!manifest) return false;
    return Date.now() > Date.parse(manifest.expiresAt);
  });

  let modelResLabel = $derived(
    `${(manifest?.source.resolutionDeg ?? 0.25).toFixed(2)}°`,
  );

  let validTimeLabel = $derived.by(() => {
    if (!manifest) return "—";
    const validMs = Date.parse(manifest.issuedAt) + hourFloat * 3600 * 1000;
    const dt = new Date(validMs);
    const nz = new Intl.DateTimeFormat("en-NZ", {
      timeZone: "Pacific/Auckland",
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZoneName: "short",
    }).format(dt);
    return `${nz} (+${hourFloat.toFixed(1)}h)`;
  });

  let nzScrubberDayBadge = $derived.by(() => {
    if (!manifest) return `+${hourFloat.toFixed(1)}h`;
    const validMs = Date.parse(manifest.issuedAt) + hourFloat * 3600 * 1000;
    const dayStr = new Intl.DateTimeFormat("en-NZ", {
      timeZone: "Pacific/Auckland",
      weekday: "short",
      day: "numeric",
    }).format(new Date(validMs));
    return `${dayStr} · +${hourFloat.toFixed(1)}h`;
  });

  let pinWind = $derived.by(() => {
    if (!pinSample || !Number.isFinite(pinSample.u10Ms) || !Number.isFinite(pinSample.v10Ms)) {
      return null;
    }
    return windFromUV(pinSample.u10Ms, pinSample.v10Ms);
  });

  function compassDir(deg: number): string {
    const dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
    return dirs[Math.round(deg / 22.5) % 16]!;
  }

  function requestTimelineSample() {
    if (!worker || !manifest || !pin || loadedHours.length < 2) return;
    worker.postMessage({
      type: "sampleTimeline",
      pin: { lon: pin.lon, lat: pin.lat },
    } satisfies WorkerRequest);
  }

  function requestCompute() {
    if (!worker || !manifest || loadedHours.length === 0) return;
    if (workerBusy) {
      pendingCompute = true;
      return;
    }
    workerBusy = true;
    pendingCompute = false;
    const req: WorkerRequest = {
      type: "compute",
      requestId: nextReqId++,
      hourFloat,
      showIsobars,
      showRain,
      showWind,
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
    const res = renderSynopticCanvas(canvasEl, {
      grid: manifest.grid,
      viewport: vp,
      isolines,
      rainBands,
      windBarbs,
      centers,
      showPlaces,
      pin,
    });
    drawMs = res.drawMs;
    lastProjection = res.projection;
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
    const displayLon = lon > 180 ? `${(360 - lon).toFixed(2)}°W` : `${lon.toFixed(2)}°E`;
    pin = { lon, lat, label: `${Math.abs(lat).toFixed(2)}°S, ${displayLon}` };
    requestCompute();
    requestTimelineSample();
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
    if (!canvasEl || !manifest || !activePointers.has(event.pointerId)) return;
    const rect = canvasEl.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const prev = activePointers.get(event.pointerId)!;
    activePointers.set(event.pointerId, { x, y });

    if (activePointers.size === 2) {
      const vp = ensureViewport();
      if (!vp || pinchStartDist < 1) return;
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
        pinAtCanvasPoint(pt.x, pt.y);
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

  async function fetchRegionManifest(regionSlug: RegionSlug): Promise<WeatherManifest> {
    let res = await fetch(`${dataBase}/${regionSlug}/manifest.json`, { cache: "no-cache" });
    if (!res.ok && regionSlug === "nz") {
      res = await fetch(`${dataBase}/manifest.json`, { cache: "no-cache" });
    }
    if (!res.ok) {
      throw new Error(
        `Could not load ${regionSlug.toUpperCase()} forecast manifest (HTTP ${res.status}).`,
      );
    }
    return (await res.json()) as WeatherManifest;
  }

  function frameUrlForRegion(regionSlug: RegionSlug, relPath: string): string {
    return regionSlug === "nz" ? `${dataBase}/${relPath}` : `${dataBase}/${regionSlug}/${relPath}`;
  }

  async function switchRegion(nextRegion: RegionSlug, keepCurrentPin = false) {
    if (playing) stopPlay();
    activeRegion = nextRegion;
    errorMsg = null;
    if (!keepCurrentPin) {
      pin = DEFAULT_REGION_PINS[nextRegion];
    }
    viewport = null;
    loadedHours = [];
    timelineSamples = [];
    pinSample = null;
    isolines = null;
    rainBands = null;
    windBarbs = null;
    centers = [];
    try {
      const m = await fetchRegionManifest(nextRegion);
      manifest = m;
      if (m.frames.length > 0) {
        const lastH = m.frames[m.frames.length - 1]!.hour;
        hourFloat = getNowHourFloat({
          issuedAtMs: Date.parse(m.issuedAt),
          minHour: m.frames[0]!.hour,
          maxHour: Math.min(48, lastH),
          totalMaxHour: lastH,
        });
      }
      worker?.postMessage({ type: "init", manifest: m } satisfies WorkerRequest);
      redrawCanvas();
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
    }
  }

  function handleAddressSelect(addr: ResolvedAddress) {
    if (typeof addr.lat !== "number" || typeof addr.lon !== "number") return;
    locationError = null;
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
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        void (async () => {
          try {
            const { latitude: lat, longitude: lon } = pos.coords;
            const detected = detectRegionForCoordinate(lon, lat);
            if (!detected) {
              if (!silent) {
                locationError = `Location (${lat.toFixed(2)}, ${lon.toFixed(2)}) is outside Oceania coverage.`;
              }
              return;
            }
            let label = `${Math.abs(lat).toFixed(2)}°S, ${(lon < 0 ? 360 + lon : lon).toFixed(2)}°E`;
            try {
              const rev = await fetch(
                `https://cosm.kiwi/nz-address/api/reverse?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`,
              );
              if (rev.ok) {
                const j = (await rev.json()) as {
                  fullAddress?: string;
                  suburb?: string;
                  townCity?: string;
                  address?: { fullAddress?: string; suburb?: string; townCity?: string };
                };
                const addr = j.address ?? j;
                label =
                  addr.suburb ||
                  addr.townCity ||
                  (addr.fullAddress ? addr.fullAddress.split(",")[0] : label) ||
                  label;
              }
            } catch {
              // Fall back cleanly to formatted coordinates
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
    // Smooth 60 FPS continuous playback (~3 forecast hours/sec)
    let next = hourFloat + dtSec * 3.0;
    if (next > maxHour) next = minHour;
    hourFloat = next;
    rafId = requestAnimationFrame(tickPlay);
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
    // React to layer/stride/slider changes (adaptiveWindStride only steps at discrete zoom thresholds)
    void showRain;
    void showIsobars;
    void showWind;
    void adaptiveWindStride;
    void hourFloat;
    requestCompute();
  });

  $effect(() => {
    void showPlaces;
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
          showTelemetry,
          windStride,
          viewMode,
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

  onMount(async () => {
    const onResize = () => redrawCanvas();
    const onVisibilityChange = () => {
      if (document.hidden) {
        if (playing) {
          pausedByVisibility = true;
          stopPlay();
        }
      } else if (pausedByVisibility) {
        pausedByVisibility = false;
        playing = true;
        lastPlayTs = 0;
        rafId = requestAnimationFrame(tickPlay);
      }
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("visibilitychange", onVisibilityChange);
    // Paint the NZ basemap immediately so the canvas is never blank while frames load
    redrawCanvas();

    let refreshTimer: ReturnType<typeof setInterval> | null = null;

    try {
      let m: WeatherManifest;
      try {
        m = await fetchRegionManifest(activeRegion);
      } catch (primaryErr) {
        if (activeRegion !== "nz") {
          activeRegion = "nz";
          pin = DEFAULT_REGION_PINS.nz;
          m = await fetchRegionManifest("nz");
        } else {
          throw primaryErr;
        }
      }
      manifest = m;
      redrawCanvas();
      if (m.frames.length > 0) {
        const lastH = m.frames[m.frames.length - 1]!.hour;
        hourFloat = getNowHourFloat({
          issuedAtMs: Date.parse(m.issuedAt),
          minHour: m.frames[0]!.hour,
          maxHour: Math.min(48, lastH),
          totalMaxHour: lastH,
        });
      }

      const streamFramesForManifest = async (targetManifest: WeatherManifest, regionSlug: RegionSlug) => {
        const wave1 = targetManifest.frames.filter((f) => f.hour <= 48);
        const wave2 = targetManifest.frames.filter((f) => f.hour > 48);

        const fetchBatch = async (
          list: typeof targetManifest.frames,
          concurrency: number,
        ) => {
          let idx = 0;
          const runWorker = async () => {
            while (idx < list.length) {
              if (manifest?.runId !== targetManifest.runId || manifest?.region !== targetManifest.region) {
                return;
              }
              const f = list[idx++]!;
              const r = await fetch(frameUrlForRegion(regionSlug, f.path));
              if (!r.ok) continue;
              const buf = await r.arrayBuffer();
              worker?.postMessage(
                { type: "loadFrame", hour: f.hour, buffer: buf } satisfies WorkerRequest,
                [buf],
              );
            }
          };
          await Promise.all(
            Array.from({ length: Math.min(concurrency, list.length) }, () => runWorker()),
          );
        };

        await fetchBatch(wave1, 4);
        requestTimelineSample();
        await fetchBatch(wave2, 4);
        requestTimelineSample();
      };

      worker = new Worker(new URL("./worker/spatial.worker.ts", import.meta.url), {
        type: "module",
      });

      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const msg = event.data;
        if (msg.type === "ready") {
          spatialVersion = msg.spatialCoreVersion;
          if (manifest) {
            void streamFramesForManifest(manifest, activeRegion);
          }
        } else if (msg.type === "frameLoaded") {
          loadedHours = [...loadedHours, msg.hour].sort((a, b) => a - b);
          if (loadedHours.length === 1 || msg.hour === 6) {
            requestCompute();
          }
          if (manifest && loadedHours.length === manifest.frames.length) {
            requestTimelineSample();
          }
        } else if (msg.type === "timelineSampled") {
          timelineSamples = msg.samples;
        } else if (msg.type === "computed") {
          workerBusy = false;
          isolines = msg.isolines;
          rainBands = msg.rainBands;
          windBarbs = msg.windBarbs;
          centers = msg.centers;
          pinSample = msg.pinSample;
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
          workerBusy = false;
          errorMsg = msg.message;
        }
      };

      worker.postMessage({ type: "init", manifest: m } satisfies WorkerRequest);

      // Gently request browser location once on first visit (when no pin is saved yet)
      if (!savedPin && !geoPrompted) {
        handleMyLocation(true);
      }

      // Periodic background manifest check (15 min) so unattended kiosk tabs pick up new GFS runs
      refreshTimer = setInterval(() => {
        if (document.hidden || !manifest || !worker) return;
        void (async () => {
          try {
            const nextM = await fetchRegionManifest(activeRegion);
            if (
              nextM.runId !== manifest?.runId ||
              nextM.frames.length > (manifest?.frames.length ?? 0)
            ) {
              manifest = nextM;
              loadedHours = [];
              worker?.postMessage({ type: "init", manifest: nextM } satisfies WorkerRequest);
            }
          } catch {
            // Keep current run on transient network errors
          }
        })();
      }, MANIFEST_REFRESH_MS);
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
    }

    return () => {
      if (refreshTimer) clearInterval(refreshTimer);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", handleKeyDown);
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
          onclick={() => (viewMode = "forecast")}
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
          <span class="pill stale">Stale (&gt;12h)</span>
        {/if}
      {/if}
      {#if viewMode === "map"}
        <button
          type="button"
          class="layers-toggle"
          class:active={layersOpen}
          onclick={() => (layersOpen = !layersOpen)}
          aria-expanded={layersOpen}
        >
          Layers
        </button>
      {/if}
    </div>

    {#if viewMode === "map"}
      <TimeJump
        {validTimeLabel}
        {hourFloat}
        window={forecastWindow}
        bind:open={timeJumpOpen}
        onJump={handleTimeJump}
      />

      <div class="controls" class:open={layersOpen}>
        <label><input type="checkbox" bind:checked={showRain} /> 6h Rain</label>
        <label><input type="checkbox" bind:checked={showIsobars} /> Isobars</label>
        <label><input type="checkbox" bind:checked={showWind} /> Barbs</label>
        <label><input type="checkbox" bind:checked={showPlaces} /> Places</label>
        <label class="stride">
          Stride
          <input type="range" min="3" max="8" step="1" bind:value={windStride} />
        </label>
        <label><input type="checkbox" bind:checked={showTelemetry} /> Perf</label>
      </div>
    {/if}
  </header>

  {#if viewMode === "forecast"}
    <ForecastView
      pinLabel={pin?.label ?? DEFAULT_REGION_PINS[activeRegion].label}
      {pinSample}
      samples={timelineSamples}
      issuedAtMs={manifest ? Date.parse(manifest.issuedAt) : Date.now()}
      {minHour}
      {maxHour}
      {hourFloat}
      {modelResLabel}
      region={activeRegion}
      {locating}
      {locationError}
      onSelectAddress={handleAddressSelect}
      onMyLocation={handleMyLocation}
      onViewOnMap={handleViewOnMap}
    />
  {:else}
  <main class="stage">
    {#if errorMsg}
      <div class="error-banner">{errorMsg}</div>
    {/if}

    <canvas
      bind:this={canvasEl}
      class="synoptic-canvas"
      class:panning={isPanning}
      class:zoomed={zoomLevel > 1}
      onpointerdown={handlePointerDown}
      onpointermove={handlePointerMove}
      onpointerup={handlePointerUp}
      onpointercancel={handlePointerUp}
      onwheel={handleWheel}
      ondblclick={handleDblClick}
    ></canvas>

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
      <button
        class="panel-toggle"
        onclick={() => (pinPanelOpen = !pinPanelOpen)}
        aria-expanded={pinPanelOpen}
        title={pinPanelOpen ? "Hide location panel" : "Tap to search NZ address or view details"}
      >
        {#if pinPanelOpen}
          ← Map
        {:else if pin && pinSample}
          <span class="loc-pill-name">{pin.label}</span>
          <span class="loc-pill-vals">
            {#if Number.isFinite(pinSample.tmp2mC)}{Math.round(pinSample.tmp2mC)}°C · {/if}{pinSample.prmslHpa.toFixed(0)} hPa ·
            {#if pinWind}{pinWind.speedKnots.toFixed(0)}kt {compassDir(pinWind.fromDeg)}{:else}—{/if} ·
            {pinSample.rain6HrMm.toFixed(1)}mm
          </span>
          <span class="loc-pill-chev" aria-hidden="true">▾</span>
        {:else if pin}
          Pin: {pin.label} <span class="loc-pill-chev" aria-hidden="true">▾</span>
        {:else}
          Pin Address <span class="loc-pill-chev" aria-hidden="true">▾</span>
        {/if}
      </button>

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
            <div class="readout-title">
              <span>{pin.label}</span>
              {#if Number.isFinite(pinSample.tmp2mC)}
                <span class="readout-temp">{pinSample.tmp2mC.toFixed(1)}°C{#if Number.isFinite(pinSample.tcdcPct)} · {Math.round(pinSample.tcdcPct)}% cloud{/if}</span>
              {/if}
            </div>
            <div class="readout-grid">
              <div>
                <span class="k">MSLP</span>
                <strong>{pinSample.prmslHpa.toFixed(1)} hPa</strong>
              </div>
              <div>
                <span class="k">Wind</span>
                <strong>
                  {#if pinWind}
                    {pinWind.speedKnots.toFixed(0)} kt {compassDir(pinWind.fromDeg)}
                  {:else}
                    —
                  {/if}
                </strong>
              </div>
              <div>
                <span class="k">6h Rain</span>
                <strong>{pinSample.rain6HrMm.toFixed(1)} mm</strong>
              </div>
            </div>
            <div class="disclaimer">
              Interpolated {modelResLabel} GFS model grid — not terrain-adjusted or station observations.
              Addresses: LINZ (CC BY 4.0) &amp; G-NAF.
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
            class="scrubber"
            class:is-snapped={snappedTick !== null}
            type="range"
            min={minHour}
            max={maxHour}
            step="0.1"
            value={hourFloat}
            oninput={handleScrubberInput}
            onpointerup={() => {
              snappedTick = null;
              lastScrubTs = 0;
            }}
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
      <span class="hour-badge">{nzScrubberDayBadge}</span>
    </div>
    {/if}

    <div class="legal-bar">
      <span>
        © 2026 <a href="https://github.com/CosmKiwi/nz-weather" target="_blank" rel="noopener noreferrer">CosmKiwi</a> (MIT)
      </span>
      <span class="sep desktop-only">·</span>
      <span class="desktop-only">Weather: NOAA/NCEP GFS {modelResLabel} (Public Domain) — model grid estimate, not official warnings</span>
      <span class="sep desktop-only">·</span>
      <span class="desktop-only">Addresses: LINZ (CC BY 4.0) &amp; G-NAF</span>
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
                <strong>Basemap Coastline &amp; Place Labels:</strong> Made with
                <a href="https://www.naturalearthdata.com/" target="_blank" rel="noopener noreferrer">Natural Earth</a>
                1:10m Land &amp; Populated Places (Public Domain), simplified offline with <code>cosmkiwi-spatial-core</code>.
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
              © 2026 CosmKiwi. Software licensed under the <strong>MIT License</strong>.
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
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 14px;
    background: #0f172a;
    border-bottom: 1px solid #1e293b;
    font-size: 13px;
    flex-wrap: wrap;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .brand strong {
    white-space: nowrap;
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

  .controls {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 12px;
    color: #cbd5e1;
  }

  .controls label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
  }

  .stride input {
    width: 56px;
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

  .error-banner {
    position: absolute;
    top: 12px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 20;
    background: #991b1b;
    color: #fff;
    padding: 8px 14px;
    border-radius: 6px;
    font-size: 13px;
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

  .hour-badge {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 13px;
    min-width: 96px;
    text-align: right;
    color: #cbd5e1;
  }

  .layers-toggle {
    display: none;
    margin-left: auto;
    background: #1e293b;
    color: #e2e8f0;
    border: 1px solid #334155;
    border-radius: 6px;
    padding: 3px 9px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }

  .layers-toggle.active {
    background: #1d4ed8;
    border-color: #3b82f6;
    color: #ffffff;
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

  .readout-temp {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11.5px;
    color: #facc15;
    font-weight: 600;
    white-space: nowrap;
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

    .layers-toggle {
      display: inline-flex;
      align-items: center;
    }

    .controls {
      display: none;
    }

    .controls.open {
      display: flex;
      flex-wrap: wrap;
      position: absolute;
      top: 100%;
      right: 10px;
      left: 10px;
      z-index: 30;
      background: rgba(15, 23, 42, 0.96);
      backdrop-filter: blur(8px);
      border: 1px solid #334155;
      border-radius: 8px;
      padding: 10px 12px;
      gap: 10px 14px;
      box-shadow: 0 10px 24px rgba(0, 0, 0, 0.45);
    }

    .pin-panel {
      top: 8px;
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
      top: 8px;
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

  @media (max-width: 520px) {
    .hour-badge {
      display: none;
    }

    .tick.tick-alt .tick-lbl {
      display: none;
    }
  }
</style>
