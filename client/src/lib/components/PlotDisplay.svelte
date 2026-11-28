<script lang="ts">
  import ImageOff from "@lucide/svelte/icons/image-off";
  import { plotsStore } from "$lib/stores/plots.svelte";
  import { fetchPlotText, R_TIMEOUT } from "$lib/httpgd/api";
  import { parseSvg } from "$lib/utils/svg";

  interface Props {
    imageRef?: HTMLImageElement | null;
    // SVG of the shown plot, also when it is inlined.
    src?: string | null;
  }

  let { imageRef = $bindable(null), src = $bindable(null) }: Props = $props();

  let container: HTMLDivElement;
  let svgHost: HTMLDivElement | undefined = $state();
  let width = $state(0);
  let height = $state(0);
  let loading = $state(false);
  let failed = $state(false);

  const plotUrl = $derived.by(() => {
    if (width === 0 || height === 0) return null;
    return plotsStore.getPlotImageUrl(width, height);
  });

  const hasPlot = $derived(plotsStore.currentPlotId !== null);

  $effect(() => {
    src = plotUrl;
    plotsStore.mainUrl = plotsStore.inline ? null : plotUrl;
  });

  // Inlined: page fonts apply, unlike in an image.
  const inlineUrl = $derived.by(() => {
    if (!plotsStore.inline || width === 0 || height === 0) return null;
    return plotsStore.getPlotImageUrl(width, height, "svgp");
  });

  $effect(() => {
    const url = inlineUrl;
    const host = svgHost;
    if (!url || !host) return;
    let stale = false;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), R_TIMEOUT);
    loading = true;
    fetchPlotText(url, ctrl.signal)
      // The last plot stays until the new one is parsed.
      .then((text) => {
        if (stale) return;
        host.replaceChildren(parseSvg(text));
        failed = false;
      })
      // Like a broken image; the next upid is a new URL, so it retries.
      .catch(() => {
        if (stale) return;
        host.replaceChildren();
        failed = true;
      })
      .finally(() => {
        clearTimeout(timer);
        if (!stale) loading = false;
      });
    return () => {
      stale = true;
      clearTimeout(timer);
      ctrl.abort();
    };
  });

  // Every size change re-renders the plot on the server, so settle first.
  const RESIZE_DEBOUNCE = 200;

  $effect(() => {
    if (!container) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const apply = (w: number, h: number) => {
      width = w;
      height = h;
    };
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.round(entry.contentRect.width);
      const h = Math.round(entry.contentRect.height);
      clearTimeout(timer);
      if (w === width && h === height) return;
      if (width === 0 || height === 0) {
        apply(w, h);
      } else {
        timer = setTimeout(() => apply(w, h), RESIZE_DEBOUNCE);
      }
    });
    observer.observe(container);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  });

  function onLoad() {
    loading = false;
  }

  function onLoadStart() {
    if (plotUrl) loading = true;
  }
</script>

<div
  bind:this={container}
  class="relative flex h-full w-full items-center justify-center overflow-hidden"
>
  {#if hasPlot && plotUrl && plotsStore.inline}
    <div
      bind:this={svgHost}
      role="img"
      aria-label="Plot"
      class="inline-plot flex h-full w-full items-center justify-center transition-opacity duration-150 *:max-h-full *:max-w-full"
      class:opacity-80={loading}
    ></div>
    {#if failed}
      <ImageOff
        class="absolute h-12 w-12 text-muted-foreground opacity-30"
        aria-label="Failed to load plot"
      />
    {/if}
  {:else if hasPlot && plotUrl}
    <img
      bind:this={imageRef}
      src={plotUrl}
      alt="Plot"
      crossorigin="anonymous"
      class="max-h-full max-w-full object-contain transition-opacity duration-150"
      class:opacity-80={loading}
      onload={onLoad}
      onloadstart={onLoadStart}
    />
  {:else}
    <div class="flex flex-col items-center gap-3 text-muted-foreground">
      <ImageOff class="h-12 w-12 opacity-30" />
      <p class="text-sm opacity-50">Waiting for plots</p>
    </div>
  {/if}
</div>

<style>
  /* Inherited into the inlined SVG: the values it has as an image */
  .inline-plot {
    font: initial;
    font-feature-settings: normal;
    font-variation-settings: normal;
    letter-spacing: normal;
    word-spacing: normal;
    text-transform: none;
    text-shadow: none;
    text-rendering: auto;
    -webkit-font-smoothing: auto;
    -moz-osx-font-smoothing: auto;
    fill: initial;
    stroke: initial;
    user-select: none;
  }
</style>
