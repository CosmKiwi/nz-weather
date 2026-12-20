<script lang="ts">
  import {
    buildRainSpells,
    buildWindSpells,
    type PointTimelineSample,
  } from "../time/spells.ts";

  interface Props {
    pinLabel: string;
    samples: readonly PointTimelineSample[];
    issuedAtMs: number;
    minHour: number;
    maxHour: number;
    hourFloat: number;
    onJump: (targetHour: number) => void;
  }

  let { pinLabel, samples, issuedAtMs, minHour, maxHour, hourFloat, onJump }: Props = $props();

  let rainSpells = $derived(buildRainSpells(samples, issuedAtMs, minHour, maxHour));
  let windSpells = $derived(buildWindSpells(samples, issuedAtMs, minHour, maxHour));

  let playheadPct = $derived.by(() => {
    if (maxHour <= minHour) return 0;
    return Math.min(100, Math.max(0, ((hourFloat - minHour) / (maxHour - minHour)) * 100));
  });
</script>

{#if rainSpells.length > 0}
  <div class="spell-container" aria-label="Fine, wet, and wind spell timeline for {pinLabel}">
    <div class="spell-header">
      <span class="spell-loc">{pinLabel}</span>
      <span class="spell-key">
        <i class="dot fine"></i>Fine
        <i class="dot light"></i>Light
        <i class="dot mod"></i>Wet
        <i class="dot heavy"></i>Heavy
        <span class="sep">|</span>
        <i class="dot calm"></i>Calm &lt;10kt
        <i class="dot strong"></i>20+kt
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
            title={seg.tooltip}
            onclick={() => onJump(seg.startHour)}
          >
            {#if seg.widthPct >= 7.5}
              <span class="seg-lbl">{seg.label}</span>
            {/if}
          </button>
        {/each}
      </div>

      <!-- Row 2: Wind Strength Band -->
      <div class="wind-bar">
        {#each windSpells as w}
          <button
            type="button"
            class="seg wind {w.band}"
            style:left="{w.leftPct}%"
            style:width="{w.widthPct}%"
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
    line-height: 1;
  }

  .spell-loc {
    font-weight: 600;
    color: #fdba74;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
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
