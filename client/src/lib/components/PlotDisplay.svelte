<script lang="ts">
  import ImageOff from "@lucide/svelte/icons/image-off";
  import { plotsStore } from "$lib/stores/plots.svelte";

  interface Props {
    imageRef?: HTMLImageElement | null;
  }

  let { imageRef = $bindable(null) }: Props = $props();

  let container: HTMLDivElement;
  let width = $state(0);
  let height = $state(0);
  let loading = $state(false);

  const plotUrl = $derived.by(() => {
    if (width === 0 || height === 0) return null;
    return plotsStore.getPlotImageUrl(width, height);
  });

  const hasPlot = $derived(plotsStore.currentPlotId !== null);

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
  {#if hasPlot && plotUrl}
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
