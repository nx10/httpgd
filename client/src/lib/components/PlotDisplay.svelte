<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import ImageOff from "@lucide/svelte/icons/image-off";
  import { plotsStore } from "$lib/stores/plots.svelte";
  import { fetchPlot, R_TIMEOUT } from "$lib/httpgd/api";
  import { parseSvg } from "$lib/utils/svg";

  interface Props {
    // The shown image, also when an inlined plot came as PNG.
    imageRef?: HTMLImageElement | null;
  }

  let { imageRef = $bindable(null) }: Props = $props();

  let container: HTMLDivElement;
  let svgHost: HTMLDivElement | undefined = $state();
  let loading = $state(false);
  let failed = $state(false);
  // CSS size of the shown image: its pixels at the devicePixelRatio it was
  // requested for, so a plot served at its stored size keeps that size.
  let imageSize = $state.raw<[number, number] | null>(null);
  // Object URL of an inlined plot that came as PNG.
  let inlineImage = $state<string | null>(null);

  const plotUrl = $derived(plotsStore.mainImageUrl);
  const inlineUrl = $derived(plotsStore.inlineUrl);
  const hasPlot = $derived(plotsStore.currentPlotId !== null);

  function setInlineImage(url: string | null) {
    if (inlineImage) URL.revokeObjectURL(inlineImage);
    inlineImage = url;
  }

  // Inlined: page fonts apply, unlike in an image.
  $effect(() => {
    const url = inlineUrl;
    const host = svgHost;
    if (!url || !host) return;
    let stale = false;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), R_TIMEOUT);
    loading = true;
    fetchPlot(url, ctrl.signal)
      // The last plot stays until the new one is parsed.
      .then((plot) => {
        if (stale) return;
        if ("svg" in plot) {
          const svg = parseSvg(plot.svg);
          const w = parseFloat(svg.getAttribute("width") ?? "");
          const h = parseFloat(svg.getAttribute("height") ?? "");
          if (w > 0 && h > 0) {
            const [cw, ch] = untrack(() => plotsStore.cssSize(w, h));
            svg.style.width = `${cw}px`;
            svg.style.height = `${ch}px`;
          }
          host.replaceChildren(svg);
          setInlineImage(null);
        } else {
          host.replaceChildren();
          setInlineImage(URL.createObjectURL(plot.image));
        }
        failed = false;
      })
      // Like a broken image; the next upid is a new URL, so it retries.
      .catch(() => {
        if (stale) return;
        host.replaceChildren();
        setInlineImage(null);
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

  $effect(() => {
    if (!plotsStore.inline) untrack(() => setInlineImage(null));
  });

  onDestroy(() => setInlineImage(null));

  // Every size change re-renders the plot on the server, so settle first.
  const RESIZE_DEBOUNCE = 200;

  // The view in CSS and device pixels. Device pixels come from the
  // ResizeObserver where it reports them (exact at fractional ratios),
  // else from the CSS size.
  $effect(() => {
    if (!container) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let css: [number, number] = [0, 0];
    let device: [number, number] | null = null;
    let applied = false;
    const apply = () => {
      const dpr = window.devicePixelRatio || 1;
      const scaled = [css[0] * dpr, css[1] * dpr];
      // The observer's device pixels, unless they are not for this ratio
      // (also under emulated ratios, where Chrome reports the real one).
      const exact =
        device !== null &&
        Math.abs(device[0] - scaled[0]) <= 1.5 &&
        Math.abs(device[1] - scaled[1]) <= 1.5;
      const pixels: [number, number] = exact
        ? device!
        : [Math.round(scaled[0]), Math.round(scaled[1])];
      // Not a dependency of this effect.
      untrack(() =>
        plotsStore.setView(
          [Math.round(css[0]), Math.round(css[1])],
          pixels,
          dpr,
        ),
      );
      applied = pixels[0] > 0 && pixels[1] > 0;
    };
    const schedule = () => {
      clearTimeout(timer);
      if (!applied) apply();
      else timer = setTimeout(apply, RESIZE_DEBOUNCE);
    };
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      css = [entry.contentRect.width, entry.contentRect.height];
      const box = entry.devicePixelContentBoxSize?.[0];
      device = box ? [box.inlineSize, box.blockSize] : null;
      schedule();
    });
    try {
      observer.observe(container, { box: "device-pixel-content-box" });
    } catch {
      observer.observe(container);
    }
    // Browser zoom and moving to another screen change the ratio.
    let query: MediaQueryList | undefined;
    const watchRatio = () => {
      query?.removeEventListener("change", onRatio);
      query = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      query.addEventListener("change", onRatio);
    };
    const onRatio = () => {
      watchRatio();
      schedule();
    };
    watchRatio();
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      query?.removeEventListener("change", onRatio);
    };
  });

  function onLoad(e: Event) {
    loading = false;
    const img = e.currentTarget as HTMLImageElement;
    imageSize =
      img.naturalWidth > 0 && img.naturalHeight > 0
        ? plotsStore.cssSize(img.naturalWidth, img.naturalHeight)
        : null;
  }

  function onLoadStart() {
    if (plotUrl) loading = true;
  }
</script>

<div
  bind:this={container}
  class="relative flex h-full w-full items-center justify-center overflow-hidden"
>
  {#if hasPlot && inlineUrl}
    <div
      bind:this={svgHost}
      role="img"
      aria-label="Plot"
      class="inline-plot flex h-full w-full items-center justify-center transition-opacity duration-150 *:max-h-full *:max-w-full"
      class:hidden={inlineImage !== null}
      class:opacity-80={loading}
    ></div>
    {#if inlineImage}
      <img
        bind:this={imageRef}
        src={inlineImage}
        alt="Plot"
        class="max-h-full max-w-full object-contain transition-opacity duration-150"
        class:opacity-80={loading}
        style:width={imageSize ? `${imageSize[0]}px` : null}
        style:height={imageSize ? `${imageSize[1]}px` : null}
        onload={onLoad}
      />
    {/if}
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
      style:width={imageSize ? `${imageSize[0]}px` : null}
      style:height={imageSize ? `${imageSize[1]}px` : null}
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
