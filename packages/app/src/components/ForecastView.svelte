<script lang="ts">
  import { AddressComplete, type ResolvedAddress } from "@cosmkiwi/anz-address-svelte";
  import { windFromUV, type RegionSlug } from "@cosmkiwi/nz-weather";
  import {
    buildDailyForecastCards,
    compassFromDeg,
    describeWindKmh,
    pickWeatherIcon,
    type WeatherIconKind,
  } from "../time/forecast-cards.ts";
  import type { PointTimelineSample } from "../time/spells.ts";
  import type { PinSample } from "../worker/protocol.ts";

  interface Props {
    pinLabel: string;
    pinSample: PinSample | null;
    samples: readonly PointTimelineSample[];
    issuedAtMs: number;
    region: RegionSlug;
    locating: boolean;
    locationError: string | null;
    onSelectAddress: (addr: ResolvedAddress) => void;
    onMyLocation: () => void;
    onViewOnMap: (targetHour: number) => void;
  }

  let {
    pinLabel,
    pinSample,
    samples,
    issuedAtMs,
    region,
    locating,
    locationError,
    onSelectAddress,
    onMyLocation,
    onViewOnMap,
  }: Props = $props();

  let cards = $derived(buildDailyForecastCards(samples, issuedAtMs, region));

  let nowHero = $derived.by(() => {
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
      prmsl: Number.isFinite(pinSample.prmslHpa) ? pinSample.prmslHpa.toFixed(0) : "—",
    };
  });

  function iconAria(kind: WeatherIconKind): string {
    return kind === "sun"
      ? "Sunny"
      : kind === "partly-cloudy"
        ? "Partly cloudy"
        : kind === "cloud"
          ? "Cloudy"
          : kind === "light-rain"
            ? "Light rain"
            : "Heavy rain";
  }
</script>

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

    {#if nowHero}
      <div class="hero-strip">
        <div class="hero-main">
          <div class="hero-icon" aria-label={iconAria(nowHero.icon)}>
            {#if nowHero.icon === "sun"}
              <svg viewBox="0 0 32 32" width="38" height="38" fill="none">
                <circle cx="16" cy="16" r="6.5" fill="#facc15" />
                <path d="M16 4v3M16 25v3M4 16h3M25 16h3M7.5 7.5l2.2 2.2M22.3 22.3l2.2 2.2M24.5 7.5l-2.2 2.2M9.7 22.3l-2.2 2.2" stroke="#facc15" stroke-width="2" stroke-linecap="round" />
              </svg>
            {:else if nowHero.icon === "partly-cloudy"}
              <svg viewBox="0 0 32 32" width="38" height="38" fill="none">
                <circle cx="12" cy="12" r="5" fill="#facc15" />
                <path d="M12 3v2M3 12h2M5.6 5.6l1.5 1.5M18.4 5.6l-1.5 1.5" stroke="#facc15" stroke-width="1.8" stroke-linecap="round" />
                <path d="M11 25h12.5a4.5 4.5 0 0 0 .5-8.97A6 6 0 0 0 12.4 14.5 4.2 4.2 0 0 0 11 25Z" fill="#cbd5e1" />
              </svg>
            {:else if nowHero.icon === "cloud"}
              <svg viewBox="0 0 32 32" width="38" height="38" fill="none">
                <path d="M8.5 24h15a5 5 0 0 0 .6-9.96A7 7 0 0 0 10.6 12.2 5 5 0 0 0 8.5 24Z" fill="#94a3b8" />
              </svg>
            {:else if nowHero.icon === "light-rain"}
              <svg viewBox="0 0 32 32" width="38" height="38" fill="none">
                <path d="M8.5 20h15a4.6 4.6 0 0 0 .5-9.17A6.5 6.5 0 0 0 11.4 9.5 4.5 4.5 0 0 0 8.5 20Z" fill="#94a3b8" />
                <path d="M12 23l-1.5 4M18 23l-1.5 4M23 23l-1.5 4" stroke="#60a5fa" stroke-width="2" stroke-linecap="round" />
              </svg>
            {:else}
              <svg viewBox="0 0 32 32" width="38" height="38" fill="none">
                <path d="M8.5 19.5h15a4.6 4.6 0 0 0 .5-9.17A6.5 6.5 0 0 0 11.4 9 4.5 4.5 0 0 0 8.5 19.5Z" fill="#64748b" />
                <path d="M10 22l-2 5.5M15 22l-2 5.5M20 22l-2 5.5M25 22l-2 5.5" stroke="#3b82f6" stroke-width="2.2" stroke-linecap="round" />
              </svg>
            {/if}
          </div>
          <div>
            <div class="hero-loc">{pinLabel}</div>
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
        </div>
        <div class="hero-note">
          0.25° GFS model grid estimate (~21×28 km) — not terrain-adjusted or official warnings.
        </div>
      </div>
    {/if}
  </div>

  {#if cards.length === 0}
    <div class="loading-state">Loading 10-day forecast cards…</div>
  {:else}
    <div class="cards-track" role="region" aria-label="10-day forecast cards">
      {#each cards as card}
        <article class="day-card">
          <header class="card-head">
            <div>
              <h2 class="card-title">{card.title}</h2>
              {#if card.title !== card.subtitle}
                <div class="card-sub">{card.subtitle}</div>
              {/if}
            </div>
            <div class="card-hi-lo">
              <span class="wx-badge" aria-label={iconAria(card.icon)}>
                {#if card.icon === "sun"}
                  <svg viewBox="0 0 24 24" width="26" height="26" fill="none">
                    <circle cx="12" cy="12" r="5" fill="#facc15" />
                    <path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M18.7 5.3l-1.8 1.8M7.1 16.9l-1.8 1.8" stroke="#facc15" stroke-width="1.8" stroke-linecap="round" />
                  </svg>
                {:else if card.icon === "partly-cloudy"}
                  <svg viewBox="0 0 24 24" width="26" height="26" fill="none">
                    <circle cx="9" cy="9" r="3.8" fill="#facc15" />
                    <path d="M8 19h10a3.4 3.4 0 0 0 .4-6.77A4.6 4.6 0 0 0 9.4 11 3.2 3.2 0 0 0 8 19Z" fill="#cbd5e1" />
                  </svg>
                {:else if card.icon === "cloud"}
                  <svg viewBox="0 0 24 24" width="26" height="26" fill="none">
                    <path d="M6.5 18.5h11a3.8 3.8 0 0 0 .5-7.57 5.3 5.3 0 0 0-10.1-1.3A3.8 3.8 0 0 0 6.5 18.5Z" fill="#94a3b8" />
                  </svg>
                {:else if card.icon === "light-rain"}
                  <svg viewBox="0 0 24 24" width="26" height="26" fill="none">
                    <path d="M6.5 15h11a3.5 3.5 0 0 0 .4-6.97 5 5 0 0 0-9.6-1A3.5 3.5 0 0 0 6.5 15Z" fill="#94a3b8" />
                    <path d="M9 17.5l-1 3M13.5 17.5l-1 3M17.5 17.5l-1 3" stroke="#60a5fa" stroke-width="1.8" stroke-linecap="round" />
                  </svg>
                {:else}
                  <svg viewBox="0 0 24 24" width="26" height="26" fill="none">
                    <path d="M6.5 14.5h11a3.5 3.5 0 0 0 .4-6.97 5 5 0 0 0-9.6-1A3.5 3.5 0 0 0 6.5 14.5Z" fill="#64748b" />
                    <path d="M8 17l-1.5 4M12 17l-1.5 4M16 17l-1.5 4M19.5 17l-1.5 4" stroke="#3b82f6" stroke-width="2" stroke-linecap="round" />
                  </svg>
                {/if}
              </span>
              {#if card.highC !== null && card.lowC !== null}
                <div class="temps">
                  <strong class="hi">{card.highC}°</strong>
                  <span class="lo">{card.lowC}°</span>
                </div>
              {/if}
            </div>
          </header>

          <p class="card-summary">{card.summary}</p>

          <div class="parts-list">
            {#each card.parts as part}
              <div class="part-row">
                <span class="part-label">{part.label}</span>
                <span class="part-icon" aria-label={iconAria(part.icon)}>
                  {#if part.icon === "sun"}
                    <svg viewBox="0 0 20 20" width="18" height="18" fill="none">
                      <circle cx="10" cy="10" r="4" fill="#facc15" />
                      <path d="M10 2v2M10 16v2M2 10h2M16 10h2M4.3 4.3l1.4 1.4M14.3 14.3l1.4 1.4M15.7 4.3l-1.4 1.4M5.7 14.3l-1.4 1.4" stroke="#facc15" stroke-width="1.5" stroke-linecap="round" />
                    </svg>
                  {:else if part.icon === "partly-cloudy"}
                    <svg viewBox="0 0 20 20" width="18" height="18" fill="none">
                      <circle cx="7.5" cy="7.5" r="3" fill="#facc15" />
                      <path d="M6.5 15.5h8.2a2.8 2.8 0 0 0 .3-5.58 3.8 3.8 0 0 0-7.4-.9A2.6 2.6 0 0 0 6.5 15.5Z" fill="#cbd5e1" />
                    </svg>
                  {:else if part.icon === "cloud"}
                    <svg viewBox="0 0 20 20" width="18" height="18" fill="none">
                      <path d="M5.5 15h9a3.1 3.1 0 0 0 .4-6.17 4.3 4.3 0 0 0-8.2-1.1A3.1 3.1 0 0 0 5.5 15Z" fill="#94a3b8" />
                    </svg>
                  {:else if part.icon === "light-rain"}
                    <svg viewBox="0 0 20 20" width="18" height="18" fill="none">
                      <path d="M5.5 12.5h9a2.8 2.8 0 0 0 .3-5.58 4 4 0 0 0-7.7-.8A2.8 2.8 0 0 0 5.5 12.5Z" fill="#94a3b8" />
                      <path d="M7.5 14.5l-.8 2.6M11 14.5l-.8 2.6M14.5 14.5l-.8 2.6" stroke="#60a5fa" stroke-width="1.6" stroke-linecap="round" />
                    </svg>
                  {:else}
                    <svg viewBox="0 0 20 20" width="18" height="18" fill="none">
                      <path d="M5.5 12h9a2.8 2.8 0 0 0 .3-5.58 4 4 0 0 0-7.7-.8A2.8 2.8 0 0 0 5.5 12Z" fill="#64748b" />
                      <path d="M6.8 14l-1.2 3.4M10 14l-1.2 3.4M13.2 14l-1.2 3.4M16.2 14l-1.2 3.4" stroke="#3b82f6" stroke-width="1.8" stroke-linecap="round" />
                    </svg>
                  {/if}
                </span>
                <span class="part-temp">{part.tempC !== null ? `${part.tempC}°` : "—"}</span>
                <span class="part-rain" class:wet={part.rainMm >= 0.2}>
                  {part.rainMm >= 0.1 ? `${part.rainMm.toFixed(1)} mm` : "0 mm"}
                </span>
                <span class="part-wind">{part.windText}</span>
              </div>
            {/each}
          </div>

          <footer class="card-foot">
            <span class="card-totals">
              {card.totalRainMm >= 0.2 ? `Total ${card.totalRainMm} mm` : "Dry day"} · max {card.maxWindKmh} km/h
            </span>
            <button
              type="button"
              class="map-jump-btn"
              onclick={() => onViewOnMap(card.mapJumpHour)}
            >
              View on Map →
            </button>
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
    gap: 14px;
  }

  .forecast-top {
    max-width: 980px;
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

  .hero-loc {
    font-size: 16px;
    font-weight: 700;
    color: #fdba74;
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
    font-size: 18px;
    color: #ffffff;
  }

  .dot-sep {
    color: #475569;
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

  .cards-track {
    max-width: 980px;
    width: 100%;
    margin: 0 auto;
    display: flex;
    gap: 12px;
    overflow-x: auto;
    scroll-snap-type: x mandatory;
    padding-bottom: 10px;
    -webkit-overflow-scrolling: touch;
  }

  .day-card {
    flex: 0 0 min(320px, calc(100vw - 40px));
    scroll-snap-align: start;
    background: #111c33;
    border: 1px solid #1e293b;
    border-radius: 12px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.25);
  }

  .card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }

  .card-title {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    color: #f8fafc;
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

  .card-summary {
    margin: 0;
    font-size: 12.5px;
    color: #cbd5e1;
    line-height: 1.35;
  }

  .parts-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    border-top: 1px solid rgba(148, 163, 184, 0.14);
    border-bottom: 1px solid rgba(148, 163, 184, 0.14);
    padding: 8px 0;
  }

  .part-row {
    display: grid;
    grid-template-columns: 74px 22px 34px 56px 1fr;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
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
    text-align: right;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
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

  @media (max-width: 640px) {
    .forecast-shell {
      padding: 10px 10px 12px;
      gap: 10px;
    }

    .day-card {
      flex: 0 0 calc(100vw - 32px);
      padding: 12px;
    }
  }
</style>
