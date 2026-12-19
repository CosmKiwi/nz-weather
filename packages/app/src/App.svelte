<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { AddressComplete } from "@cosmkiwi/anz-address-svelte";
  import type { ResolvedAddress } from "@cosmkiwi/anz-address";
  import { windFromUV, type WeatherManifest } from "@cosmkiwi/nz-weather";
  import { RAIN_BAND_PALETTE } from "./map/layers.ts";
  import type { MapProjection } from "./map/projection.ts";
  import { renderSynopticCanvas } from "./map/renderer.ts";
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

  let showRain = $state<boolean>(true);
  let showIsobars = $state<boolean>(true);
  let showWind = $state<boolean>(true);
  let windStride = $state<number>(5);
  let showTelemetry = $state<boolean>(true);
  let pinPanelOpen = $state<boolean>(true);

  let pin = $state<{ lon: number; lat: number; label: string } | null>({
    lon: 174.7762,
    lat: -41.2865,
    label: "Wellington",
  });
  let pinSample = $state<PinSample | null>(null);

  let isolines = $state<IsolinePayload | null>(null);
  let rainBands = $state<RainBandPayload | null>(null);
  let windBarbs = $state<WindBarbPayload | null>(null);
  let centers = $state<readonly PressureCenter[]>([]);
  let telemetry = $state<WorkerTelemetry | null>(null);
  let drawMs = $state<number>(0);

  let canvasEl: HTMLCanvasElement | undefined = $state();
  let lastProjection: MapProjection | null = null;

  let worker: Worker | null = null;
  let nextReqId = 1;
  let workerBusy = false;
  let pendingCompute = false;
  let rafId = 0;
  let lastPlayTs = 0;

  let minHour = $derived(loadedHours.length ? loadedHours[0]! : 0);
  let maxHour = $derived(loadedHours.length ? loadedHours[loadedHours.length - 1]! : 24);
  let totalExpectedFrames = $derived(manifest?.frames.length ?? 0);
  let isStreaming = $derived(
    totalExpectedFrames > 0 && loadedHours.length < totalExpectedFrames,
  );

  let isStale = $derived.by(() => {
    if (!manifest) return false;
    return Date.now() > Date.parse(manifest.expiresAt);
  });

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
    return `${nz} (f${hourFloat.toFixed(1).padStart(4, "0")}h)`;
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
      windStride,
      pin: pin ? { lon: pin.lon, lat: pin.lat } : null,
    };
    worker.postMessage(req);
  }

  function redrawCanvas() {
    if (!canvasEl || !manifest) return;
    const res = renderSynopticCanvas(canvasEl, {
      grid: manifest.grid,
      isolines,
      rainBands,
      windBarbs,
      centers,
      pin,
    });
    drawMs = res.drawMs;
    lastProjection = res.projection;
  }

  function handleCanvasClick(event: MouseEvent) {
    if (!canvasEl || !lastProjection) return;
    const rect = canvasEl.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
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
  }

  function handleAddressSelect(addr: ResolvedAddress) {
    if (typeof addr.lat !== "number" || typeof addr.lon !== "number") return;
    pin = {
      lon: addr.lon,
      lat: addr.lat,
      label: addr.fullAddress.split(",")[0] ?? addr.fullAddress,
    };
    requestCompute();
  }

  function tickPlay(ts: number) {
    if (!playing) return;
    if (lastPlayTs === 0) lastPlayTs = ts;
    const dtSec = (ts - lastPlayTs) / 1000;
    lastPlayTs = ts;
    // Scrub at ~3 forecast hours per second for smooth 60 FPS demonstration
    // ($effect reacts to hourFloat and drives requestCompute() once per tick)
    let next = hourFloat + dtSec * 3.0;
    if (next > maxHour) next = minHour;
    hourFloat = next;
    rafId = requestAnimationFrame(tickPlay);
  }

  function togglePlay() {
    playing = !playing;
    if (playing) {
      lastPlayTs = 0;
      rafId = requestAnimationFrame(tickPlay);
    } else if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  $effect(() => {
    // React to layer/stride/slider changes
    void showRain;
    void showIsobars;
    void showWind;
    void windStride;
    void hourFloat;
    requestCompute();
  });

  function handleKeyDown(event: KeyboardEvent) {
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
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
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", handleKeyDown);

    try {
      const dataBase = (import.meta.env.VITE_DATA_BASE_URL as string | undefined)?.replace(/\/+$/, "") || "/data";
      const res = await fetch(`${dataBase}/manifest.json`);
      if (!res.ok) {
        throw new Error(
          `Could not load ${dataBase}/manifest.json (HTTP ${res.status}). Run "bun run pack:run" first.`,
        );
      }
      const m = (await res.json()) as WeatherManifest;
      manifest = m;

      worker = new Worker(new URL("./worker/spatial.worker.ts", import.meta.url), {
        type: "module",
      });

      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const msg = event.data;
        if (msg.type === "ready") {
          spatialVersion = msg.spatialCoreVersion;
          // Progressive 2-wave streaming:
          // Wave 1 (f000..f048) loads first for instant 48-hr interactivity,
          // Wave 2 (f051..f240) streams in background with bounded concurrency.
          void (async () => {
            const wave1 = m.frames.filter((f) => f.hour <= 48);
            const wave2 = m.frames.filter((f) => f.hour > 48);

            const fetchBatch = async (
              list: typeof m.frames,
              concurrency: number,
            ) => {
              let idx = 0;
              const runWorker = async () => {
                while (idx < list.length) {
                  const f = list[idx++]!;
                  const r = await fetch(`${dataBase}/${f.path}`);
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
            await fetchBatch(wave2, 4);
          })();
        } else if (msg.type === "frameLoaded") {
          loadedHours = [...loadedHours, msg.hour].sort((a, b) => a - b);
          if (loadedHours.length === 1 || msg.hour === 6) {
            requestCompute();
          }
        } else if (msg.type === "computed") {
          workerBusy = false;
          isolines = msg.isolines;
          rainBands = msg.rainBands;
          windBarbs = msg.windBarbs;
          centers = msg.centers;
          pinSample = msg.pinSample;
          telemetry = msg.telemetry;
          redrawCanvas();
          if (pendingCompute) {
            requestCompute();
          }
        } else if (msg.type === "error") {
          workerBusy = false;
          errorMsg = msg.message;
        }
      };

      worker.postMessage({ type: "init", manifest: m } satisfies WorkerRequest);
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : String(err);
    }

    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", handleKeyDown);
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
      {#if manifest}
        <span class="pill">{manifest.source.model} · {manifest.runId}</span>
        <span class="pill" class:stale={isStale}>
          {isStale ? "Stale run (>12h)" : "Fresh run"}
        </span>
      {/if}
    </div>

    <div class="valid-time">{validTimeLabel}</div>

    <div class="controls">
      <label><input type="checkbox" bind:checked={showRain} /> 6h Rain</label>
      <label><input type="checkbox" bind:checked={showIsobars} /> Isobars</label>
      <label><input type="checkbox" bind:checked={showWind} /> Barbs</label>
      <label class="stride">
        Stride
        <input type="range" min="3" max="8" step="1" bind:value={windStride} />
      </label>
      <label><input type="checkbox" bind:checked={showTelemetry} /> Perf</label>
    </div>
  </header>

  <main class="stage">
    {#if errorMsg}
      <div class="error-banner">{errorMsg}</div>
    {/if}

    <canvas bind:this={canvasEl} class="synoptic-canvas" onclick={handleCanvasClick}></canvas>

    <aside class="pin-panel" class:collapsed={!pinPanelOpen}>
      <button
        class="panel-toggle"
        onclick={() => (pinPanelOpen = !pinPanelOpen)}
        aria-expanded={pinPanelOpen}
      >
        {pinPanelOpen ? "Hide Pin" : pin ? `Pin: ${pin.label}` : "Pin Address"}
      </button>

      {#if pinPanelOpen}
        <div class="address-box">
          <AddressComplete
            country="nz"
            mode="local"
            placeholder="Pin any NZ address…"
            onSelect={handleAddressSelect}
          />
        </div>

        {#if pin && pinSample}
          <div class="readout">
            <div class="readout-title">{pin.label}</div>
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
              Interpolated 0.25° GFS model grid (~21×28 km at 41°S) — not terrain-adjusted or station observations.
              Addresses: LINZ Data Service (CC BY 4.0).
            </div>
          </div>
        {/if}
      {/if}
    </aside>

    <div class="legend">
      <span class="legend-title">6h Rain</span>
      {#each RAIN_BAND_PALETTE as band}
        <span class="swatch">
          <i style:background={band.color}></i>{band.label}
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

  <footer class="scrubber-bar">
    <button class="play-btn" onclick={togglePlay}>
      {playing ? "Pause" : "Play"}
    </button>
    <input
      class="scrubber"
      type="range"
      min={minHour}
      max={maxHour}
      step="0.1"
      bind:value={hourFloat}
    />
    {#if isStreaming}
      <span class="stream-badge">{loadedHours.length}/{totalExpectedFrames}</span>
    {/if}
    <span class="hour-badge">D{Math.floor(hourFloat / 24) + 1} · +{hourFloat.toFixed(1)}h</span>
  </footer>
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

  .valid-time {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-weight: 600;
    color: #e2e8f0;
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

  .telemetry {
    position: absolute;
    bottom: 12px;
    right: 12px;
    background: rgba(15, 23, 42, 0.85);
    color: #e2e8f0;
    padding: 6px 10px;
    border-radius: 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    line-height: 1.45;
  }

  .scrubber-bar {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 14px;
    background: #0f172a;
    border-top: 1px solid #1e293b;
  }

  .play-btn {
    background: #2563eb;
    color: #fff;
    border: none;
    border-radius: 6px;
    padding: 6px 14px;
    font-weight: 600;
    cursor: pointer;
    min-width: 68px;
  }

  .play-btn:hover {
    background: #1d4ed8;
  }

  .scrubber {
    flex: 1;
    accent-color: #3b82f6;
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
</style>
