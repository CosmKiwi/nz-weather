<script lang="ts">
  import { tick } from "svelte";
  import {
    getNowHourFloat,
    parseForecastTime,
    type ForecastWindow,
    type ParsedForecastTime,
  } from "../time/parse-forecast-time.ts";

  interface Props {
    validTimeLabel: string;
    hourFloat: number;
    window: ForecastWindow | null;
    open?: boolean;
    onJump: (targetHour: number) => void;
  }

  let {
    validTimeLabel,
    hourFloat,
    window: forecastWindow,
    open = $bindable(false),
    onJump,
  }: Props = $props();

  let query = $state("");
  let inputEl: HTMLInputElement | undefined = $state();
  let containerEl: HTMLDivElement | undefined = $state();

  const QUICK_CHIPS = [
    { label: "Now", expr: "now" },
    { label: "Tonight", expr: "tonight" },
    { label: "Tomorrow 9am", expr: "tomorrow 9am" },
    { label: "+24h", expr: "+24h" },
    { label: "+48h", expr: "+48h" },
    { label: "+72h", expr: "+72h" },
  ] as const;

  let nowHour = $derived(forecastWindow ? getNowHourFloat(forecastWindow) : 0);
  let isAtNow = $derived(forecastWindow !== null && Math.abs(hourFloat - nowHour) < 0.5);

  let parsed = $derived.by((): ParsedForecastTime | null => {
    if (!forecastWindow || !query.trim()) return null;
    return parseForecastTime(query, forecastWindow);
  });

  async function openPopover() {
    if (!forecastWindow) return;
    open = true;
    await tick();
    inputEl?.focus();
    inputEl?.select();
  }

  function closePopover() {
    open = false;
    query = "";
  }

  function commitJump(targetHour: number) {
    onJump(targetHour);
    closePopover();
  }

  function handleNowClick() {
    if (!forecastWindow) return;
    onJump(getNowHourFloat(forecastWindow));
    if (open) closePopover();
  }

  function handleChipClick(expr: string) {
    if (!forecastWindow) return;
    const res = parseForecastTime(expr, forecastWindow);
    if (res.status === "ok") {
      commitJump(res.hourFloat);
    } else {
      query = expr;
      inputEl?.focus();
    }
  }

  function handleInputKeyDown(event: KeyboardEvent) {
    if (event.code === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closePopover();
    } else if (event.code === "Enter") {
      event.preventDefault();
      if (parsed && parsed.status === "ok") {
        commitJump(parsed.hourFloat);
      }
    }
  }

  $effect(() => {
    if (!open) return;
    void tick().then(() => {
      inputEl?.focus();
    });
    const onPointerDown = (e: PointerEvent) => {
      if (containerEl && !containerEl.contains(e.target as Node)) {
        closePopover();
      }
    };
    globalThis.addEventListener("pointerdown", onPointerDown);
    return () => {
      globalThis.removeEventListener("pointerdown", onPointerDown);
    };
  });
</script>

<div class="time-jump" bind:this={containerEl}>
  <div class="chip-pill" class:active={open}>
    <button
      type="button"
      class="valid-time-btn"
      onclick={() => (open ? closePopover() : openPopover())}
      title="Jump to any date or time (press T)"
      aria-expanded={open}
    >
      <span class="time-text">{validTimeLabel}</span>
      <svg class="edit-icon" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M11.3 2.4a1.5 1.5 0 0 1 2.1 2.1L5.2 12.7l-3 .8.8-3 8.3-8.1Z" />
      </svg>
    </button>

    {#if forecastWindow}
      <span class="chip-divider" aria-hidden="true"></span>
      <button
        type="button"
        class="now-icon-btn"
        class:is-now={isAtNow}
        onclick={handleNowClick}
        title={isAtNow ? "Viewing current time (Now)" : "Jump to current time (Now)"}
        aria-label="Jump to Now"
      >
        <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="8" cy="8" r="6" />
          <path d="M8 4.6V8l2.3 1.4" />
        </svg>
      </button>
    {/if}
  </div>

  {#if open && forecastWindow}
    <div class="popover" role="dialog" aria-label="Jump to forecast time">
      <input
        bind:this={inputEl}
        bind:value={query}
        class="jump-input"
        type="text"
        placeholder="e.g. tomorrow 6pm, Sat morning, 25 Dec, +24h"
        onkeydown={handleInputKeyDown}
        autocomplete="off"
        spellcheck="false"
      />

      {#if parsed}
        {#if parsed.status === "ok"}
          <button
            class="preview ok"
            onclick={() => commitJump(parsed.hourFloat)}
          >
            Jump to: <strong>{parsed.formattedNz}</strong> (+{parsed.hourFloat.toFixed(1)}h)
            <span class="enter-hint">↵ Enter</span>
          </button>
        {:else if parsed.status === "streaming"}
          <div class="preview streaming">
            {parsed.formattedNz} — {parsed.message}
          </div>
        {:else if parsed.status === "out_of_range"}
          <div class="preview oob">
            {parsed.formattedNz} — {parsed.message}
          </div>
        {:else}
          <div class="preview invalid">{parsed.message}</div>
        {/if}
      {:else}
        <div class="preview hint">
          Type a NZ date/time or offset (<code>+24h</code>, <code>h48</code>, <code>d3 6pm</code>, <code>25/12</code>) · <code>Esc</code> to close
        </div>
      {/if}

      <div class="chips">
        {#each QUICK_CHIPS as chip}
          <button class="chip" onclick={() => handleChipClick(chip.expr)}>
            {chip.label}
          </button>
        {/each}
      </div>
    </div>
  {/if}
</div>

<style>
  .time-jump {
    position: relative;
    display: inline-flex;
    align-items: center;
  }

  .chip-pill {
    display: inline-flex;
    align-items: center;
    background: rgba(15, 23, 42, 0.86);
    backdrop-filter: blur(8px);
    border: 1px solid rgba(148, 163, 184, 0.3);
    border-radius: 999px;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.32);
    overflow: hidden;
  }

  .chip-pill:hover,
  .chip-pill.active {
    border-color: #60a5fa;
  }

  .valid-time-btn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    background: transparent;
    color: #f8fafc;
    border: none;
    padding: 6px 10px 6px 13px;
    font-size: 13px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    cursor: pointer;
  }

  .valid-time-btn:hover {
    background: rgba(30, 41, 59, 0.65);
  }

  .time-text {
    letter-spacing: 0.01em;
  }

  .edit-icon {
    color: #93c5fd;
    flex-shrink: 0;
    opacity: 0.9;
  }

  .valid-time-btn:hover .edit-icon,
  .chip-pill.active .edit-icon {
    color: #ffffff;
    opacity: 1;
  }

  .chip-divider {
    width: 1px;
    height: 16px;
    background: rgba(148, 163, 184, 0.25);
  }

  .now-icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    color: #94a3b8;
    border: none;
    padding: 6px 11px 6px 9px;
    cursor: pointer;
  }

  .now-icon-btn:hover {
    background: rgba(30, 41, 59, 0.7);
    color: #ffffff;
  }

  .now-icon-btn.is-now {
    color: #4ade80;
    background: rgba(22, 101, 52, 0.35);
  }

  .popover {
    position: absolute;
    top: calc(100% + 6px);
    left: 50%;
    transform: translateX(-50%);
    z-index: 40;
    width: min(360px, calc(100vw - 24px));
    background: #0f172a;
    border: 1px solid #334155;
    border-radius: 8px;
    padding: 10px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .jump-input {
    width: 100%;
    background: #1e293b;
    color: #f8fafc;
    border: 1px solid #475569;
    border-radius: 6px;
    padding: 7px 10px;
    font-size: 13px;
    outline: none;
  }

  .jump-input:focus {
    border-color: #60a5fa;
  }

  .preview {
    font-size: 12px;
    line-height: 1.35;
    padding: 6px 8px;
    border-radius: 6px;
    text-align: left;
  }

  .preview.ok {
    background: rgba(22, 101, 52, 0.35);
    border: 1px solid rgba(34, 197, 94, 0.45);
    color: #bbf7d0;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .preview.ok:hover {
    background: rgba(22, 101, 52, 0.55);
  }

  .enter-hint {
    font-size: 10px;
    color: #86efac;
    white-space: nowrap;
  }

  .preview.streaming {
    background: rgba(146, 64, 14, 0.32);
    border: 1px solid rgba(251, 191, 36, 0.45);
    color: #fde68a;
  }

  .preview.oob {
    background: rgba(127, 29, 29, 0.35);
    border: 1px solid rgba(248, 113, 113, 0.45);
    color: #fecaca;
  }

  .preview.invalid,
  .preview.hint {
    background: rgba(30, 41, 59, 0.7);
    color: #94a3b8;
  }

  .preview code {
    font-size: 11px;
    color: #cbd5e1;
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
  }

  .chip {
    background: #1e293b;
    color: #cbd5e1;
    border: 1px solid #334155;
    border-radius: 999px;
    padding: 3px 9px;
    font-size: 11px;
    cursor: pointer;
  }

  .chip:hover {
    background: #334155;
    color: #ffffff;
  }
</style>
