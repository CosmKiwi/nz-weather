<script lang="ts">
  import { barY, defineChart, group, stack } from "@tanstack/charts";
  import { scaleBand } from "@tanstack/charts/scales/band";
  import { scaleLinear } from "@tanstack/charts/scales/linear";
  import { tooltip } from "@tanstack/charts/tooltip";
  import { Chart, type ChartTooltipBodySnippetContext } from "@tanstack/charts/svelte";
  import type { CatchmentForecast } from "@cosmkiwi/nz-weather";
  import {
    buildCatchmentChartData,
    CHART_SERIES_COLORS,
    CHART_SERIES_ORDER,
    type CatchmentChartDatum,
    type CatchmentChartMetric,
  } from "../time/catchment-analytics.ts";

  interface Props {
    catchments: readonly CatchmentForecast[];
    metric?: CatchmentChartMetric;
    onSelectCatchment?: (catchmentId: string) => void;
  }

  let {
    catchments,
    metric = $bindable<CatchmentChartMetric>("rainMm"),
    onSelectCatchment,
  }: Props = $props();

  let stackMode = $state<"stacked" | "grouped">("stacked");
  let activeHoverCatchmentId: string | null = null;

  const isMultiSeries = $derived(metric !== "peakRateM3s");
  const chartData = $derived(buildCatchmentChartData(catchments, metric, 14));

  const metricMeta = $derived.by(() => {
    if (metric === "rainMm") {
      return {
        title: "10-Day Catchment Rainfall Breakdown",
        axisLabel: "Rainfall (mm)",
        unit: "mm",
        format: (v: number) => `${v.toFixed(1)} mm`,
      };
    }
    if (metric === "volumeMm3") {
      return {
        title: "10-Day Catchment Rain Volume (Area × Rain)",
        axisLabel: "Volume (Mm³)",
        unit: "Mm³",
        format: (v: number) => `${v >= 10 ? Math.round(v) : v.toFixed(1)} Mm³`,
      };
    }
    return {
      title: "Peak 3-Hour Volumetric Rain Input Rate",
      axisLabel: "Peak Rate (m³/s)",
      unit: "m³/s",
      format: (v: number) => `${v >= 10 ? Math.round(v).toLocaleString() : v.toFixed(1)} m³/s`,
    };
  });

  const chartDefinition = $derived.by(() => {
    const rows = chartData;
    const multi = isMultiSeries;
    const mode = stackMode;
    const yLabel = metricMeta.axisLabel;

    const barMark = multi
      ? barY(rows, {
          x: "category",
          y: "value",
          z: "series",
          color: "series",
          fill: (d) => CHART_SERIES_COLORS[d.series] ?? "#38bdf8",
          key: "id",
          layout: mode === "stacked" ? stack() : group({ padding: 0.08 }),
          radius: mode === "stacked" ? { end: 3 } : { end: 4 },
          maxThickness: 38,
        })
      : barY(rows, {
          x: "category",
          y: "value",
          key: "id",
          fill: "#38bdf8",
          radius: { end: 4 },
          maxThickness: 40,
        });

    const catCount = new Set(rows.map((r) => r.category)).size;
    return defineChart({
      marks: [barMark],
      scales: {
        x: {
          scale: () => scaleBand<string>().padding(0.24),
          axis: {
            ticks: {
              format: (v: string) => {
                const s = String(v);
                return s.length > 13 ? `${s.slice(0, 12)}…` : s;
              },
            },
            ...(catCount > 6 ? { tickLabels: { rotate: -30 } } : {}),
          },
        },
        y: {
          scale: scaleLinear,
          grid: true,
          axis: {
            label: yLabel,
            ticks: {
              format: (v: number) => {
                const n = Number(v);
                if (!Number.isFinite(n)) return String(v);
                if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
                return String(Math.round(n * 10) / 10);
              },
            },
          },
        },
      },
      theme: {
        foreground: "#e2e8f0",
        muted: "#94a3b8",
        grid: "#1e293b",
        background: "transparent",
        palette: ["#38bdf8", "#818cf8", "#f59e0b"],
      },
      focus: multi ? "group-x" : "nearest-x",
      tooltip: {
        use: tooltip,
        placement: ["right", "left", "top"],
        offset: 20,
      },
    });
  });

  function trackHoveredBasin(datum: CatchmentChartDatum | undefined): string {
    activeHoverCatchmentId = datum?.catchmentId ?? null;
    return "";
  }
</script>

{#snippet customTooltip(ctx: ChartTooltipBodySnippetContext<CatchmentChartDatum>)}
  {@const first = ctx.primaryPoint?.datum ?? ctx.points[0]?.datum}
  {trackHoveredBasin(first)}
  <div class="tc-tooltip">
    <div class="tc-tt-title">
      {String(ctx.primaryPoint?.xValue ?? ctx.points[0]?.xValue ?? "")}
      {#if first}
        <span class="tc-tt-area">{first.areaKm2.toLocaleString()} km²</span>
      {/if}
    </div>
    <div class="tc-tt-rows">
      {#each ctx.points as pt (pt.datum.id)}
        <div class="tc-tt-row">
          <span class="tc-tt-series">
            <span
              class="tc-tt-dot"
              style:background={CHART_SERIES_COLORS[pt.datum.series] ?? "#38bdf8"}
            ></span>
            {pt.datum.series}
          </span>
          <strong class="tc-tt-val">{metricMeta.format(pt.datum.value)}</strong>
        </div>
      {/each}
    </div>
    {#if first}
      <div class="tc-tt-foot">
        <span>10d: {first.h240.toFixed(1)} mm</span>
        <span>· Peak 3h: {first.peak3hMm.toFixed(1)} mm (+{first.peak3hHour}h)</span>
      </div>
      {#if onSelectCatchment}
        <div class="tc-tt-hint">Click bar to inspect in table</div>
      {/if}
    {/if}
  </div>
{/snippet}

<div class="chart-card">
  <div class="chart-head">
    <div>
      <h3 class="chart-title">{metricMeta.title}</h3>
      <p class="chart-sub">Top {Math.min(14, catchments.length)} basins · hover for breakdown, click bar to expand</p>
    </div>
    <div class="chart-controls">
      <div class="seg-pills" role="group" aria-label="Chart metric">
        <button
          type="button"
          class="seg-pill"
          class:active={metric === "rainMm"}
          onclick={() => (metric = "rainMm")}
        >
          Rainfall (mm)
        </button>
        <button
          type="button"
          class="seg-pill"
          class:active={metric === "volumeMm3"}
          onclick={() => (metric = "volumeMm3")}
        >
          Volume (Mm³)
        </button>
        <button
          type="button"
          class="seg-pill"
          class:active={metric === "peakRateM3s"}
          onclick={() => (metric = "peakRateM3s")}
        >
          Peak Rate (m³/s)
        </button>
      </div>
      {#if isMultiSeries}
        <div class="seg-pills" role="group" aria-label="Stack mode">
          <button
            type="button"
            class="seg-pill"
            class:active={stackMode === "stacked"}
            onclick={() => (stackMode = "stacked")}
          >
            Stacked
          </button>
          <button
            type="button"
            class="seg-pill"
            class:active={stackMode === "grouped"}
            onclick={() => (stackMode = "grouped")}
          >
            Grouped
          </button>
        </div>
      {/if}
    </div>
  </div>

  {#if isMultiSeries}
    <div class="chart-legend">
      {#each CHART_SERIES_ORDER as s}
        <span class="legend-item">
          <span class="legend-dot" style:background={CHART_SERIES_COLORS[s]}></span>
          {s}
        </span>
      {/each}
    </div>
  {/if}

  {#if chartData.length === 0}
    <div class="chart-empty">No catchments match the active filter.</div>
  {:else}
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="chart-canvas-wrap"
      onclick={() => {
        if (activeHoverCatchmentId && onSelectCatchment) {
          onSelectCatchment(activeHoverCatchmentId);
        }
      }}
      onpointerleave={() => {
        activeHoverCatchmentId = null;
      }}
    >
      <Chart
        definition={chartDefinition}
        height={250}
        ariaLabel={metricMeta.title}
        tooltipBody={customTooltip}
      />
    </div>
  {/if}
</div>

<style>
  .chart-card {
    position: relative;
    z-index: 20;
    border: 1px solid rgba(148, 163, 184, 0.18);
    border-radius: 12px;
    background: rgba(15, 23, 42, 0.72);
    padding: 14px 16px;
  }

  .chart-head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;
  }

  .chart-title {
    margin: 0;
    font-size: 0.76rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: #e2e8f0;
  }

  .chart-sub {
    margin: 2px 0 0;
    font-size: 0.7rem;
    color: #64748b;
  }

  .chart-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .seg-pills {
    display: inline-flex;
    background: rgba(2, 6, 23, 0.7);
    border: 1px solid rgba(148, 163, 184, 0.2);
    border-radius: 8px;
    padding: 2px;
    gap: 2px;
  }

  .seg-pill {
    border: none;
    background: transparent;
    color: #94a3b8;
    font-size: 0.7rem;
    font-weight: 600;
    padding: 4px 8px;
    border-radius: 6px;
    cursor: pointer;
  }

  .seg-pill:hover {
    color: #e2e8f0;
  }

  .seg-pill.active {
    background: #2563eb;
    color: #ffffff;
  }

  .chart-legend {
    display: flex;
    flex-wrap: wrap;
    gap: 14px;
    margin-bottom: 8px;
    font-size: 0.72rem;
    color: #cbd5e1;
  }

  .legend-item {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .legend-dot {
    width: 9px;
    height: 9px;
    border-radius: 2px;
    display: inline-block;
  }

  .chart-canvas-wrap {
    width: 100%;
    cursor: pointer;
  }

  .chart-empty {
    height: 180px;
    display: flex;
    align-items: center;
    justify-content: center;
    border: 1px dashed rgba(148, 163, 184, 0.2);
    border-radius: 8px;
    font-size: 0.78rem;
    color: #64748b;
  }

  .tc-tooltip {
    min-width: 210px;
    background: rgba(2, 6, 23, 0.96);
    border: 1px solid rgba(100, 116, 139, 0.6);
    border-radius: 10px;
    padding: 10px 12px;
    font-size: 0.74rem;
    color: #e2e8f0;
    box-shadow: 0 12px 30px rgba(0, 0, 0, 0.55);
    backdrop-filter: blur(8px);
  }

  .tc-tt-title {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    font-weight: 700;
    color: #ffffff;
    padding-bottom: 6px;
    margin-bottom: 6px;
    border-bottom: 1px solid rgba(148, 163, 184, 0.18);
  }

  .tc-tt-area {
    font-size: 0.66rem;
    font-weight: 500;
    color: #94a3b8;
  }

  .tc-tt-rows {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .tc-tt-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }

  .tc-tt-series {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: #cbd5e1;
  }

  .tc-tt-dot {
    width: 7px;
    height: 7px;
    border-radius: 999px;
    display: inline-block;
  }

  .tc-tt-val {
    font-variant-numeric: tabular-nums;
    color: #ffffff;
  }

  .tc-tt-foot {
    margin-top: 7px;
    padding-top: 6px;
    border-top: 1px solid rgba(148, 163, 184, 0.15);
    font-size: 0.68rem;
    color: #94a3b8;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .tc-tt-hint {
    margin-top: 4px;
    font-size: 0.65rem;
    color: #7dd3fc;
  }
</style>
