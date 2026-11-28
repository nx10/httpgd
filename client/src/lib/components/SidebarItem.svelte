<script lang="ts">
  import X from "@lucide/svelte/icons/x";
  import type { PlotId } from "$lib/httpgd/types";
  import { plotsStore } from "$lib/stores/plots.svelte";

  interface Props {
    plotId: PlotId;
    selected: boolean;
    onselect: () => void;
    onremove: () => void;
  }

  let { plotId, selected, onselect, onremove }: Props = $props();

  // Only the newest plot can still change (incremental drawing on the active
  // page), so only its thumbnail follows the current upid, once the updates
  // settle. Older plots keep the upid from when they were last newest;
  // keeping their URLs stable avoids refetching every thumbnail whenever a
  // new plot arrives.
  // The shared URL needs the main image's CORS mode, or the browser fetches
  // it again. If it fails, the thumbnail falls back to the stored size.
  let failedUrl = $state<string | null>(null);
  const sharedUrl = $derived.by(() => {
    const url = plotsStore.sharedThumbUrl(plotId);
    return url !== failedUrl ? url : null;
  });
  const thumbUrl = $derived(sharedUrl ?? plotsStore.getThumbnailUrl(plotId));
</script>

<div
  class="group relative w-full cursor-pointer overflow-hidden rounded-md border shadow-sm transition-all hover:shadow-md {selected
    ? 'ring-2 ring-primary'
    : ''}"
  role="button"
  tabindex="0"
  onclick={onselect}
  onkeydown={(e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onselect();
    }
  }}
>
  <div class="bg-white">
    <img
      src={thumbUrl}
      crossorigin={sharedUrl ? "anonymous" : undefined}
      alt="Plot thumbnail"
      onerror={() => {
        if (sharedUrl) failedUrl = sharedUrl;
      }}
      loading="lazy"
      decoding="async"
      class="h-[12vw] min-h-[60px] w-full object-cover"
    />
  </div>
  <button
    type="button"
    class="absolute top-1 right-1 rounded-sm bg-background/80 p-0.5 text-muted-foreground opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 hover:text-destructive"
    onclick={(e: MouseEvent) => {
      e.stopPropagation();
      onremove();
    }}
    aria-label="Remove plot"
  >
    <X class="h-4 w-4" />
  </button>
</div>
