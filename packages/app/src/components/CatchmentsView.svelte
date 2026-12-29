<script lang="ts">
  import type { CatchmentForecast, CatchmentGroup, CatchmentsPayload } from "@cosmkiwi/nz-weather";

  export type CatchmentFilterGroup = "all" | CatchmentGroup;
  export type CatchmentSortCol = "h24" | "h72" | "h240" | "peak" | "temp" | "name";

  interface Props {
    payload: CatchmentsPayload;
    selectedId: string | null;
    groupFilter?: CatchmentFilterGroup;
    sortCol?: CatchmentSortCol;
    sortAsc?: boolean;
    searchQuery?: string;
    onSelectCatchment: (id: string | null) => void;
    onViewOnMap: (catchment: CatchmentForecast, targetHour?: number) => void;
  }

  let {
    payload,
    selectedId,
    groupFilter = $bindable<CatchmentFilterGroup>("all"),
    sortCol = $bindable<CatchmentSortCol>("h72"),
    sortAsc = $bindable<boolean>(false),
    searchQuery = $bindable<string>(""),
    onSelectCatchment,
    onViewOnMap,
  }: Props = $props();

  let hoveredBarIdx = $state<number | null>(null);
  let selectedBarIdx = $state<number | null>(null);

  const nzStepFormatter = new Intl.DateTimeFormat("en-NZ", {
    timeZone: "Pacific/Auckland",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZoneName: "short",
  });

  function fold(s: string): string {
    return s
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();
  }

  const hydroCount = $derived(payload.catchments.filter((c) => c.group === "hydro").length);
  const riverCount = $derived(payload.catchments.filter((c) => c.group === "river").length);

  const visibleCatchments = $derived.by(() => {
    const q = fold(searchQuery);
    const filtered = payload.catchments.filter((c) => {
      if (groupFilter !== "all" && c.group !== groupFilter) return false;
      if (q && !fold(c.name).includes(q) && !fold(c.region).includes(q) && !fold(c.id).includes(q)) {
        return false;
      }
      return true;
    });

    const sorted = [...filtered].sort((a, b) => {
      let cmp = 0;
      if (sortCol === "name") cmp = a.name.localeCompare(b.name);
      else if (sortCol === "h24") cmp = a.totalsMm.h24 - b.totalsMm.h24;
      else if (sortCol === "h72") cmp = a.totalsMm.h72 - b.totalsMm.h72;
      else if (sortCol === "h240") cmp = a.totalsMm.h240 - b.totalsMm.h240;
      else if (sortCol === "peak") cmp = a.peak3hMm - b.peak3hMm;
      else if (sortCol === "temp") cmp = (a.meanTemp24hC ?? -99) - (b.meanTemp24hC ?? -99);
      return sortAsc ? cmp : -cmp;
    });
    return sorted;
  });

  function toggleSort(col: CatchmentSortCol) {
    if (sortCol === col) {
      sortAsc = !sortAsc;
    } else {
      sortCol = col;
      sortAsc = col === "name";
    }
  }

  function rainToneClass(mm: number, window: "24h" | "72h" | "240h"): string {
    if (window === "24h") {
      if (mm >= 40) return "tone-heavy";
      if (mm >= 15) return "tone-mod";
      if (mm >= 2) return "tone-light";
      return "tone-dry";
    }
    if (window === "72h") {
      if (mm >= 80) return "tone-heavy";
      if (mm >= 30) return "tone-mod";
      if (mm >= 5) return "tone-light";
      return "tone-dry";
    }
    if (mm >= 150) return "tone-heavy";
    if (mm >= 60) return "tone-mod";
    if (mm >= 15) return "tone-light";
    return "tone-dry";
  }

  function barColor(mm: number): string {
    if (mm >= 15) return "#ef4444";
    if (mm >= 8) return "#f59e0b";
    if (mm >= 3) return "#38bdf8";
    if (mm >= 0.5) return "#818cf8";
    return "#334155";
  }

  function formatStepNzTime(hour: number): string {
    const issuedMs = Date.parse(payload.issuedAt);
    if (!Number.isFinite(issuedMs)) return `+${hour}h`;
    return nzStepFormatter.format(new Date(issuedMs + hour * 3600_000));
  }
</script>

<section class="catchments-view" aria-label="New Zealand hydro and river catchment forecasts">
  <div class="catchments-inner">
    <div class="catchments-header">
      <div>
        <h2>NZ Hydro &amp; River Catchments</h2>
        <p class="subtitle">
          Area-weighted {payload.model} rainfall &amp; temperature · Run {payload.runId}
        </p>
      </div>
      <div class="controls-row">
        <div class="filter-pills" role="group" aria-label="Catchment group filter">
          <button
            type="button"
            class="pill-btn"
            class:active={groupFilter === "all"}
            onclick={() => (groupFilter = "all")}
          >
            All ({payload.catchments.length})
          </button>
          <button
            type="button"
            class="pill-btn"
            class:active={groupFilter === "hydro"}
            onclick={() => (groupFilter = "hydro")}
          >
            Hydro ({hydroCount})
          </button>
          <button
            type="button"
            class="pill-btn"
            class:active={groupFilter === "river"}
            onclick={() => (groupFilter = "river")}
          >
            River ({riverCount})
          </button>
        </div>
        <input
          type="search"
          class="search-input"
          placeholder="Filter catchment or region…"
          bind:value={searchQuery}
          aria-label="Filter catchments"
        />
      </div>
    </div>

    <div class="experimental-banner" role="note">
      <span class="exp-badge">Experimental</span>
      <span>
        Area-weighted 0.25° NOAA GFS synoptic model estimates — not terrain-adjusted orographic rainfall,
        observed river flows, or official flood warnings. Consult MetService or your regional council for official alerts.
      </span>
    </div>

    <div class="table-wrap">
      <table class="catchments-table">
        <thead>
          <tr>
            <th class="col-name">
              <button type="button" class="th-btn" onclick={() => toggleSort("name")}>
                Catchment {sortCol === "name" ? (sortAsc ? "▲" : "▼") : ""}
              </button>
            </th>
            <th class="col-num">
              <button type="button" class="th-btn" onclick={() => toggleSort("h24")}>
                24h mm {sortCol === "h24" ? (sortAsc ? "▲" : "▼") : ""}
              </button>
            </th>
            <th class="col-num">
              <button type="button" class="th-btn" onclick={() => toggleSort("h72")}>
                72h mm {sortCol === "h72" ? (sortAsc ? "▲" : "▼") : ""}
              </button>
            </th>
            <th class="col-num">
              <button type="button" class="th-btn" onclick={() => toggleSort("h240")}>
                10d mm {sortCol === "h240" ? (sortAsc ? "▲" : "▼") : ""}
              </button>
            </th>
            <th class="col-num hide-xs">
              <button type="button" class="th-btn" onclick={() => toggleSort("peak")}>
                Peak 3h {sortCol === "peak" ? (sortAsc ? "▲" : "▼") : ""}
              </button>
            </th>
            <th class="col-num hide-xs">
              <button type="button" class="th-btn" onclick={() => toggleSort("temp")}>
                24h °C {sortCol === "temp" ? (sortAsc ? "▲" : "▼") : ""}
              </button>
            </th>
          </tr>
        </thead>
        <tbody>
          {#each visibleCatchments as c (c.id)}
            {@const isSelected = selectedId === c.id}
            <tr
              class="data-row"
              class:selected={isSelected}
              onclick={() => {
                hoveredBarIdx = null;
                selectedBarIdx = null;
                onSelectCatchment(isSelected ? null : c.id);
              }}
            >
              <td class="col-name">
                <div class="name-line">
                  <span class="c-name">{c.name}</span>
                  <span class="group-badge" class:hydro={c.group === "hydro"}>
                    {c.group === "hydro" ? "Hydro" : "River"}
                  </span>
                </div>
                <div class="c-meta">
                  {c.region} · {c.areaKm2.toLocaleString()} km²
                </div>
              </td>
              <td class="col-num {rainToneClass(c.totalsMm.h24, '24h')}">
                {c.totalsMm.h24.toFixed(1)}
              </td>
              <td class="col-num strong {rainToneClass(c.totalsMm.h72, '72h')}">
                {c.totalsMm.h72.toFixed(1)}
              </td>
              <td class="col-num {rainToneClass(c.totalsMm.h240, '240h')}">
                {c.totalsMm.h240.toFixed(1)}
              </td>
              <td class="col-num hide-xs">
                <span>{c.peak3hMm.toFixed(1)}</span>
                <span class="peak-hr">+{c.peak3hHour}h</span>
              </td>
              <td class="col-num hide-xs">
                {c.meanTemp24hC !== null ? `${c.meanTemp24hC.toFixed(1)}°` : "—"}
              </td>
            </tr>

            {#if isSelected}
              {@const maxBar = Math.max(5, ...c.precipMm)}
              {@const barCount = Math.max(1, c.precipMm.length)}
              {@const lockedIdx = selectedBarIdx !== null && selectedBarIdx < c.precipMm.length ? selectedBarIdx : null}
              {@const activeBarIdx = hoveredBarIdx !== null && hoveredBarIdx < c.precipMm.length ? hoveredBarIdx : lockedIdx}
              {@const targetMapHour = lockedIdx !== null ? (payload.hours[lockedIdx] ?? c.peak3hHour) : c.peak3hHour}
              <tr class="detail-row">
                <td colspan="6">
                  <div class="detail-card">
                    <div class="detail-top">
                      <div class="detail-stats">
                        <span><strong>5-day:</strong> {c.totalsMm.h120.toFixed(1)} mm</span>
                        <span><strong>Peak 3h:</strong> {c.peak3hMm.toFixed(1)} mm ({formatStepNzTime(c.peak3hHour)})</span>
                        <span><strong>Grid:</strong> {c.cellCount} GFS {c.cellCount === 1 ? "cell" : "cells"}</span>
                      </div>
                      <button
                        type="button"
                        class="map-jump-btn"
                        title="Open map at {formatStepNzTime(targetMapHour)}"
                        onclick={(e) => {
                          e.stopPropagation();
                          onViewOnMap(c, targetMapHour);
                        }}
                      >
                        {lockedIdx !== null ? `View +${targetMapHour}h on Map →` : "View on Map →"}
                      </button>
                    </div>

                    <div class="spark-header">
                      <span class="spark-title">10-Day 3-Hourly Catchment Rainfall (mm / 3h)</span>
                      {#if activeBarIdx !== null}
                        <span class="spark-readout">
                          {formatStepNzTime(payload.hours[activeBarIdx] ?? 3)} ·
                          <strong>{c.precipMm[activeBarIdx]!.toFixed(1)} mm</strong>
                          {#if c.tmp2mC[activeBarIdx] !== null && c.tmp2mC[activeBarIdx] !== undefined}
                            · {c.tmp2mC[activeBarIdx]!.toFixed(1)}°C
                          {/if}
                        </span>
                      {:else}
                        <span class="spark-readout muted">Click or tap a bar to select a time for View on Map</span>
                      {/if}
                    </div>

                    <svg
                      class="sparkline"
                      viewBox="0 0 640 76"
                      preserveAspectRatio="none"
                      role="img"
                      aria-label="{c.name} 10-day 3-hourly rainfall chart"
                      onpointerleave={() => (hoveredBarIdx = null)}
                    >
                      <!-- Horizontal reference line at 50% -->
                      <line x1="0" y1="38" x2="640" y2="38" stroke="rgba(148,163,184,0.16)" stroke-dasharray="3 3" />
                      {#each c.precipMm as mm, i}
                        {@const bw = 640 / barCount}
                        {@const bh = Math.max(mm > 0 ? 2 : 1, (mm / maxBar) * 66)}
                        {@const isBarLocked = lockedIdx === i}
                        {@const isBarActive = activeBarIdx === i}
                        {#if isBarLocked}
                          <rect
                            x={i * bw}
                            y="0"
                            width={bw}
                            height="76"
                            fill="rgba(56, 189, 248, 0.2)"
                          />
                        {/if}
                        <rect
                          x={i * bw + 0.6}
                          y={72 - bh}
                          width={Math.max(1.5, bw - 1.2)}
                          height={bh}
                          rx="1"
                          fill={barColor(mm)}
                          stroke={isBarLocked ? "#f8fafc" : isBarActive ? "#7dd3fc" : "none"}
                          stroke-width={isBarLocked ? "1.4" : isBarActive ? "0.9" : "0"}
                          opacity={activeBarIdx === null || isBarActive || isBarLocked ? 0.98 : 0.42}
                        />
                        <!-- Full-height hit target so short/dry bars are easy to tap/click -->
                        <rect
                          role="presentation"
                          x={i * bw}
                          y="0"
                          width={bw}
                          height="76"
                          fill="transparent"
                          style="cursor: pointer;"
                          onpointerenter={() => (hoveredBarIdx = i)}
                          onclick={(e) => {
                            e.stopPropagation();
                            selectedBarIdx = selectedBarIdx === i ? null : i;
                          }}
                        />
                      {/each}
                    </svg>
                    <div class="spark-axis">
                      <span>Now</span>
                      <span>+3d</span>
                      <span>+5d</span>
                      <span>+7d</span>
                      <span>+10d</span>
                    </div>
                  </div>
                </td>
              </tr>
            {/if}
          {/each}
        </tbody>
      </table>
    </div>

    <p class="disclaimer-note">
      {payload.disclaimer} Catchment polygons: NIWA REC2 V5 / NZ Large Catchments (CC BY 4.0).
    </p>
  </div>
</section>

<style>
  .catchments-view {
    flex: 1;
    overflow-y: auto;
    background: #0b1120;
    color: #e2e8f0;
    padding: 16px 20px 28px;
  }

  .catchments-inner {
    max-width: 1080px;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .catchments-header {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: 12px;
  }

  h2 {
    margin: 0;
    font-size: 1.15rem;
    font-weight: 700;
    color: #f8fafc;
  }

  .subtitle {
    margin: 3px 0 0;
    font-size: 0.78rem;
    color: #94a3b8;
  }

  .controls-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .filter-pills {
    display: inline-flex;
    background: rgba(15, 23, 42, 0.9);
    border: 1px solid rgba(148, 163, 184, 0.22);
    border-radius: 8px;
    padding: 2px;
    gap: 2px;
  }

  .pill-btn {
    border: none;
    background: transparent;
    color: #94a3b8;
    font-size: 0.76rem;
    font-weight: 600;
    padding: 5px 10px;
    border-radius: 6px;
    cursor: pointer;
  }

  .pill-btn.active {
    background: #2563eb;
    color: #ffffff;
  }

  .search-input {
    background: rgba(15, 23, 42, 0.9);
    border: 1px solid rgba(148, 163, 184, 0.25);
    border-radius: 8px;
    color: #f1f5f9;
    font-size: 0.8rem;
    padding: 6px 10px;
    width: 210px;
  }

  .search-input::placeholder {
    color: #64748b;
  }

  .experimental-banner {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 9px 12px;
    border-radius: 10px;
    background: rgba(245, 158, 11, 0.1);
    border: 1px solid rgba(245, 158, 11, 0.35);
    color: #fde68a;
    font-size: 0.76rem;
    line-height: 1.45;
  }

  .exp-badge {
    flex-shrink: 0;
    font-size: 0.66rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(245, 158, 11, 0.22);
    border: 1px solid rgba(245, 158, 11, 0.5);
    color: #fef3c7;
    margin-top: 1px;
  }

  .table-wrap {
    border: 1px solid rgba(148, 163, 184, 0.18);
    border-radius: 12px;
    overflow: hidden;
    background: rgba(15, 23, 42, 0.72);
  }

  .catchments-table {
    width: 100%;
    border-collapse: collapse;
    font-variant-numeric: tabular-nums;
  }

  thead th {
    background: rgba(30, 41, 59, 0.85);
    border-bottom: 1px solid rgba(148, 163, 184, 0.2);
    padding: 8px 12px;
    text-align: left;
  }

  thead th.col-num {
    text-align: right;
  }

  .th-btn {
    border: none;
    background: transparent;
    color: #cbd5e1;
    font-size: 0.74rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    cursor: pointer;
    padding: 0;
  }

  .th-btn:hover {
    color: #ffffff;
  }

  .data-row {
    cursor: pointer;
    border-bottom: 1px solid rgba(148, 163, 184, 0.1);
    transition: background 0.12s ease;
  }

  .data-row:hover {
    background: rgba(51, 65, 85, 0.35);
  }

  .data-row.selected {
    background: rgba(37, 99, 235, 0.16);
  }

  td {
    padding: 9px 12px;
    font-size: 0.84rem;
  }

  .col-num {
    text-align: right;
    white-space: nowrap;
  }

  .col-num.strong {
    font-weight: 700;
  }

  .name-line {
    display: flex;
    align-items: center;
    gap: 7px;
  }

  .c-name {
    font-weight: 600;
    color: #f8fafc;
  }

  .c-meta {
    font-size: 0.72rem;
    color: #94a3b8;
    margin-top: 1px;
  }

  .group-badge {
    font-size: 0.65rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding: 1px 6px;
    border-radius: 999px;
    background: rgba(148, 163, 184, 0.18);
    color: #cbd5e1;
  }

  .group-badge.hydro {
    background: rgba(56, 189, 248, 0.18);
    color: #7dd3fc;
  }

  .peak-hr {
    font-size: 0.72rem;
    color: #94a3b8;
    margin-left: 4px;
  }

  .tone-dry {
    color: #94a3b8;
  }
  .tone-light {
    color: #93c5fd;
  }
  .tone-mod {
    color: #38bdf8;
  }
  .tone-heavy {
    color: #fbbf24;
  }

  .detail-row td {
    padding: 0;
    background: rgba(15, 23, 42, 0.95);
    border-bottom: 1px solid rgba(56, 189, 248, 0.35);
  }

  .detail-card {
    padding: 12px 16px 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .detail-top {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .detail-stats {
    display: flex;
    flex-wrap: wrap;
    gap: 14px;
    font-size: 0.78rem;
    color: #cbd5e1;
  }

  .map-jump-btn {
    border: 1px solid rgba(56, 189, 248, 0.45);
    background: rgba(56, 189, 248, 0.14);
    color: #7dd3fc;
    font-size: 0.78rem;
    font-weight: 600;
    padding: 5px 12px;
    border-radius: 7px;
    cursor: pointer;
  }

  .map-jump-btn:hover {
    background: rgba(56, 189, 248, 0.25);
    color: #e0f2fe;
  }

  .spark-header {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 6px;
    font-size: 0.74rem;
  }

  .spark-title {
    color: #94a3b8;
    font-weight: 600;
  }

  .spark-readout {
    color: #e2e8f0;
  }

  .spark-readout.muted {
    color: #64748b;
  }

  .sparkline {
    width: 100%;
    height: 76px;
    display: block;
    background: rgba(2, 6, 23, 0.55);
    border-radius: 6px;
    border: 1px solid rgba(148, 163, 184, 0.14);
  }

  .spark-axis {
    display: flex;
    justify-content: space-between;
    font-size: 0.68rem;
    color: #64748b;
  }

  .disclaimer-note {
    margin: 2px 0 0;
    font-size: 0.72rem;
    color: #64748b;
    line-height: 1.45;
  }

  @media (max-width: 640px) {
    .catchments-view {
      padding: 12px 10px 24px;
    }
    .hide-xs {
      display: none;
    }
    .search-input {
      width: 100%;
    }
    td,
    thead th {
      padding: 8px 8px;
    }
  }
</style>
