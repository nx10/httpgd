import type { IdResponse, PlotsResponse, PlotId } from "$lib/httpgd/types";
import { getPlotUrl } from "$lib/httpgd/api";

const SCALE_DEFAULT = 1.25;
const SCALE_STEP = SCALE_DEFAULT / 12.0;
const SCALE_MIN = 0.5;

class PlotsStore {
  plots = $state<IdResponse[]>([]);
  upid = $state("0");
  page = $state(1);
  zoom = $state(SCALE_DEFAULT);
  title = $state("httpgd");
  // Plot ids and upids restart with every device, so plot URLs include the
  // server instance id to stay unique across restarts on the same port.
  serverId = $state("");
  // upid each plot had when it was last the newest plot.
  private thumbUpids = $state.raw<Record<PlotId, string>>({});

  host = "";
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

  configure(host: string, token?: string) {
    this.host = host;
    this.token = token;
  }

  setServerId(id: string) {
    if (id === this.serverId) return;
    this.serverId = id;
    this.thumbUpids = {};
  }

  updatePlots(data: PlotsResponse) {
    const upid = data.state.upid.toString();
    // Only the newest plot can change. unigd draws on the last page, which is
    // an older plot again once the newest is removed. A plot may have changed
    // since the last update iff it was newest at some point in between, i.e.
    // no plot after it in the previous list survives (removed plots never
    // return). Those take the current upid, the rest keep their key.
    const current = new Set(data.plots.map((p) => p.id));
    const lastKept = this.plots.findLastIndex((p) => current.has(p.id));
    const unchanged = new Set(this.plots.slice(0, lastKept).map((p) => p.id));
    const next: Record<PlotId, string> = {};
    for (const p of data.plots) {
      next[p.id] = unchanged.has(p.id) ? (this.thumbUpids[p.id] ?? upid) : upid;
    }
    this.thumbUpids = next;

    this.plots = data.plots;
    this.upid = upid;
    this.page = data.plots.length;
    if (data.state.title !== undefined) {
      this.title = data.state.title;
    }
  }

  cacheKey(upid: string = this.upid): string {
    return this.serverId ? `${this.serverId}-${upid}` : upid;
  }

  getThumbnailUrl(plotId: PlotId): string {
    return getPlotUrl(
      this.host,
      { id: plotId },
      this.token,
      this.cacheKey(this.thumbUpids[plotId] ?? this.upid),
    );
  }

  getPlotImageUrl(
    width: number,
    height: number,
    plotId?: PlotId | null,
  ): string | null {
    const id = plotId ?? this.currentPlotId;
    if (!id) return null;
    return getPlotUrl(
      this.host,
      { id, width, height, zoom: this.zoom },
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
