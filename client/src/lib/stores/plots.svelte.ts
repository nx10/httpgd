import type { IdResponse, PlotsResponse, PlotId } from "$lib/httpgd/types";
import { getPlotUrl } from "$lib/httpgd/api";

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
  // Size of the plot view; PlotDisplay sets it with its own, so the URLs of
  // the main image and a shared thumbnail always match.
  viewSize = $state.raw<[number, number]>([0, 0]);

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

  // The main image, as PlotDisplay shows it; null when inlined.
  get mainImageUrl(): string | null {
    const [width, height] = this.viewSize;
    if (this.inline || width === 0 || height === 0) return null;
    return this.getPlotImageUrl(width, height);
  }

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
      { id: plotId },
      this.token,
      this.cacheKey(this.thumbUpids[plotId] ?? this.upid),
    );
  }

  getPlotImageUrl(
    width: number,
    height: number,
    renderer?: string,
  ): string | null {
    const id = this.currentPlotId;
    if (!id) return null;
    return getPlotUrl(
      this.base,
      { id, width, height, zoom: this.zoom, renderer },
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
