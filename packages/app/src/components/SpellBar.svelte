<script lang="ts">
  import {
    buildRainSpells,
    buildSkySpells,
    buildWindSpells,
    findNextFineSummary,
    type PointTimelineSample,
    type RainSpellSegment,
  } from "../time/spells.ts";

  interface Props {
    pinLabel: string;
    samples: readonly PointTimelineSample[];
    issuedAtMs: number;
    minHour: number;
    maxHour: number;
    hourFloat: number;
    windUnit?: "kt" | "kmh";
    onJump: (targetHour: number) => void;
  }

  let {
    pinLabel,
    samples,
    issuedAtMs,
    minHour,
    maxHour,
    hourFloat,
    windUnit = "kt",
    onJump,
  }: Props = $props();

  function formatWindUnit(text: string): string {
    if (windUnit !== "kmh") return text;
    return text.replace(/(\d+)\s*kt/g, (_m, n) => `${Math.round(Number(n) * 1.852)} km/h`);
  }

  let rainSpells = $derived(buildRainSpells(samples, issuedAtMs, minHour, maxHour));
  let skySpells = $derived(buildSkySpells(samples, issuedAtMs, minHour, maxHour));
  let windSpells = $derived(buildWindSpells(samples, issuedAtMs, minHour, maxHour));
  let nextFine = $derived(findNextFineSummary(rainSpells, hourFloat, issuedAtMs));
  let hoveredSeg = $state<RainSpellSegment | null>(null);

  let activeSeg = $derived.by(() => {
    if (hoveredSeg) return hoveredSeg;
    return rainSpells.find((s) => hourFloat >= s.startHour && hourFloat <= s.endHour) ?? null;
  });

  let playheadPct = $derived.by(() => {
    if (maxHour <= minHour) return 0;
    return Math.min(100, Math.max(0, ((hourFloat - minHour) / (maxHour - minHour)) * 100));
  });
</script>

{#if rainSpells.length > 0}
  <div class="spell-container" aria-label="Fine, wet, and wind spell timeline for {pinLabel}">
    <div class="spell-header">
      <div class="spell-left">
        <span class="spell-loc">{pinLabel}</span>
        {#if hoveredSeg}
          <span class="spell-detail" class:wet={hoveredSeg.kind === "wet"}>{formatWindUnit(hoveredSeg.summary)}</span>
        {:else if activeSeg && activeSeg.kind === "wet"}
          <span class="spell-detail wet">{formatWindUnit(activeSeg.summary)}</span>
          {#if nextFine && nextFine.status === "upcoming" && nextFine.targetHour !== null}
            <button
              type="button"
              class="next-fine-btn"
              onclick={() => onJump(nextFine.targetHour!)}
              title="Jump to start of next fine spell"
            >
              {formatWindUnit(nextFine.label)}
            </button>
          {/if}
        {:else if nextFine}
          <span class="next-fine-tag" class:is-now={nextFine.status === "now"}>{formatWindUnit(nextFine.label)}</span>
        {/if}
      </div>
      <span class="spell-key">
        <i class="dot fine"></i>Fine
        <i class="dot light"></i>Light
        <i class="dot mod"></i>Wet
        <i class="dot heavy"></i>Heavy
        <span class="sep">|</span>
        <i class="dot calm"></i>{windUnit === "kmh" ? "Calm <19km/h" : "Calm <10kt"}
        <i class="dot strong"></i>{windUnit === "kmh" ? "37+km/h" : "20+kt"}
        {#if skySpells.length > 0}
          <span class="sep">|</span>
          <i class="dot sunny"></i>Sun
          <i class="dot cloudy"></i>Cloud
        {/if}
      </span>
    </div>

    <div class="bars-wrap">
      <!-- Row 1: Fine / Wet Spells -->
      <div class="rain-bar">
        {#each rainSpells as seg}
          <button
            type="button"
            class="seg rain {seg.intensity}"
            style:left="{seg.leftPct}%"
            style:width="{seg.widthPct}%"
            style:opacity={seg.confidence}
            title={seg.tooltip}
            onmouseenter={() => (hoveredSeg = seg)}
            onmouseleave={() => {
              if (hoveredSeg === seg) hoveredSeg = null;
            }}
            onclick={() => onJump(seg.startHour)}
          >
            {#if seg.widthPct >= 7.5}
              <span class="seg-lbl">{seg.label}</span>
            {/if}
          </button>
        {/each}
      </div>

      <!-- Row 2: Optional Sky / Cloud Cover Band (6-plane TCDC) -->
      {#if skySpells.length > 0}
        <div class="sky-bar">
          {#each skySpells as sky}
            <button
              type="button"
              class="seg sky {sky.band}"
              style:left="{sky.leftPct}%"
              style:width="{sky.widthPct}%"
              style:opacity={sky.confidence}
              title={sky.tooltip}
              onclick={() => onJump(sky.startHour)}
            ></button>
          {/each}
        </div>
      {/if}

      <!-- Row 3: Wind Strength Band -->
      <div class="wind-bar">
        {#each windSpells as w}
          <button
            type="button"
            class="seg wind {w.band}"
            style:left="{w.leftPct}%"
            style:width="{w.widthPct}%"
            style:opacity={w.confidence}
            title={w.tooltip}
            onclick={() => onJump(w.startHour)}
          ></button>
        {/each}
      </div>

      <div class="playhead" style:left="{playheadPct}%" aria-hidden="true"></div>
    </div>
  </div>
{/if}

<style>
  .spell-container {
    margin: 0 7px 5px;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .spell-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 10px;
    color: #94a3b8;
    line-height: 1.2;
    min-width: 0;
  }

  .spell-left {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
  }

  .spell-loc {
    font-weight: 600;
    color: #fdba74;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex-shrink: 1;
  }

  .next-fine-tag {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 9.5px;
    color: #94a3b8;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .next-fine-tag.is-now {
    color: #6ee7b7;
  }

  .next-fine-btn {
    background: rgba(16, 185, 129, 0.16);
    color: #6ee7b7;
    border: 1px solid rgba(16, 185, 129, 0.35);
    border-radius: 999px;
    padding: 0 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 9.5px;
    line-height: 1.4;
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
  }

  .next-fine-btn:hover {
    background: rgba(16, 185, 129, 0.28);
  }

  .spell-detail {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 9.5px;
    color: #cbd5e1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .spell-detail.wet {
    color: #93c5fd;
  }

  .spell-key {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
  }

  .spell-key .sep {
    color: #475569;
    margin: 0 2px;
  }

  .dot {
    display: inline-block;
    width: 7px;
    height: 7px;
    border-radius: 2px;
  }

  .dot.fine { background: #266048; }
  .dot.light { background: #a21caf; }
  .dot.mod { background: #2563eb; }
  .dot.heavy { background: #dc2626; }
  .dot.calm { background: #14b8a6; }
  .dot.strong { background: #f59e0b; }
  .dot.sunny { background: #facc15; }
  .dot.cloudy { background: #64748b; }

  .bars-wrap {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .rain-bar {
    position: relative;
    height: 16px;
    border-radius: 4px;
    overflow: hidden;
    background: #1e293b;
  }

  .sky-bar {
    position: relative;
    height: 3px;
    border-radius: 2px;
    overflow: hidden;
    background: #1e293b;
  }

  .seg.sky.sunny { background: #facc15; }
  .seg.sky.partly { background: #94a3b8; }
  .seg.sky.cloudy { background: #475569; }

  .wind-bar {
    position: relative;
    height: 4px;
    border-radius: 2px;
    overflow: hidden;
    background: #1e293b;
  }

  .seg {
    position: absolute;
    top: 0;
    bottom: 0;
    border: none;
    padding: 0;
    cursor: pointer;
    box-sizing: border-box;
    border-right: 1px solid rgba(15, 23, 42, 0.55);
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  }

  .seg:hover {
    filter: brightness(1.18);
  }

  .seg.rain.fine {
    background: #235742;
    color: #d1fae5;
  }

  .seg.rain.light {
    background: #a21caf;
    color: #fae8ff;
  }

  .seg.rain.moderate {
    background: #2563eb;
    color: #dbeafe;
  }

  .seg.rain.heavy {
    background: #dc2626;
    color: #fee2e2;
  }

  .seg-lbl {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 9.5px;
    font-weight: 700;
    white-space: nowrap;
    padding: 0 3px;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.45);
  }

  .seg.wind.calm { background: #14b8a6; }
  .seg.wind.breezy { background: #475569; }
  .seg.wind.strong { background: #f59e0b; }
  .seg.wind.gale { background: #ef4444; }

  .playhead {
    position: absolute;
    top: -1px;
    bottom: -1px;
    width: 2px;
    background: #ffffff;
    transform: translateX(-50%);
    pointer-events: none;
    box-shadow: 0 0 4px rgba(0, 0, 0, 0.7);
  }

  @media (max-width: 640px) {
    .spell-container {
      margin: 0 2px 4px;
    }

    .spell-key {
      display: none;
    }
  }
</style>
