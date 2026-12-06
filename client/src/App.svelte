<script lang="ts">
  import { onMount } from "svelte";
  import Toast from "$lib/components/Toast.svelte";
  import { ModeWatcher } from "mode-watcher";
  import * as Tooltip from "$lib/components/ui/tooltip";
  import PlotDisplay from "$lib/components/PlotDisplay.svelte";
  import Toolbar from "$lib/components/Toolbar.svelte";
  import PlotSidebar from "$lib/components/PlotSidebar.svelte";
  import ExportDialog from "$lib/components/ExportDialog.svelte";
  import Overlay from "$lib/components/Overlay.svelte";
  import ShortcutsDialog from "$lib/components/ShortcutsDialog.svelte";
  import { Connection } from "$lib/httpgd/connection";
  import { removePlot, clearPlots } from "$lib/httpgd/api";
  import { parseConnectionParams } from "$lib/httpgd/url";
  import { connectionStore } from "$lib/stores/connection.svelte";
  import { plotsStore } from "$lib/stores/plots.svelte";
  import { uiStore } from "$lib/stores/ui.svelte";
  import { shortcuts } from "$lib/actions/shortcuts";
  import {
    downloadImgSVG,
    downloadImgPNG,
    copyPNG,
    loadImage,
  } from "$lib/utils/export";
  import { setWebFonts } from "$lib/utils/svg";
  import { toggleMode } from "mode-watcher";

  // Short inactive spells (ggsave(), png() + dev.off()) should not flicker.
  const INACTIVE_DELAY = 1000;

  let plotImage: HTMLImageElement | null = $state(null);
  let connection: Connection;
  let deviceInactiveTimer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    document.title = plotsStore.title;
  });

  onMount(() => {
    const params = parseConnectionParams();
    plotsStore.configure(params.bases[0], params.token);
    plotsStore.renderer = params.renderer;

    if (params.sidebarHidden) {
      uiStore.sidebarVisible = false;
    }

    connection = new Connection(
      params.bases,
      params.token,
      params.allowWebsockets,
      {
        onInfoChanged(info) {
          plotsStore.configure(connection.base, params.token);
          connectionStore.setInfo(info);
          plotsStore.setServerId(info.id);
          console.log("Connected to " + info.version);
        },
        onPlotsChanged(plots) {
          plotsStore.updatePlots(plots);
        },
        onConnectionChanged(connected) {
          connectionStore.setConnected(connected);
          if (!connected) {
            clearTimeout(deviceInactiveTimer);
            uiStore.showOverlay("Connection lost. Reconnecting…", {
              label: "Reconnect",
              callback: () => handleReconnect(),
            });
          } else {
            uiStore.hideOverlay();
          }
        },
        onDeviceActiveChanged(active) {
          clearTimeout(deviceInactiveTimer);
          if (active) {
            connectionStore.setDeviceActive(true);
          } else {
            deviceInactiveTimer = setTimeout(
              () => connectionStore.setDeviceActive(false),
              INACTIVE_DELAY,
            );
          }
        },
        onRenderersChanged(renderers) {
          connectionStore.setRenderers(renderers);
        },
        onTitleChanged(title) {
          plotsStore.title = title;
        },
        onWebFontsChanged(css) {
          setWebFonts(css);
          plotsStore.inline = css.trim() !== "";
        },
      },
    );

    connection.connect();

    return () => {
      connection.disconnect();
      clearTimeout(deviceInactiveTimer);
    };
  });

  async function handleReconnect() {
    uiStore.showOverlay("Reconnecting\u2026");
    await connection.reconnect();
  }

  // An inlined SVG plot has no image: PNGs are drawn from the SVG as an
  // image, which has no fonts from URLs.
  function shownImage(): HTMLImageElement | Promise<HTMLImageElement> | null {
    if (plotImage) return plotImage;
    const src = plotsStore.svgUrl;
    return src ? loadImage(src) : null;
  }

  // Asks for SVG: the shown plot may be a PNG.
  async function handleDownloadSVG() {
    const src = plotsStore.svgUrl;
    if (!src) return;
    try {
      await downloadImgSVG(src, "plot.svg");
    } catch {
      uiStore.showToast("Failed to download SVG", "error");
    }
  }

  async function handleDownloadPNG() {
    try {
      const image = await shownImage();
      if (!image) return;
      await downloadImgPNG(image, "plot.png");
    } catch {
      uiStore.showToast("Failed to download PNG", "error");
    }
  }

  async function handleCopyPNG() {
    const image = shownImage();
    if (!image) return;
    const result = await copyPNG(image);
    if (result === "copied") {
      uiStore.showToast("PNG copied to clipboard");
    } else if (result === "downloaded") {
      uiStore.showToast("Clipboard unavailable — PNG downloaded instead");
    } else {
      uiStore.showToast("Failed to copy PNG", "error");
    }
  }

  async function handleRemove() {
    const plotId = plotsStore.currentPlotId;
    if (!plotId) return;
    try {
      await removePlot(plotsStore.base, { id: plotId }, plotsStore.token);
    } catch {
      uiStore.showToast("Failed to remove plot", "error");
    }
  }

  async function handleClear() {
    try {
      await clearPlots(plotsStore.base, plotsStore.token);
    } catch {
      uiStore.showToast("Failed to clear plots", "error");
    }
  }
</script>

<ModeWatcher />
<Toast />

<Tooltip.Provider>
  <div
    class="flex h-full w-full"
    use:shortcuts={[
      { key: "ArrowLeft", action: () => plotsStore.prevPage() },
      { key: "ArrowDown", action: () => plotsStore.prevPage() },
      { key: "ArrowRight", action: () => plotsStore.nextPage() },
      { key: "ArrowUp", action: () => plotsStore.nextPage() },
      { key: "n", action: () => plotsStore.newestPage() },
      { key: "+", action: () => plotsStore.zoomIn() },
      { key: "=", action: () => plotsStore.zoomIn() },
      { key: "-", action: () => plotsStore.zoomOut() },
      { key: "0", action: () => plotsStore.zoomReset() },
      { key: "d", code: "KeyD", altKey: true, action: handleClear },
      { key: "d", action: handleRemove },
      { key: "Delete", action: handleRemove },
      { key: "s", action: handleDownloadSVG },
      { key: "p", action: handleDownloadPNG },
      { key: "c", action: handleCopyPNG },
      { key: "h", action: () => uiStore.toggleSidebar() },
      { key: "e", action: () => uiStore.openExportDialog() },
      { key: "t", action: toggleMode },
      {
        key: "?",
        action: () => (uiStore.shortcutsDialogOpen = true),
      },
    ]}
  >
    <div class="relative flex-1 overflow-hidden">
      <Toolbar
        ondownloadsvg={handleDownloadSVG}
        ondownloadpng={handleDownloadPNG}
        oncopypng={handleCopyPNG}
        onremove={handleRemove}
        onclear={handleClear}
      />
      <PlotDisplay bind:imageRef={plotImage} />
      {#if connectionStore.showInactive && !uiStore.sidebarVisible}
        <!-- The sidebar banner is hidden with the sidebar. -->
        <div
          class="pointer-events-none absolute bottom-2 left-2 z-10 flex items-center gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-xs font-medium text-amber-600 backdrop-blur-sm dark:text-amber-400"
          role="status"
        >
          <span class="h-2 w-2 shrink-0 rounded-full bg-amber-500"></span>
          Device inactive
        </div>
      {/if}
    </div>

    <PlotSidebar />
  </div>

  <ExportDialog />
  <ShortcutsDialog />
  <Overlay />
</Tooltip.Provider>
