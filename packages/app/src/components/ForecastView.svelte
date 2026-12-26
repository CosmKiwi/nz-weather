<script lang="ts">
  import { AddressComplete, type ResolvedAddress } from "@cosmkiwi/anz-address-svelte";
  import { windFromUV, type RegionSlug } from "@cosmkiwi/nz-weather";
  import {
    buildDailyForecastCards,
    compassFromDeg,
    describeWindKmh,
    findNowSample,
    interpolateHourlyTemp,
    pickWeatherIcon,
    type HourlyTempPoint,
    type WeatherIconKind,
  } from "../time/forecast-cards.ts";
  import type { PointTimelineSample } from "../time/spells.ts";
  import { timezoneForPin } from "../time/share-url.ts";
  import type { PinSample } from "../worker/protocol.ts";

  interface Props {
    pinLabel: string;
    pinLat: number;
    pinLon: number;
    pinSample: PinSample | null;
    samples: readonly PointTimelineSample[];
    issuedAtMs: number;
    hourFloat: number;
    modelResLabel: string;
    region: RegionSlug;
    locating: boolean;
    locationError: string | null;
    shareCopied: boolean;
    onSelectAddress: (addr: ResolvedAddress) => void;
    onMyLocation: () => void;
    onViewOnMap: (targetHour: number) => void;
    onShareLink: (targetHour?: number, targetView?: "forecast" | "map") => void;
  }

  let {
    pinLabel,
    pinLat,
    pinLon,
    pinSample,
    samples,
    issuedAtMs,
    hourFloat,
    modelResLabel,
    region,
    locating,
    locationError,
    shareCopied,
    onSelectAddress,
    onMyLocation,
    onViewOnMap,
    onShareLink,
  }: Props = $props();

  const userTimeZone =
    typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "Pacific/Auckland";

  let dualTimeLabel = $derived.by(() => {
    const pinTz = timezoneForPin({ lon: pinLon, lat: pinLat }, region);
    const now = new Date();
    const fmt = (tz: string) =>
      new Intl.DateTimeFormat("en-NZ", {
        timeZone: tz,
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
        timeZoneName: "short",
      }).format(now);
    const pinStr = fmt(pinTz);
    const userStr = fmt(userTimeZone);
    return pinStr === userStr ? null : `${pinStr} · Your time ${userStr}`;
  });

  let cards = $derived(buildDailyForecastCards(samples, issuedAtMs, region, Date.now(), pinLat, pinLon));
  let activeCardIdx = $state<number>(0);
  let trackEl: HTMLDivElement | undefined = $state();
  let copiedKey = $state<string | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | null = null;

  function triggerShare(key: string, targetHour?: number, targetView?: "forecast" | "map") {
    onShareLink(targetHour, targetView);
    copiedKey = key;
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copiedKey = null;
    }, 1500);
  }

  // High-contrast 5°C meteorological ramp so everyday NZ/AU/Pacific swings pop at a glance:
  // <=0°C indigo -> 5°C blue -> 10°C cyan -> 15°C green -> 20°C gold -> 25°C orange -> >=31°C red
  const TEMP_COLOR_STOPS: readonly [number, number, number, number][] = [
    [0, 99, 102, 241],   // frost indigo (#6366f1)
    [5, 37, 99, 235],    // cold blue (#2563eb)
    [10, 6, 182, 212],   // crisp cyan (#06b6d4)
    [15, 34, 197, 94],   // mild green (#22c55e)
    [20, 250, 204, 21],  // warm gold (#facc15)
    [25, 249, 115, 22],  // hot orange (#f97316)
    [31, 220, 38, 38],   // scorching red (#dc2626)
  ];

  function tempToRgb(c: number): string {
    if (c <= TEMP_COLOR_STOPS[0]![0]) {
      const [, r, g, b] = TEMP_COLOR_STOPS[0]!;
      return `rgb(${r}, ${g}, ${b})`;
    }
    const last = TEMP_COLOR_STOPS[TEMP_COLOR_STOPS.length - 1]!;
    if (c >= last[0]) {
      return `rgb(${last[1]}, ${last[2]}, ${last[3]})`;
    }
    for (let i = 0; i < TEMP_COLOR_STOPS.length - 1; i++) {
      const a = TEMP_COLOR_STOPS[i]!;
      const b = TEMP_COLOR_STOPS[i + 1]!;
      if (c >= a[0] && c <= b[0]) {
        const t = (c - a[0]) / (b[0] - a[0]);
        const r = Math.round(a[1] + (b[1] - a[1]) * t);
        const g = Math.round(a[2] + (b[2] - a[2]) * t);
        const bl = Math.round(a[3] + (b[3] - a[3]) * t);
        return `rgb(${r}, ${g}, ${bl})`;
      }
    }
    return "rgb(74, 222, 128)";
  }

  function tempBarStyle(points: readonly HourlyTempPoint[]): string {
    if (points.length === 0) return "";
    if (points.length === 1) {
      return `background: ${tempToRgb(points[0]!.tempC)};`;
    }
    const stops = points.map((pt) => {
      const pct = Math.max(0, Math.min(100, (pt.hourOfDay / 24) * 100));
      return `${tempToRgb(pt.tempC)} ${pct.toFixed(1)}%`;
    });
    return `background: linear-gradient(90deg, ${stops.join(", ")});`;
  }

  let hoveredBar = $state<{
    dateKey: string;
    pct: number;
    timeLabel: string;
    tempLabel: string;
  } | null>(null);
  let activeWindTip = $state<string | null>(null);

  function formatHourOfDay(h: number): string {
    const clamped = Math.max(0, Math.min(23.99, h));
    const totalMins = Math.round((clamped * 60) / 15) * 15;
    const hh = Math.floor(totalMins / 60) % 24;
    const mm = totalMins % 60;
    return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  }

  function updateBarHover(
    event: PointerEvent,
    dateKey: string,
    points: readonly HourlyTempPoint[],
  ) {
    const el = event.currentTarget as HTMLElement | null;
    if (!el || points.length === 0) return;
    const rect = el.getBoundingClientRect();
    const rawPct = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
    const targetHour = rawPct * 24;
    const interp = interpolateHourlyTemp(points, targetHour);
    if (!interp) return;
    const clampedPct = Math.max(0, Math.min(100, (interp.hourOfDay / 24) * 100));
    hoveredBar = {
      dateKey,
      pct: clampedPct,
      timeLabel: formatHourOfDay(interp.hourOfDay),
      tempLabel: `${Math.round(interp.tempC)}°C`,
    };
  }

  // Always ground the Hero card in current ("Now") conditions rather than the Map scrubber position
  let nowHero = $derived.by(() => {
    const nowSample = findNowSample(samples, issuedAtMs, region);
    if (nowSample) {
      const s = nowSample.sample;
      const windKmh = Number.isFinite(s.windKnots) ? s.windKnots * 1.852 : 0;
      const windDir = compassFromDeg(s.windFromDeg);
      const tempC =
        s.tmp2mC !== undefined && Number.isFinite(s.tmp2mC) ? Math.round(s.tmp2mC) : null;
      const cloudPct =
        s.tcdcPct !== undefined && Number.isFinite(s.tcdcPct) ? Math.round(s.tcdcPct) : null;
      return {
        icon: pickWeatherIcon(nowSample.rain6HrMm, cloudPct, nowSample.isNight),
        tempC,
        cloudPct,
        rain6: nowSample.rain6HrMm,
        windText: describeWindKmh(windKmh, windDir),
        targetHour: s.hour,
      };
    }
    if (!pinSample) return null;
    const wind =
      Number.isFinite(pinSample.u10Ms) && Number.isFinite(pinSample.v10Ms)
        ? windFromUV(pinSample.u10Ms, pinSample.v10Ms)
        : null;
    const windKmh = wind ? wind.speedKnots * 1.852 : 0;
    const windDir = wind ? compassFromDeg(wind.fromDeg) : "";
    const tempC = Number.isFinite(pinSample.tmp2mC) ? Math.round(pinSample.tmp2mC) : null;
    const cloudPct = Number.isFinite(pinSample.tcdcPct) ? Math.round(pinSample.tcdcPct) : null;
    const rain6 = Number.isFinite(pinSample.rain6HrMm) ? pinSample.rain6HrMm : 0;
    return {
      icon: pickWeatherIcon(rain6, cloudPct),
      tempC,
      cloudPct,
      rain6: Number(rain6.toFixed(1)),
      windText: describeWindKmh(windKmh, windDir),
      targetHour: hourFloat,
    };
  });

  function scrollToCard(idx: number) {
    if (!trackEl) return;
    const clamped = Math.max(0, Math.min(cards.length - 1, idx));
    activeCardIdx = clamped;
    const child = trackEl.children[clamped] as HTMLElement | undefined;
    if (child) {
      child.scrollIntoView({ behavior: "smooth", inline: "start", block: "nearest" });
    }
  }

  function handleTrackScroll() {
    if (!trackEl || cards.length === 0) return;
    const first = trackEl.children[0] as HTMLElement | undefined;
    const cardStep = first ? first.offsetWidth + 12 : 332;
    const idx = Math.round(trackEl.scrollLeft / Math.max(1, cardStep));
    activeCardIdx = Math.max(0, Math.min(cards.length - 1, idx));
  }

  function iconAria(kind: WeatherIconKind): string {
    switch (kind) {
      case "sun":
        return "Sunny";
      case "partly-cloudy":
        return "Partly cloudy";
      case "moon":
        return "Clear night";
      case "partly-cloudy-night":
        return "Partly cloudy night";
      case "cloud":
        return "Cloudy";
      case "light-rain":
        return "Light rain";
      case "heavy-rain":
        return "Heavy rain";
    }
  }
</script>

{#snippet weatherIcon(kind: WeatherIconKind, size: number)}
  {#if kind === "sun"}
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="4.8" fill="#facc15" />
      <path d="M12 2.5v2.4M12 19.1v2.4M2.5 12h2.4M19.1 12h2.4M5.3 5.3l1.7 1.7M17 17l1.7 1.7M18.7 5.3 17 7M7 17l-1.7 1.7" stroke="#facc15" stroke-width="1.8" stroke-linecap="round" />
    </svg>
  {:else if kind === "partly-cloudy"}
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true">
      <circle cx="9.2" cy="9.2" r="3.6" fill="#facc15" />
      <path d="M9.2 3v1.6M3 9.2h1.6M4.9 4.9l1.2 1.2M13.5 4.9l-1.2 1.2" stroke="#facc15" stroke-width="1.5" stroke-linecap="round" />
      <path d="M7.5 19h10.5a3.5 3.5 0 0 0 .4-6.97A4.8 4.8 0 0 0 9.1 10.9 3.3 3.3 0 0 0 7.5 19Z" fill="#cbd5e1" />
    </svg>
  {:else if kind === "moon"}
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true">
      <path d="M18.8 14.6A7 7 0 0 1 9.4 5.2a7.2 7.2 0 1 0 9.4 9.4Z" fill="#cbd5e1" />
      <circle cx="17.2" cy="6.4" r="1" fill="#fde68a" />
      <circle cx="19.5" cy="9.2" r="0.7" fill="#fde68a" />
    </svg>
  {:else if kind === "partly-cloudy-night"}
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true">
      <path d="M12.6 10.2A4.4 4.4 0 0 1 7 4.6a4.6 4.6 0 1 0 5.6 5.6Z" fill="#e2e8f0" />
      <path d="M7.5 19.2h10.4a3.4 3.4 0 0 0 .4-6.77A4.7 4.7 0 0 0 9.2 11.3 3.2 3.2 0 0 0 7.5 19.2Z" fill="#94a3b8" />
    </svg>
  {:else if kind === "cloud"}
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true">
      <path d="M6.5 18.5h11a3.8 3.8 0 0 0 .5-7.57 5.3 5.3 0 0 0-10.1-1.3A3.8 3.8 0 0 0 6.5 18.5Z" fill="#94a3b8" />
    </svg>
  {:else if kind === "light-rain"}
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true">
      <path d="M6.5 15h11a3.5 3.5 0 0 0 .4-6.97 5 5 0 0 0-9.6-1A3.5 3.5 0 0 0 6.5 15Z" fill="#94a3b8" />
      <path d="M9 17.5l-1 3M13.5 17.5l-1 3M17.5 17.5l-1 3" stroke="#60a5fa" stroke-width="1.8" stroke-linecap="round" />
    </svg>
  {:else}
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true">
      <path d="M6.5 14.5h11a3.5 3.5 0 0 0 .4-6.97 5 5 0 0 0-9.6-1A3.5 3.5 0 0 0 6.5 14.5Z" fill="#64748b" />
      <path d="M8 17l-1.5 4M12 17l-1.5 4M16 17l-1.5 4M19.5 17l-1.5 4" stroke="#3b82f6" stroke-width="2" stroke-linecap="round" />
    </svg>
  {/if}
{/snippet}

<div class="forecast-shell">
  <div class="forecast-top">
    <div class="search-row">
      <div class="addr-wrap">
        <AddressComplete
          country="anz"
          mode="edge"
          placeholder="Search any NZ or Australian address…"
          onSelect={onSelectAddress}
        />
      </div>
      <button
        type="button"
        class="locate-btn"
        onclick={onMyLocation}
        disabled={locating}
        title="Use my current location"
      >
        <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
          <circle cx="10" cy="10" r="4" />
          <path d="M10 2v3M10 15v3M2 10h3M15 10h3" stroke-linecap="round" />
        </svg>
        <span>{locating ? "Locating…" : "My Location"}</span>
      </button>
    </div>

    {#if locationError}
      <div class="loc-err">{locationError}</div>
    {/if}
    <div class="privacy-note">
      Location stays in your browser — never recorded or tracked.
    </div>

    {#if nowHero}
      <div class="hero-strip">
        <div class="hero-main">
          <div class="hero-icon" aria-label={iconAria(nowHero.icon)}>
            {@render weatherIcon(nowHero.icon, 40)}
          </div>
          <div class="hero-copy">
            <div class="hero-head-row">
              <span class="hero-loc">{pinLabel}</span>
              <span class="now-pill">Now</span>
              {#if dualTimeLabel}
                <span class="tz-pill">{dualTimeLabel}</span>
              {/if}
            </div>
            <div class="hero-metrics">
              {#if nowHero.tempC !== null}
                <strong class="hero-temp">{nowHero.tempC}°C</strong>
                <span class="dot-sep">·</span>
              {/if}
              <span>{nowHero.windText}</span>
              <span class="dot-sep">·</span>
              <span>{nowHero.rain6} mm / 6h</span>
              {#if nowHero.cloudPct !== null}
                <span class="dot-sep">·</span>
                <span>{nowHero.cloudPct}% cloud</span>
              {/if}
            </div>
          </div>
          <div class="hero-actions">
            <button
              type="button"
              class="hero-share-btn"
              class:copied={copiedKey === "hero" || (shareCopied && copiedKey === null)}
              onclick={() => triggerShare("hero", undefined, "forecast")}
              title="Copy shareable link for {pinLabel}"
              aria-label="Copy shareable link for {pinLabel}"
            >
              {#if copiedKey === "hero" || (shareCopied && copiedKey === null)}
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
              class="hero-map-btn"
              onclick={() => onViewOnMap(nowHero.targetHour)}
            >
              Live Map →
            </button>
          </div>
        </div>
        <div class="hero-note">
          {modelResLabel} GFS model grid estimate — not terrain-adjusted or official warnings.
        </div>
      </div>
    {/if}
  </div>

  {#if cards.length === 0}
    <div class="loading-state">Loading 10-day forecast cards…</div>
  {:else}
    <div class="glance-wrap">
      <div class="glance-strip" role="tablist" aria-label="Jump to forecast day">
        {#each cards as card, i}
          <button
            type="button"
            role="tab"
            aria-selected={activeCardIdx === i}
            class="glance-pill"
            class:active={activeCardIdx === i}
            class:extended={card.isExtended}
            onclick={() => scrollToCard(i)}
          >
            <span class="glance-day">{card.shortLabel}</span>
            <span class="glance-icon" aria-label={iconAria(card.icon)}>
              {@render weatherIcon(card.icon, 18)}
            </span>
            {#if card.highC !== null && card.lowC !== null}
              <span class="glance-temps">
                <strong>{card.highC}°</strong><span>{card.lowC}°</span>
              </span>
            {/if}
            {#if card.totalRainMm >= 0.4}
              <span class="glance-rain">{card.totalRainMm >= 10 ? Math.round(card.totalRainMm) : card.totalRainMm}mm</span>
            {/if}
          </button>
        {/each}
      </div>

      <div class="deck-nav desktop-only" aria-label="Scroll forecast cards">
        <button
          type="button"
          class="deck-arrow"
          disabled={activeCardIdx <= 0}
          onclick={() => scrollToCard(activeCardIdx - 1)}
          aria-label="Previous day"
        >
          ‹
        </button>
        <button
          type="button"
          class="deck-arrow"
          disabled={activeCardIdx >= cards.length - 1}
          onclick={() => scrollToCard(activeCardIdx + 1)}
          aria-label="Next day"
        >
          ›
        </button>
      </div>
    </div>

    <div
      class="cards-track"
      role="region"
      aria-label="10-day forecast cards"
      bind:this={trackEl}
      onscroll={handleTrackScroll}
    >
      {#each cards as card}
        <article class="day-card" class:extended={card.isExtended}>
          <header class="card-head">
            <div>
              <div class="card-title-row">
                <h2 class="card-title">{card.title}</h2>
                {#if card.isExtended}
                  <span class="ext-badge" title="Days 6–10 synoptic outlook has lower certainty">Extended</span>
                {/if}
              </div>
              {#if card.title !== card.subtitle}
                <div class="card-sub">{card.subtitle}</div>
              {/if}
            </div>
            <div class="card-hi-lo">
              {#if card.maxWindKmh >= 35}
                <span
                  class="wind-warn-icon"
                  class:gale={card.maxWindKmh >= 55}
                  title="Strong winds up to {card.maxWindKmh} km/h"
                  aria-label="Strong winds up to {card.maxWindKmh} km/h"
                >
                  <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
                    <path d="M2.5 7.5h9.5a2 2 0 1 0-2-2" />
                    <path d="M2.5 11h13a2 2 0 1 1-2 2" />
                    <path d="M2.5 14.5h6.5a1.6 1.6 0 1 1-1.6 1.6" />
                  </svg>
                </span>
              {/if}
              <span class="wx-badge" aria-label={iconAria(card.icon)}>
                {@render weatherIcon(card.icon, 26)}
              </span>
              {#if card.highC !== null && card.lowC !== null}
                <div class="temps">
                  <strong class="hi">{card.highC}°</strong>
                  <span class="lo">{card.lowC}°</span>
                </div>
              {/if}
            </div>
          </header>

          {#if card.hourlyTemps.length > 0}
            <div
              class="temp-ribbon-wrap"
              role="slider"
              tabindex="0"
              aria-label="24-hour temperature profile for {card.title}"
              aria-valuemin={0}
              aria-valuemax={24}
              aria-valuenow={hoveredBar?.dateKey === card.dateKey ? Math.round((hoveredBar.pct / 100) * 24) : 12}
              onpointerenter={(e) => updateBarHover(e, card.dateKey, card.hourlyTemps)}
              onpointermove={(e) => updateBarHover(e, card.dateKey, card.hourlyTemps)}
              onpointerdown={(e) => {
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                updateBarHover(e, card.dateKey, card.hourlyTemps);
              }}
              onpointerup={() => {
                if (hoveredBar?.dateKey === card.dateKey) hoveredBar = null;
              }}
              onpointerleave={() => {
                if (hoveredBar?.dateKey === card.dateKey) hoveredBar = null;
              }}
            >
              {#if hoveredBar?.dateKey === card.dateKey}
                <div
                  class="temp-ribbon-tip"
                  style:left="{Math.max(14, Math.min(86, hoveredBar.pct))}%"
                >
                  <span>{hoveredBar.timeLabel}</span>
                  <strong>{hoveredBar.tempLabel}</strong>
                </div>
              {/if}
              <div class="temp-range-track" style={tempBarStyle(card.hourlyTemps)}>
                {#if hoveredBar?.dateKey === card.dateKey}
                  <span class="temp-ribbon-dot" style:left="{hoveredBar.pct}%"></span>
                {/if}
              </div>
              <div class="temp-ribbon-axis">
                <span class="axis-edge">00h</span>
                {#if card.sunriseHour !== null && card.sunriseLabel}
                  <span
                    class="sun-mark sunrise"
                    style:left="{(card.sunriseHour / 24) * 100}%"
                    title="Sunrise {card.sunriseLabel}"
                  >
                    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" aria-hidden="true">
                      <path d="M8 2.5v3M8 2.5 6.3 4.2M8 2.5l1.7 1.7" stroke="#fbbf24" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                      <path d="M4.5 11.5a3.5 3.5 0 0 1 7 0" fill="#facc15" />
                      <path d="M2 12h12" stroke="#94a3b8" stroke-width="1.3" stroke-linecap="round" />
                    </svg>
                    <span>{card.sunriseLabel}</span>
                  </span>
                {/if}
                {#if card.sunsetHour !== null && card.sunsetLabel}
                  <span
                    class="sun-mark sunset"
                    style:left="{(card.sunsetHour / 24) * 100}%"
                    title="Sunset {card.sunsetLabel}"
                  >
                    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" aria-hidden="true">
                      <path d="M8 5.5v-3M8 5.5 6.3 3.8M8 5.5l1.7-1.7" stroke="#fb923c" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
                      <path d="M4.5 11.5a3.5 3.5 0 0 1 7 0" fill="#fb923c" />
                      <path d="M2 12h12" stroke="#94a3b8" stroke-width="1.3" stroke-linecap="round" />
                    </svg>
                    <span>{card.sunsetLabel}</span>
                  </span>
                {/if}
                <span class="axis-edge">24h</span>
              </div>
            </div>
          {/if}

          <p class="card-summary">{card.summary}</p>

          <div class="parts-list">
            {#each card.parts as part}
              <button
                type="button"
                class="part-row"
                onclick={() => onViewOnMap(part.targetHour)}
                title="View {card.title} {part.label.toLowerCase()} on synoptic map"
              >
                <span class="part-label">{part.label}</span>
                <span class="part-icon" aria-label={iconAria(part.icon)}>
                  {@render weatherIcon(part.icon, 18)}
                </span>
                <span class="part-temp">{part.tempC !== null ? `${part.tempC}°` : "—"}</span>
                <span class="part-rain" class:wet={part.rainMm >= 0.2}>
                  {part.rainMm >= 0.1 ? `${part.rainMm.toFixed(1)} mm` : "0 mm"}
                </span>
                <span class="part-wind">
                  {#if part.windKmh < 8}
                    <span class="wind-calm">Calm</span>
                  {:else}
                    <span>{part.windKmh} km/h</span>
                    {#if part.windFromDeg !== null}
                      <span
                        class="wind-dir-icon"
                        role="img"
                        title="Wind from {part.windDir} ({part.windFromDeg}°)"
                        aria-label="from {part.windDir}"
                        onpointerdown={(e) => {
                          e.stopPropagation();
                          activeWindTip = `${card.dateKey}:${part.key}`;
                        }}
                        onpointerenter={() => (activeWindTip = `${card.dateKey}:${part.key}`)}
                        onpointerleave={() => {
                          if (activeWindTip === `${card.dateKey}:${part.key}`) activeWindTip = null;
                        }}
                      >
                        <svg
                          viewBox="0 0 16 16"
                          width="13"
                          height="13"
                          fill="currentColor"
                          style:transform="rotate({(part.windFromDeg + 180) % 360}deg)"
                          aria-hidden="true"
                        >
                          <path d="M8 1.8 12.2 13.4 8 10.6 3.8 13.4 8 1.8Z" />
                        </svg>
                        {#if activeWindTip === `${card.dateKey}:${part.key}`}
                          <span class="wind-dir-tip">{part.windDir}</span>
                        {/if}
                      </span>
                    {/if}
                  {/if}
                </span>
              </button>
            {/each}
          </div>

          <footer class="card-foot">
            <span class="card-totals">
              {card.totalRainMm >= 0.2 ? `Total ${card.totalRainMm} mm` : "Dry day"} · max {card.maxWindKmh} km/h
            </span>
            <div class="card-foot-actions">
              <button
                type="button"
                class="card-share-btn"
                class:copied={copiedKey === card.dateKey}
                onclick={() => triggerShare(card.dateKey, card.mapJumpHour, "map")}
                title="Copy shareable link for {pinLabel} ({card.title})"
                aria-label="Copy shareable link for {pinLabel} ({card.title})"
              >
                {#if copiedKey === card.dateKey}
                  <span>Copied ✓</span>
                {:else}
                  <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M6.5 9.5a3 3 0 0 0 4.24 0l2-2a3 3 0 0 0-4.24-4.24l-1.1 1.1" />
                    <path d="M9.5 6.5a3 3 0 0 0-4.24 0l-2 2a3 3 0 0 0 4.24 4.24l1.1-1.1" />
                  </svg>
                {/if}
              </button>
              <button
                type="button"
                class="map-jump-btn"
                onclick={() => onViewOnMap(card.mapJumpHour)}
              >
                View on Map →
              </button>
            </div>
          </footer>
        </article>
      {/each}
    </div>
  {/if}
</div>

<style>
  .forecast-shell {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: #0b1120;
    color: #e2e8f0;
    overflow-y: auto;
    padding: 14px 16px 18px;
    gap: 12px;
  }

  .forecast-top {
    max-width: 1020px;
    width: 100%;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .search-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .addr-wrap {
    flex: 1;
    min-width: 220px;
    background: #ffffff;
    color: #0f172a;
    border-radius: 8px;
    padding: 3px;
  }

  .locate-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    background: #1e293b;
    color: #e2e8f0;
    border: 1px solid #334155;
    border-radius: 8px;
    padding: 9px 12px;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .locate-btn:hover:not(:disabled) {
    background: #334155;
    border-color: #60a5fa;
  }

  .locate-btn:disabled {
    opacity: 0.6;
    cursor: wait;
  }

  .loc-err {
    font-size: 12px;
    color: #fca5a5;
    background: rgba(153, 27, 27, 0.25);
    border: 1px solid rgba(248, 113, 113, 0.35);
    border-radius: 6px;
    padding: 6px 10px;
  }

  .privacy-note {
    font-size: 11px;
    color: #64748b;
    padding: 0 2px;
  }

  .hero-strip {
    background: linear-gradient(135deg, #131f38 0%, #0f172a 100%);
    border: 1px solid #1e293b;
    border-radius: 12px;
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .hero-main {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .hero-copy {
    flex: 1;
    min-width: 0;
  }

  .hero-head-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .hero-loc {
    font-size: 16px;
    font-weight: 700;
    color: #fdba74;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .now-pill {
    font-size: 10px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #86efac;
    background: rgba(22, 101, 52, 0.38);
    border: 1px solid rgba(34, 197, 94, 0.35);
    border-radius: 999px;
    padding: 1px 7px;
  }

  .hero-metrics {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    font-size: 13px;
    color: #cbd5e1;
    font-variant-numeric: tabular-nums;
  }

  .hero-temp {
    font-size: 19px;
    color: #ffffff;
  }

  .dot-sep {
    color: #475569;
  }

  .hero-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .hero-share-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: rgba(30, 41, 59, 0.9);
    color: #cbd5e1;
    border: 1px solid #334155;
    border-radius: 7px;
    padding: 6px 10px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .hero-share-btn:hover {
    background: #334155;
    color: #ffffff;
  }

  .hero-share-btn.copied {
    background: rgba(22, 163, 74, 0.25);
    border-color: rgba(74, 222, 128, 0.55);
    color: #86efac;
  }

  .tz-pill {
    font-size: 10.5px;
    color: #94a3b8;
    font-variant-numeric: tabular-nums;
  }

  .hero-map-btn {
    background: rgba(37, 99, 235, 0.22);
    color: #93c5fd;
    border: 1px solid rgba(59, 130, 246, 0.4);
    border-radius: 7px;
    padding: 6px 11px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .hero-map-btn:hover {
    background: #2563eb;
    color: #ffffff;
  }

  .hero-note {
    font-size: 11px;
    color: #64748b;
  }

  .loading-state {
    margin: auto;
    color: #94a3b8;
    font-size: 14px;
  }

  .glance-wrap {
    max-width: 1020px;
    width: 100%;
    margin: 0 auto;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .glance-strip {
    flex: 1;
    min-width: 0;
    display: flex;
    gap: 6px;
    overflow-x: auto;
    scrollbar-width: none;
    padding: 2px 0;
  }

  .glance-strip::-webkit-scrollbar {
    display: none;
  }

  .glance-pill {
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    min-width: 64px;
    padding: 6px 8px;
    border-radius: 9px;
    background: #111c33;
    border: 1px solid #1e293b;
    color: #cbd5e1;
    cursor: pointer;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    transition: border-color 120ms ease, background-color 120ms ease;
  }

  .glance-pill.extended {
    opacity: 0.78;
  }

  .glance-pill:hover {
    border-color: #475569;
    background: #172542;
  }

  .glance-pill.active {
    background: #1d3257;
    border-color: #60a5fa;
    color: #ffffff;
    opacity: 1;
  }

  .glance-day {
    font-weight: 600;
    white-space: nowrap;
  }

  .glance-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .glance-temps {
    display: inline-flex;
    gap: 4px;
    font-size: 11px;
  }

  .glance-temps strong {
    color: #ffffff;
  }

  .glance-temps span {
    color: #94a3b8;
  }

  .glance-rain {
    font-size: 10px;
    color: #60a5fa;
    font-weight: 600;
  }

  .deck-nav {
    display: none;
  }

  .deck-arrow {
    width: 30px;
    height: 30px;
    border-radius: 7px;
    background: #111c33;
    border: 1px solid #334155;
    color: #e2e8f0;
    font-size: 18px;
    line-height: 1;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .deck-arrow:hover:not(:disabled) {
    background: #1e293b;
    border-color: #60a5fa;
  }

  .deck-arrow:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .cards-track {
    flex: 0 0 auto;
    max-width: 1020px;
    width: 100%;
    margin: 0 auto;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(295px, 1fr));
    gap: 12px;
    padding-bottom: 18px;
  }

  .day-card {
    background: #111c33;
    border: 1px solid #1e293b;
    border-radius: 12px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 9px;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
  }

  .day-card.extended {
    border-color: rgba(51, 65, 85, 0.7);
    background: linear-gradient(180deg, rgba(17, 28, 51, 0.86) 0%, rgba(15, 23, 42, 0.92) 100%);
  }

  .card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    min-height: 36px;
  }

  .wind-warn-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: #fbbf24;
  }

  .wind-warn-icon.gale {
    color: #f87171;
  }

  .card-title-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .card-title {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: #f8fafc;
  }

  .ext-badge {
    font-size: 9.5px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #94a3b8;
    background: rgba(51, 65, 85, 0.45);
    border: 1px solid rgba(100, 116, 139, 0.35);
    border-radius: 999px;
    padding: 1px 6px;
  }

  .card-sub {
    font-size: 11.5px;
    color: #94a3b8;
  }

  .card-hi-lo {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .temps {
    display: flex;
    align-items: baseline;
    gap: 5px;
    font-variant-numeric: tabular-nums;
  }

  .hi {
    font-size: 19px;
    color: #ffffff;
  }

  .lo {
    font-size: 14px;
    color: #94a3b8;
  }

  .temp-ribbon-wrap {
    position: relative;
    padding: 6px 0 2px;
    cursor: ew-resize;
    touch-action: none;
    user-select: none;
  }

  .temp-range-track {
    position: relative;
    height: 6px;
    border-radius: 999px;
    opacity: 0.94;
  }

  .temp-ribbon-dot {
    position: absolute;
    top: 50%;
    width: 10px;
    height: 10px;
    border-radius: 999px;
    background: #ffffff;
    border: 2px solid #0f172a;
    transform: translate(-50%, -50%);
    pointer-events: none;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.5);
  }

  .temp-ribbon-tip {
    position: absolute;
    bottom: calc(100% - 2px);
    transform: translateX(-50%);
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: #0f172a;
    border: 1px solid #475569;
    border-radius: 6px;
    padding: 2px 7px;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: #cbd5e1;
    white-space: nowrap;
    pointer-events: none;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
    z-index: 5;
  }

  .temp-ribbon-tip strong {
    color: #ffffff;
  }

  .temp-ribbon-axis {
    position: relative;
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-top: 4px;
    height: 15px;
    font-size: 9.5px;
    color: #64748b;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
  }

  .axis-edge {
    color: #475569;
  }

  .sun-mark {
    position: absolute;
    top: 0;
    transform: translateX(-50%);
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: 9.5px;
    color: #94a3b8;
    white-space: nowrap;
  }

  .sun-mark.sunrise span {
    color: #fde68a;
  }

  .sun-mark.sunset span {
    color: #fdba74;
  }

  .card-summary {
    margin: 0;
    font-size: 12.5px;
    color: #cbd5e1;
    line-height: 1.35;
  }

  .parts-list {
    display: flex;
    flex-direction: column;
    gap: 3px;
    border-top: 1px solid rgba(148, 163, 184, 0.14);
    border-bottom: 1px solid rgba(148, 163, 184, 0.14);
    padding: 6px 0;
  }

  .part-row {
    width: 100%;
    display: grid;
    grid-template-columns: 74px 22px 34px 56px 1fr;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    background: transparent;
    border: none;
    border-radius: 6px;
    padding: 4px 4px;
    color: inherit;
    text-align: left;
    cursor: pointer;
    transition: background-color 100ms ease;
  }

  .part-row:hover {
    background: rgba(59, 130, 246, 0.14);
  }

  .part-label {
    color: #94a3b8;
    font-weight: 500;
  }

  .part-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .part-temp {
    font-weight: 700;
    color: #f8fafc;
    text-align: right;
  }

  .part-rain {
    color: #64748b;
    text-align: right;
  }

  .part-rain.wet {
    color: #60a5fa;
    font-weight: 600;
  }

  .part-wind {
    color: #cbd5e1;
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    gap: 5px;
    white-space: nowrap;
  }

  .wind-calm {
    color: #64748b;
  }

  .wind-dir-icon {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: #93c5fd;
    width: 16px;
    height: 16px;
  }

  .wind-dir-tip {
    position: absolute;
    bottom: calc(100% + 4px);
    right: 0;
    background: #0f172a;
    border: 1px solid #475569;
    color: #f8fafc;
    font-size: 10px;
    font-weight: 600;
    padding: 1px 5px;
    border-radius: 4px;
    white-space: nowrap;
    pointer-events: none;
    z-index: 6;
  }

  .card-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: auto;
  }

  .card-totals {
    font-size: 11px;
    color: #94a3b8;
    font-variant-numeric: tabular-nums;
  }

  .card-foot-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .card-share-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 28px;
    min-width: 28px;
    padding: 0 7px;
    border-radius: 6px;
    border: 1px solid #334155;
    background: rgba(30, 41, 59, 0.9);
    color: #cbd5e1;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .card-share-btn:hover {
    background: #334155;
    border-color: #60a5fa;
    color: #ffffff;
  }

  .card-share-btn.copied {
    background: rgba(22, 163, 74, 0.25);
    border-color: rgba(74, 222, 128, 0.55);
    color: #86efac;
  }

  .map-jump-btn {
    background: rgba(37, 99, 235, 0.2);
    color: #93c5fd;
    border: 1px solid rgba(59, 130, 246, 0.4);
    border-radius: 6px;
    padding: 5px 10px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .map-jump-btn:hover {
    background: #2563eb;
    color: #ffffff;
  }

  @media (max-width: 767px) {
    .forecast-shell {
      padding: 10px 10px 18px;
      gap: 10px;
    }

    .desktop-only {
      display: none;
    }

    .hero-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }

  .hero-share-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: rgba(30, 41, 59, 0.9);
    color: #cbd5e1;
    border: 1px solid #334155;
    border-radius: 7px;
    padding: 6px 10px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .hero-share-btn:hover {
    background: #334155;
    color: #ffffff;
  }

  .hero-share-btn.copied {
    background: rgba(22, 163, 74, 0.25);
    border-color: rgba(74, 222, 128, 0.55);
    color: #86efac;
  }

  .tz-pill {
    font-size: 10.5px;
    color: #94a3b8;
    font-variant-numeric: tabular-nums;
  }

  .hero-map-btn {
      display: none;
    }

    .cards-track {
      display: flex;
      overflow-x: auto;
      scroll-snap-type: x mandatory;
      padding-bottom: 12px;
      -webkit-overflow-scrolling: touch;
    }

    .day-card {
      flex: 0 0 calc(100vw - 32px);
      scroll-snap-align: start;
      padding: 12px;
    }
  }
</style>
