import type {
  IdResponse,
  PlotsResponse,
  PlotId,
  PlotRequest,
} from "$lib/httpgd/types";
import { getPlotUrl } from "$lib/httpgd/api";
import type { ViewRenderer } from "$lib/httpgd/url";

const SCALE_DEFAULT = 1.25;
const SCALE_STEP = SCALE_DEFAULT / 12.0;
const SCALE_MIN = 0.5;
// While R draws, every flush is a new upid; the newest thumbnail waits for
// this long without one, but at most THUMB_MAX_WAIT.
const THUMB_SETTLE = 250;
const THUMB_MAX_WAIT = 1000;
// Aspect ratios of the plot view whose image a thumbnail can share: wider or
// taller views would be cropped much more than the usual thumbnail.
const SHARE_ASPECT_MIN = 1.2;
const SHARE_ASPECT_MAX = 2;

class PlotsStore {
  plots = $state<IdResponse[]>([]);
  upid = $state("0");
  page = $state(1);
  zoom = $state(SCALE_DEFAULT);
  title = $state("httpgd");
  // Plot ids and upids restart with every device, so plot URLs include the
  // server instance id to stay unique across restarts on the same port.
  serverId = $state("");
  // With web fonts the plot is inlined as portable SVG, as images load no
  // fonts from URLs.
  inline = $state(false);
  // upid each plot had when it was last the newest plot.
  private thumbUpids = $state.raw<Record<PlotId, string>>({});
  private settleTimer: ReturnType<typeof setTimeout> | undefined;
  private settleSince: number | undefined;
  // Size of the plot view in CSS pixels and in device pixels, and the
  // devicePixelRatio. PlotDisplay sets them, so the URLs of the main image
  // and a shared thumbnail always match. Plots are requested in device
  // pixels, so PNGs are sharp.
  viewSize = $state.raw<[number, number]>([0, 0]);
  viewPixels = $state.raw<[number, number]>([0, 0]);
  dpr = $state(1);
  // Format of shown plots (not of exports, which name theirs).
  renderer = $state<ViewRenderer>("auto");

  base = "";
  token?: string;

  get currentPlotId(): PlotId | null {
    if (this.plots.length === 0) return null;
    let p = this.page;
    const len = this.plots.length;
    while (p < 1) p += len;
    while (p > len) p -= len;
    return this.plots[p - 1].id;
  }

  get pageLabel(): string {
    return this.plots.length > 0 ? `${this.page}/${this.plots.length}` : "0/0";
  }

  get zoomLabel(): string {
    return Math.ceil((this.zoom / SCALE_DEFAULT) * 100) + "%";
  }

  configure(base: string, token?: string) {
    this.base = base;
    this.token = token;
  }

  setServerId(id: string) {
    if (id === this.serverId) return;
    this.serverId = id;
    this.thumbUpids = {};
    clearTimeout(this.settleTimer);
    this.settleSince = undefined;
  }

  updatePlots(data: PlotsResponse) {
    const upid = data.state.upid.toString();
    // A plot can only have changed if it was newest since the last update,
    // i.e. no plot after it survives; those take the current upid. The
    // newest one keeps its thumbnail until the updates settle.
    const current = new Set(data.plots.map((p) => p.id));
    let lastKept = this.plots.length - 1;
    while (lastKept >= 0 && !current.has(this.plots[lastKept].id)) lastKept--;
    const unchanged = new Set(
      this.plots.slice(0, Math.max(lastKept, 0)).map((p) => p.id),
    );
    const newest = data.plots.at(-1)?.id;
    const next: Record<PlotId, string> = {};
    for (const p of data.plots) {
      const keep = unchanged.has(p.id) || p.id === newest;
      next[p.id] = keep ? (this.thumbUpids[p.id] ?? upid) : upid;
    }
    this.thumbUpids = next;
    clearTimeout(this.settleTimer);
    this.settleSince ??= Date.now();
    const wait = Math.min(
      THUMB_SETTLE,
      this.settleSince + THUMB_MAX_WAIT - Date.now(),
    );
    this.settleTimer = setTimeout(() => this.settleThumbs(), wait);

    this.plots = data.plots;
    this.upid = upid;
    this.page = data.plots.length;
    if (data.state.title !== undefined) {
      this.title = data.state.title;
    }
  }

  private settleThumbs() {
    this.settleSince = undefined;
    const id = this.plots.at(-1)?.id;
    if (id !== undefined && this.thumbUpids[id] !== this.upid) {
      this.thumbUpids = { ...this.thumbUpids, [id]: this.upid };
    }
  }

  setView(size: [number, number], pixels: [number, number], dpr: number) {
    const [w, h] = this.viewSize;
    const [pw, ph] = this.viewPixels;
    if (w !== size[0] || h !== size[1]) this.viewSize = size;
    if (pw !== pixels[0] || ph !== pixels[1]) {
      this.viewPixels = pixels;
      this.#requested = [pixels, ...this.#requested.slice(0, 7)];
    }
    if (this.dpr !== dpr) this.dpr = dpr;
  }

  // Renderer of shown plots. Inlined ones need SVG as portable SVG.
  private shown(inline: boolean): Pick<PlotRequest, "renderer" | "inline"> {
    switch (this.renderer) {
      case "png":
        return { renderer: "png" };
      case "svg":
        return { renderer: inline ? "svgp" : "svg" };
      default:
        return { renderer: "auto", inline };
    }
  }

  // The main image, as PlotDisplay shows it; null when inlined.
  get mainImageUrl(): string | null {
    if (this.inline) return null;
    return this.getPlotImageUrl(this.shown(false));
  }

  // The plot to inline (SVG, or an image if it comes as PNG), null when
  // not inlined.
  get inlineUrl(): string | null {
    if (!this.inline) return null;
    return this.getPlotImageUrl(this.shown(true));
  }

  // The shown plot as SVG, for downloads: never "auto", so it is SVG. In
  // CSS pixels, as the view shows it.
  get svgUrl(): string | null {
    const id = this.currentPlotId;
    const [width, height] = this.viewSize;
    if (!id || width === 0 || height === 0) return null;
    return getPlotUrl(
      this.base,
      { id, width, height, zoom: this.zoom, renderer: "svg" },
      this.token,
      this.cacheKey(),
    );
  }

  // CSS size of a plot of w x h pixels. A plot at device pixels this view
  // asked for (now, or before: the stored size while R is busy) is shown at
  // 1/dpr, anything else (a stored size from R) at its own size.
  cssSize(w: number, h: number): [number, number] {
    const device = this.#requested.some(
      ([pw, ph]) => Math.abs(w - pw) <= 1 && Math.abs(h - ph) <= 1,
    );
    return device ? [w / this.dpr, h / this.dpr] : [w, h];
  }

  // The last device pixel sizes of the view, newest first.
  #requested: [number, number][] = [];

  // The newest plot's thumbnail, while that plot is shown as an image, shares
  // its URL: the browser fetches and decodes it once for both. It then shows
  // the plot as the view does, at the view's zoom.
  sharedThumbUrl(plotId: PlotId): string | null {
    if (plotId !== this.currentPlotId || plotId !== this.plots.at(-1)?.id) {
      return null;
    }
    const [width, height] = this.viewSize;
    const aspect = width / height;
    if (!(aspect >= SHARE_ASPECT_MIN && aspect <= SHARE_ASPECT_MAX))
      return null;
    return this.mainImageUrl;
  }

  cacheKey(upid: string = this.upid): string {
    return this.serverId ? `${this.serverId}-${upid}` : upid;
  }

  getThumbnailUrl(plotId: PlotId): string {
    return getPlotUrl(
      this.base,
      { id: plotId, ...this.shown(false) },
      this.token,
      this.cacheKey(this.thumbUpids[plotId] ?? this.upid),
    );
  }

  // The current plot at the view's device pixels (zoom times
  // devicePixelRatio), so it fills the view at the same size as at a ratio
  // of 1.
  private getPlotImageUrl(
    format: Pick<PlotRequest, "renderer" | "inline">,
  ): string | null {
    const id = this.currentPlotId;
    const [width, height] = this.viewPixels;
    if (!id || width === 0 || height === 0) return null;
    return getPlotUrl(
      this.base,
      { id, width, height, zoom: this.zoom * this.dpr, ...format },
      this.token,
      this.cacheKey(),
    );
  }

  nextPage() {
    if (this.plots.length === 0) return;
    this.page = this.page >= this.plots.length ? 1 : this.page + 1;
  }

  prevPage() {
    if (this.plots.length === 0) return;
    this.page = this.page <= 1 ? this.plots.length : this.page - 1;
  }

  newestPage() {
    if (this.plots.length === 0) return;
    this.page = this.plots.length;
  }

  setPage(plotId: PlotId) {
    const idx = this.plots.findIndex((p) => p.id === plotId);
    if (idx >= 0) {
      this.page = idx + 1;
    }
  }

  zoomIn() {
    this.zoom += SCALE_STEP;
  }

  zoomOut() {
    if (this.zoom - SCALE_STEP > SCALE_MIN) {
      this.zoom -= SCALE_STEP;
    }
  }

  zoomReset() {
    this.zoom = SCALE_DEFAULT;
  }
}

export const plotsStore = new PlotsStore();
