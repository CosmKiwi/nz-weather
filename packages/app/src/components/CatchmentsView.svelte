<script lang="ts">
  import {
    columnFilteringFeature,
    columnVisibilityFeature,
    createExpandedRowModel,
    createFilteredRowModel,
    createSortedRowModel,
    createTable,
    filterFns,
    globalFilteringFeature,
    rowExpandingFeature,
    rowSortingFeature,
    sortFns,
    tableFeatures,
    type ColumnDef,
    type SortingState,
  } from "@tanstack/svelte-table";
  import type { CatchmentForecast, CatchmentsPayload } from "@cosmkiwi/nz-weather";
  import {
    buildCatchmentTableRows,
    computeCatchmentKpis,
    type CatchmentChartMetric,
    type CatchmentFilterGroup,
    type CatchmentTableGrouping,
    type CatchmentTableRow,
  } from "../time/catchment-analytics.ts";
  import CatchmentsChart from "./CatchmentsChart.svelte";

  export type { CatchmentFilterGroup, CatchmentTableGrouping, CatchmentChartMetric };

  interface Props {
    payload: CatchmentsPayload;
    selectedId: string | null;
    groupFilter?: CatchmentFilterGroup;
    grouping?: CatchmentTableGrouping;
    chartMetric?: CatchmentChartMetric;
    sorting?: SortingState;
    searchQuery?: string;
    onSelectCatchment: (id: string | null) => void;
    onViewOnMap: (catchment: CatchmentForecast, targetHour?: number) => void;
  }

  let {
    payload,
    selectedId,
    groupFilter = $bindable<CatchmentFilterGroup>("all"),
    grouping = $bindable<CatchmentTableGrouping>("flat"),
    chartMetric = $bindable<CatchmentChartMetric>("rainMm"),
    sorting = $bindable<SortingState>([]),
    searchQuery = $bindable<string>(""),
    onSelectCatchment,
    onViewOnMap,
  }: Props = $props();

  let hoveredBarIdx = $state<number | null>(null);
  let selectedBarIdx = $state<number | null>(null);
  let expandedCatchmentIds = $state<Record<string, boolean>>({});
  let rainWatchOnly = $state(false);
  let showColumnMenu = $state(false);
  let copiedTsv = $state(false);

  function isRainWatchBasin(c: { h72?: number; h240?: number; totalsMm?: { h72: number; h240: number } }): boolean {
    const h72 = c.totalsMm ? c.totalsMm.h72 : (c.h72 ?? 0);
    const h240 = c.totalsMm ? c.totalsMm.h240 : (c.h240 ?? 0);
    return h72 >= 25 || h240 >= 50;
  }

  // Keep selectedId expanded if set externally (e.g. clicking a chart bar or returning from Map)
  $effect(() => {
    if (selectedId && !expandedCatchmentIds[selectedId]) {
      expandedCatchmentIds = { ...expandedCatchmentIds, [selectedId]: true };
    }
  });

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

  const filteredCatchments = $derived.by(() =>
    groupFilter === "all"
      ? payload.catchments
      : payload.catchments.filter((c) => c.group === groupFilter),
  );

  const kpis = $derived(computeCatchmentKpis(filteredCatchments));
  const tableCatchments = $derived(
    rainWatchOnly ? filteredCatchments.filter((c) => isRainWatchBasin(c)) : filteredCatchments,
  );
  const tableRows = $derived(buildCatchmentTableRows(tableCatchments, grouping));

  const features = tableFeatures({
    columnVisibilityFeature,
    columnFilteringFeature,
    globalFilteringFeature,
    rowExpandingFeature,
    rowSortingFeature,
    filterFns,
    sortFns,
    filteredRowModel: createFilteredRowModel(),
    sortedRowModel: createSortedRowModel(),
    expandedRowModel: createExpandedRowModel(),
  });

  const columns: ColumnDef<typeof features, CatchmentTableRow, unknown>[] = [
    {
      accessorKey: "name",
      id: "name",
      header: "Catchment",
      enableHiding: false,
    },
    {
      accessorKey: "h24",
      id: "h24",
      header: "24h mm",
    },
    {
      accessorKey: "h72",
      id: "h72",
      header: "72h mm",
    },
    {
      accessorKey: "h120",
      id: "h120",
      header: "5d mm",
    },
    {
      accessorKey: "h240",
      id: "h240",
      header: "10d mm",
    },
    {
      accessorKey: "vol72Mm3",
      id: "vol72Mm3",
      header: "72h Vol",
    },
    {
      accessorKey: "exclusiveVol72Mm3",
      id: "exclusiveVol72Mm3",
      header: "Excl. 72h Vol",
    },
    {
      accessorKey: "peak3hMm",
      id: "peak3hMm",
      header: "Peak 3h",
    },
    {
      accessorKey: "peakRateM3s",
      id: "peakRateM3s",
      header: "Peak m³/s",
    },
    {
      accessorKey: "meanTemp24hC",
      id: "meanTemp24hC",
      header: "24h °C",
      sortUndefined: "last",
    },
  ];

  const table = createTable({
    features,
    columns,
    get data() {
      return tableRows;
    },
    getSubRows: (row) => row.subRows,
    globalFilterFn: (row, _columnId, filterValue) => {
      const q = fold(String(filterValue ?? ""));
      if (!q) return true;
      const r = row.original;
      return (
        fold(r.name).includes(q) ||
        fold(r.region).includes(q) ||
        fold(r.id).includes(q) ||
        fold(r.schemeName).includes(q)
      );
    },
    autoResetExpanded: false,
    state: {
      get sorting() {
        return sorting;
      },
      get globalFilter() {
        return searchQuery;
      },
    },
    onSortingChange: (updater) => {
      sorting = typeof updater === "function" ? updater(sorting) : updater;
    },
    onGlobalFilterChange: (updater) => {
      const next = typeof updater === "function" ? updater(searchQuery) : updater;
      searchQuery = String(next ?? "");
    },
    initialState: {
      columnVisibility: {
        h120: false,
        exclusiveVol72Mm3: false,
        peakRateM3s: false,
      },
    },
  });

  const displayRows = $derived.by(() => {
    void tableRows;
    void sorting;
    void searchQuery;
    void table.atoms.expanded?.get();
    void table.atoms.columnVisibility?.get();
    return table.getRowModel().rows;
  });

  const visibleColumns = $derived.by(() => {
    void table.atoms.columnVisibility?.get();
    return table.getVisibleLeafColumns();
  });

  const isAllExpanded = $derived.by(() => {
    if (grouping === "scheme") {
      void table.atoms.expanded?.get();
      return table.getIsAllRowsExpanded();
    }
    const leafIds = displayRows
      .filter((r) => r.original.rowKind === "catchment")
      .map((r) => r.original.id);
    return leafIds.length > 0 && leafIds.every((id) => Boolean(expandedCatchmentIds[id]));
  });

  function toggleExpandAll() {
    if (grouping === "scheme") {
      table.toggleAllRowsExpanded();
      return;
    }
    if (isAllExpanded) {
      expandedCatchmentIds = {};
      onSelectCatchment(null);
    } else {
      const next: Record<string, boolean> = {};
      for (const r of displayRows) {
        if (r.original.rowKind === "catchment") next[r.original.id] = true;
      }
      expandedCatchmentIds = next;
    }
  }

  function handleChartSelectCatchment(catchmentId: string, scrollIntoView = false) {
    const match = filteredCatchments.find((c) => c.id === catchmentId);
    if (rainWatchOnly && match && !isRainWatchBasin(match)) {
      rainWatchOnly = false;
    }
    expandedCatchmentIds = { ...expandedCatchmentIds, [catchmentId]: true };
    onSelectCatchment(catchmentId);
    if (grouping === "scheme" && match) {
      // Ensure parent scheme row is expanded so the basin is visible
      for (const r of table.getCoreRowModel().rows) {
        if (r.original.subRows?.some((s) => s.id === catchmentId) && !r.getIsExpanded()) {
          r.toggleExpanded(true);
        }
      }
    }
    if (scrollIntoView) {
      requestAnimationFrame(() => {
        const el = document.querySelector(`tr[data-catchment-id="${catchmentId}"]`);
        el?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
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

  function formatRawExportCell(colId: string, row: CatchmentTableRow): string {
    switch (colId) {
      case "name":
        return row.name;
      case "h24":
        return row.h24.toFixed(1);
      case "h72":
        return row.h72.toFixed(1);
      case "h120":
        return row.h120.toFixed(1);
      case "h240":
        return row.h240.toFixed(1);
      case "vol72Mm3":
        return row.vol72Mm3.toFixed(1);
      case "exclusiveVol72Mm3":
        return row.exclusiveVol72Mm3.toFixed(1);
      case "peak3hMm":
        return row.peak3hMm.toFixed(1);
      case "peakRateM3s":
        return row.peakRateM3s.toFixed(1);
      case "meanTemp24hC":
        return row.meanTemp24hC !== null ? row.meanTemp24hC.toFixed(1) : "";
      default:
        return "";
    }
  }

  function buildDelimitedText(delimiter: "\t" | ","): string {
    const cols = table.getVisibleLeafColumns();
    const esc = (val: string) => {
      if (delimiter === ",") {
        return /[",\n]/.test(val) ? `"${val.replace(/"/g, '""')}"` : val;
      }
      return val.replace(/[\t\r\n]+/g, " ");
    };
    const headers = [
      ...cols.map((c) => esc(String(c.columnDef.header ?? c.id))),
      esc("Parent ID"),
      esc("Group"),
      esc("Region"),
      esc("Area (km2)"),
      esc("Exclusive Area (km2)"),
      esc("Excl. 72h Vol (Mm3)"),
      esc("Peak Hour (+h)"),
    ];
    const body = displayRows.map((r) => {
      const o = r.original;
      return [
        ...cols.map((c) => esc(formatRawExportCell(c.id, o))),
        esc(o.parentId ?? ""),
        esc(o.rowKind === "scheme" ? "scheme" : o.group),
        esc(o.region),
        esc(String(o.areaKm2)),
        esc(String(o.exclusiveAreaKm2)),
        esc(o.exclusiveVol72Mm3.toFixed(1)),
        esc(String(o.peak3hHour)),
      ].join(delimiter);
    });
    return [headers.join(delimiter), ...body].join("\n");
  }

  async function copyTsv() {
    const tsv = buildDelimitedText("\t");
    try {
      await navigator.clipboard.writeText(tsv);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = tsv;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    copiedTsv = true;
    setTimeout(() => {
      copiedTsv = false;
    }, 1800);
  }

  function exportCsv() {
    const csv = buildDelimitedText(",");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nz-weather-catchments-${payload.runId}-${groupFilter}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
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
      </div>
    </div>

    <div class="experimental-banner" role="note">
      <span class="exp-badge">Experimental</span>
      <span>
        Area-weighted 0.25° NOAA GFS synoptic model estimates — not terrain-adjusted orographic rainfall,
        observed river flows, or official flood warnings. Consult MetService or your regional council for official alerts.
      </span>
    </div>

    <!-- 4 Headline KPI Cards (reactive to All | Hydro | River) -->
    <div class="kpi-grid">
      <button
        type="button"
        class="kpi-card kpi-interactive"
        disabled={!kpis.wettestBasin}
        title={kpis.wettestBasin ? `Jump to ${kpis.wettestBasin.name} in table` : undefined}
        onclick={() => {
          if (kpis.wettestBasin) handleChartSelectCatchment(kpis.wettestBasin.id, true);
        }}
      >
        <div class="kpi-label">Wettest Basin (10d)</div>
        {#if kpis.wettestBasin}
          <div class="kpi-val tone-mod">{kpis.wettestBasin.h240.toFixed(1)} mm</div>
          <div class="kpi-sub">
            <strong>{kpis.wettestBasin.name}</strong> · 72h {kpis.wettestBasin.h72.toFixed(1)} mm
          </div>
        {:else}
          <div class="kpi-val">—</div>
        {/if}
      </button>

      <div class="kpi-card">
        <div class="kpi-label">
          {groupFilter === "hydro" ? "Hydro" : groupFilter === "river" ? "River" : "Total"} Rain Volume (72h)
        </div>
        <div class="kpi-val tone-light">
          ~{kpis.rainVolume72hMm3 >= 100
            ? Math.round(kpis.rainVolume72hMm3).toLocaleString()
            : kpis.rainVolume72hMm3.toFixed(1)} Mm³
        </div>
        <div class="kpi-sub">
          Non-overlapping across {kpis.rainVolumeBasinCount} top-level basins
        </div>
      </div>

      <button
        type="button"
        class="kpi-card kpi-interactive"
        disabled={!kpis.peakRainInput}
        title={kpis.peakRainInput ? `Jump to ${kpis.peakRainInput.name} in table` : undefined}
        onclick={() => {
          if (kpis.peakRainInput) handleChartSelectCatchment(kpis.peakRainInput.id, true);
        }}
      >
        <div class="kpi-label">Peak 3h Rain Input</div>
        {#if kpis.peakRainInput}
          <div class="kpi-val tone-heavy">
            {kpis.peakRainInput.rateM3s >= 10
              ? Math.round(kpis.peakRainInput.rateM3s).toLocaleString()
              : kpis.peakRainInput.rateM3s.toFixed(1)} m³/s
          </div>
          <div class="kpi-sub">
            <strong>{kpis.peakRainInput.name}</strong> · {kpis.peakRainInput.peak3hMm.toFixed(1)} mm (+{kpis.peakRainInput.peak3hHour}h)
          </div>
        {:else}
          <div class="kpi-val">—</div>
        {/if}
      </button>

      <button
        type="button"
        class="kpi-card kpi-interactive"
        class:kpi-watch-active={rainWatchOnly}
        disabled={kpis.activeWatchCount === 0 && !rainWatchOnly}
        aria-pressed={rainWatchOnly}
        title={rainWatchOnly ? "Click to show all basins" : "Click to filter table to active rain watch basins"}
        onclick={() => (rainWatchOnly = !rainWatchOnly)}
      >
        <div class="kpi-label">Active Rain Watch</div>
        <div class="kpi-val" class:tone-heavy={kpis.activeWatchCount > 0}>
          {kpis.activeWatchCount} <span class="kpi-of">/ {kpis.totalBasinCount}</span>
        </div>
        <div class="kpi-sub">
          {#if rainWatchOnly}
            <strong class="watch-clear-hint">Filtered · click to clear</strong>
          {:else}
            ≥25mm (72h) or ≥50mm (10d){#if kpis.meanTemp24hC !== null} · Avg {kpis.meanTemp24hC.toFixed(1)}°C{/if}
          {/if}
        </div>
      </button>
    </div>

    <!-- High-signal @tanstack/charts 1.6 Stacked Basin Bar Chart -->
    <CatchmentsChart
      catchments={filteredCatchments}
      bind:metric={chartMetric}
      onSelectCatchment={handleChartSelectCatchment}
    />

    <!-- Wellies-aligned @tanstack/svelte-table v9 Card -->
    <div class="table-card">
      <div class="table-toolbar">
        <div class="toolbar-left">
          <div class="search-wrap">
            <svg class="search-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
              <circle cx="7" cy="7" r="4.8" />
              <path d="M10.7 10.7L14 14" stroke-linecap="round" />
            </svg>
            <input
              type="search"
              class="search-input"
              placeholder="Filter rows…"
              value={searchQuery}
              oninput={(e) => table.setGlobalFilter((e.currentTarget as HTMLInputElement).value)}
              aria-label="Filter catchments"
            />
          </div>

          <div class="filter-pills compact" role="group" aria-label="Table grouping">
            <button
              type="button"
              class="pill-btn"
              class:active={grouping === "flat"}
              onclick={() => (grouping = "flat")}
            >
              Flat
            </button>
            <button
              type="button"
              class="pill-btn"
              class:active={grouping === "scheme"}
              onclick={() => (grouping = "scheme")}
            >
              By Scheme
            </button>
          </div>

          <button type="button" class="tb-btn" onclick={toggleExpandAll}>
            {isAllExpanded ? "Collapse All" : "Expand All"}
          </button>

          <button
            type="button"
            class="tb-btn"
            class:active={sorting.length === 0}
            title="Sort North → South (default geographic order)"
            onclick={() => (sorting = [])}
          >
            N→S
          </button>
        </div>

        <div class="toolbar-right">
          <div class="col-menu-wrap">
            <button
              type="button"
              class="tb-btn"
              class:active={showColumnMenu}
              onclick={() => (showColumnMenu = !showColumnMenu)}
              aria-expanded={showColumnMenu}
            >
              Columns
            </button>
            {#if showColumnMenu}
              <div class="col-menu" role="menu">
                {#each table.getAllLeafColumns().filter((c) => c.getCanHide()) as col (col.id)}
                  <label class="col-menu-item">
                    <input
                      type="checkbox"
                      checked={col.getIsVisible()}
                      onchange={() => col.toggleVisibility()}
                    />
                    <span>{String(col.columnDef.header ?? col.id)}</span>
                  </label>
                {/each}
              </div>
            {/if}
          </div>

          <button type="button" class="tb-btn" class:copied={copiedTsv} onclick={() => void copyTsv()}>
            {copiedTsv ? "Copied ✓" : "Copy TSV"}
          </button>
          <button type="button" class="tb-btn primary" onclick={exportCsv}>
            Export CSV
          </button>
        </div>
      </div>

      <div class="table-wrap">
        <table class="catchments-table">
          <thead>
            {#each table.getHeaderGroups() as hg (hg.id)}
              <tr>
                {#each hg.headers as header (header.id)}
                  {@const isName = header.column.id === "name"}
                  {@const sortDir = header.column.getIsSorted()}
                  <th class={isName ? "col-name" : "col-num"}>
                    <button
                      type="button"
                      class="th-btn"
                      onclick={header.column.getToggleSortingHandler()}
                    >
                      <span>{String(header.column.columnDef.header ?? header.column.id)}</span>
                      <span class="sort-ind" aria-hidden="true">
                        {sortDir === "asc" ? "▲" : sortDir === "desc" ? "▼" : "↕"}
                      </span>
                    </button>
                  </th>
                {/each}
              </tr>
            {/each}
          </thead>
          <tbody>
            {#each displayRows as row (row.id)}
              {@const o = row.original}
              {@const isScheme = o.rowKind === "scheme"}
              {@const isExpanded = isScheme ? row.getIsExpanded() : Boolean(expandedCatchmentIds[o.id])}
              <tr
                data-catchment-id={!isScheme ? o.id : undefined}
                class="data-row"
                class:scheme-row={isScheme}
                class:child-row={row.depth > 0}
                class:selected={isExpanded}
                onclick={() => {
                  if (isScheme) {
                    row.toggleExpanded();
                  } else {
                    hoveredBarIdx = null;
                    selectedBarIdx = null;
                    const nextOpen = !expandedCatchmentIds[o.id];
                    expandedCatchmentIds = { ...expandedCatchmentIds, [o.id]: nextOpen };
                    onSelectCatchment(nextOpen ? o.id : selectedId === o.id ? null : selectedId);
                  }
                }}
              >
                {#each visibleColumns as col (col.id)}
                  {#if col.id === "name"}
                    <td class="col-name" style:padding-left={row.depth > 0 ? "28px" : undefined}>
                      <div class="name-line">
                        <span class="expand-chev" class:open={isExpanded} aria-hidden="true">›</span>
                        <span class="c-name">{o.name}</span>
                        {#if isScheme}
                          <span class="scheme-count">({o.subRows?.length ?? 0})</span>
                        {:else}
                          <span class="group-badge" class:hydro={o.group === "hydro"}>
                            {o.group === "hydro" ? "Hydro" : "River"}
                          </span>
                          {#if isRainWatchBasin(o)}
                            <span class="watch-badge" title="Active Rain Watch: ≥25 mm (72h) or ≥50 mm (10d)">
                              Watch
                            </span>
                          {/if}
                        {/if}
                      </div>
                      <div class="c-meta">
                        {o.region} · {o.areaKm2.toLocaleString()} km²
                      </div>
                    </td>
                  {:else if col.id === "h24"}
                    <td class="col-num {rainToneClass(o.h24, '24h')}">{o.h24.toFixed(1)}</td>
                  {:else if col.id === "h72"}
                    <td class="col-num strong {rainToneClass(o.h72, '72h')}">{o.h72.toFixed(1)}</td>
                  {:else if col.id === "h120"}
                    <td class="col-num {rainToneClass(o.h120, '240h')}">{o.h120.toFixed(1)}</td>
                  {:else if col.id === "h240"}
                    <td class="col-num {rainToneClass(o.h240, '240h')}">{o.h240.toFixed(1)}</td>
                  {:else if col.id === "vol72Mm3"}
                    <td class="col-num">
                      {o.vol72Mm3 >= 10 ? Math.round(o.vol72Mm3).toLocaleString() : o.vol72Mm3.toFixed(1)} Mm³
                    </td>
                  {:else if col.id === "exclusiveVol72Mm3"}
                    <td class="col-num">
                      {o.exclusiveVol72Mm3 >= 10 ? Math.round(o.exclusiveVol72Mm3).toLocaleString() : o.exclusiveVol72Mm3.toFixed(1)} Mm³
                    </td>
                  {:else if col.id === "peak3hMm"}
                    <td class="col-num">
                      <span>{o.peak3hMm.toFixed(1)}</span>
                      <span class="peak-hr">+{o.peak3hHour}h</span>
                    </td>
                  {:else if col.id === "peakRateM3s"}
                    <td class="col-num">
                      {o.peakRateM3s >= 10 ? Math.round(o.peakRateM3s).toLocaleString() : o.peakRateM3s.toFixed(1)}
                    </td>
                  {:else if col.id === "meanTemp24hC"}
                    <td class="col-num">
                      {o.meanTemp24hC !== null ? `${o.meanTemp24hC.toFixed(1)}°` : "—"}
                    </td>
                  {/if}
                {/each}
              </tr>

              {#if !isScheme && isExpanded && o.catchment}
                {@const c = o.catchment}
                {@const maxBar = Math.max(5, ...c.precipMm)}
                {@const barCount = Math.max(1, c.precipMm.length)}
                {@const lockedIdx = selectedId === c.id && selectedBarIdx !== null && selectedBarIdx < c.precipMm.length ? selectedBarIdx : null}
                {@const activeBarIdx = hoveredBarIdx !== null && hoveredBarIdx < c.precipMm.length ? hoveredBarIdx : lockedIdx}
                {@const targetMapHour = lockedIdx !== null ? (payload.hours[lockedIdx] ?? c.peak3hHour) : c.peak3hHour}
                <tr class="detail-row">
                  <td colspan={visibleColumns.length}>
                    <div class="detail-card">
                      <div class="detail-top">
                        <div class="detail-stats">
                          <span><strong>5-day:</strong> {c.totalsMm.h120.toFixed(1)} mm</span>
                          <span><strong>Peak 3h:</strong> {c.peak3hMm.toFixed(1)} mm ({formatStepNzTime(c.peak3hHour)})</span>
                          <span><strong>Peak Input:</strong> {o.peakRateM3s >= 10 ? Math.round(o.peakRateM3s).toLocaleString() : o.peakRateM3s.toFixed(1)} m³/s</span>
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
                        <line x1="0" y1="38" x2="640" y2="38" stroke="rgba(148,163,184,0.16)" stroke-dasharray="3 3" />
                        {#each c.precipMm as mm, i}
                          {@const bw = 640 / barCount}
                          {@const bh = Math.max(mm > 0 ? 2 : 1, (mm / maxBar) * 66)}
                          {@const isBarLocked = lockedIdx === i}
                          {@const isBarActive = activeBarIdx === i}
                          {#if isBarLocked}
                            <rect x={i * bw} y="0" width={bw} height="76" fill="rgba(56, 189, 248, 0.2)" />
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
                              onSelectCatchment(c.id);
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
    max-width: 1120px;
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

  .filter-pills.compact .pill-btn {
    font-size: 0.72rem;
    padding: 4px 8px;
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

  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
  }

  .kpi-card {
    border: 1px solid rgba(148, 163, 184, 0.18);
    border-radius: 12px;
    background: rgba(15, 23, 42, 0.78);
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    text-align: left;
  }

  .kpi-interactive {
    cursor: pointer;
    transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
  }

  .kpi-interactive:hover:not(:disabled) {
    border-color: rgba(56, 189, 248, 0.5);
    background: rgba(30, 41, 59, 0.85);
  }

  .kpi-interactive:disabled {
    cursor: default;
  }

  .kpi-watch-active {
    border-color: rgba(245, 158, 11, 0.85);
    background: rgba(245, 158, 11, 0.12);
    box-shadow: 0 0 0 1px rgba(245, 158, 11, 0.45);
  }

  .watch-clear-hint {
    color: #fcd34d;
  }

  .kpi-label {
    font-size: 0.68rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #94a3b8;
  }

  .kpi-val {
    font-size: 1.35rem;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
    color: #f8fafc;
    line-height: 1.15;
  }

  .kpi-of {
    font-size: 0.9rem;
    font-weight: 600;
    color: #64748b;
  }

  .kpi-sub {
    font-size: 0.71rem;
    color: #94a3b8;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .kpi-sub strong {
    color: #cbd5e1;
  }

  .table-card {
    border: 1px solid rgba(148, 163, 184, 0.18);
    border-radius: 12px;
    background: rgba(15, 23, 42, 0.72);
    padding: 12px 14px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .table-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .toolbar-left,
  .toolbar-right {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .search-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
  }

  .search-icon {
    position: absolute;
    left: 9px;
    color: #64748b;
    pointer-events: none;
  }

  .search-input {
    background: rgba(2, 6, 23, 0.75);
    border: 1px solid rgba(148, 163, 184, 0.25);
    border-radius: 8px;
    color: #f1f5f9;
    font-size: 0.76rem;
    padding: 5px 10px 5px 27px;
    width: 190px;
  }

  .search-input::placeholder {
    color: #64748b;
  }

  .tb-btn {
    border: 1px solid rgba(148, 163, 184, 0.25);
    background: rgba(2, 6, 23, 0.75);
    color: #cbd5e1;
    font-size: 0.73rem;
    font-weight: 600;
    padding: 5px 10px;
    border-radius: 8px;
    cursor: pointer;
    transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
  }

  .tb-btn:hover {
    border-color: rgba(148, 163, 184, 0.5);
    color: #ffffff;
  }

  .tb-btn.active {
    border-color: rgba(56, 189, 248, 0.6);
    color: #7dd3fc;
  }

  .tb-btn.copied {
    border-color: rgba(52, 211, 153, 0.6);
    color: #6ee7b7;
  }

  .tb-btn.primary {
    background: #2563eb;
    border-color: #3b82f6;
    color: #ffffff;
  }

  .tb-btn.primary:hover {
    background: #1d4ed8;
  }

  .col-menu-wrap {
    position: relative;
  }

  .col-menu {
    position: absolute;
    right: 0;
    top: calc(100% + 6px);
    z-index: 40;
    min-width: 150px;
    background: rgba(15, 23, 42, 0.98);
    border: 1px solid rgba(148, 163, 184, 0.3);
    border-radius: 10px;
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    box-shadow: 0 12px 28px rgba(0, 0, 0, 0.55);
  }

  .col-menu-item {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 0.74rem;
    color: #e2e8f0;
    cursor: pointer;
    user-select: none;
  }

  .table-wrap {
    border: 1px solid rgba(148, 163, 184, 0.14);
    border-radius: 10px;
    overflow-x: auto;
  }

  .catchments-table {
    width: 100%;
    border-collapse: collapse;
    font-variant-numeric: tabular-nums;
  }

  thead th {
    background: rgba(30, 41, 59, 0.85);
    border-bottom: 1px solid rgba(148, 163, 184, 0.2);
    padding: 8px 10px;
    text-align: left;
    white-space: nowrap;
  }

  thead th.col-num {
    text-align: right;
  }

  .th-btn {
    border: none;
    background: transparent;
    color: #cbd5e1;
    font-size: 0.72rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    cursor: pointer;
    padding: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .th-btn:hover {
    color: #ffffff;
  }

  .sort-ind {
    font-size: 0.64rem;
    opacity: 0.7;
  }

  .data-row {
    cursor: pointer;
    border-bottom: 1px solid rgba(148, 163, 184, 0.1);
    transition: background 0.12s ease;
  }

  .data-row:hover {
    background: rgba(51, 65, 85, 0.35);
  }

  .data-row.scheme-row {
    background: rgba(30, 41, 59, 0.45);
  }

  .data-row.child-row {
    background: rgba(2, 6, 23, 0.32);
  }

  .data-row.selected {
    background: rgba(37, 99, 235, 0.16);
  }

  td {
    padding: 8px 10px;
    font-size: 0.82rem;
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
    gap: 6px;
  }

  .expand-chev {
    display: inline-block;
    width: 12px;
    font-size: 0.95rem;
    line-height: 1;
    color: #64748b;
    transition: transform 0.14s ease, color 0.14s ease;
    text-align: center;
  }

  .expand-chev.open {
    transform: rotate(90deg);
    color: #38bdf8;
  }

  .c-name {
    font-weight: 600;
    color: #f8fafc;
  }

  .scheme-count {
    font-size: 0.72rem;
    color: #94a3b8;
  }

  .c-meta {
    font-size: 0.7rem;
    color: #94a3b8;
    margin-top: 1px;
    padding-left: 18px;
  }

  .group-badge {
    font-size: 0.63rem;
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

  .watch-badge {
    font-size: 0.62rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding: 1px 6px;
    border-radius: 999px;
    background: rgba(245, 158, 11, 0.2);
    border: 1px solid rgba(245, 158, 11, 0.45);
    color: #fcd34d;
  }

  .peak-hr {
    font-size: 0.7rem;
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
    font-size: 0.76rem;
    color: #cbd5e1;
  }

  .map-jump-btn {
    border: 1px solid rgba(56, 189, 248, 0.45);
    background: rgba(56, 189, 248, 0.14);
    color: #7dd3fc;
    font-size: 0.76rem;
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

  @media (max-width: 900px) {
    .kpi-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  @media (max-width: 640px) {
    .catchments-view {
      padding: 12px 10px 24px;
    }
    .kpi-grid {
      grid-template-columns: 1fr;
    }
    .search-input {
      width: 150px;
    }
    td,
    thead th {
      padding: 7px 7px;
    }
  }
</style>
