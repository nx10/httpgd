import type {
  StateResponse,
  PlotsResponse,
  RendererResponse,
  InfoResponse,
} from "./types";
import {
  fetchState,
  fetchPlots,
  fetchRenderers,
  fetchInfo,
  fetchWebFonts,
} from "./api";
import { WebSocketManager } from "./websocket";
import { wsUrl } from "./url";

const POLL_INTERVAL = 500;
const POLL_RETRY_INTERVAL = 2000;
// Consecutive WebSocket failures before falling back to polling, if plain
// HTTP still works (e.g. a proxy that does not forward WebSockets).
const WS_FALLBACK_FAILURES = 3;
// After falling back to polling, try the WebSocket again this often.
const WS_RETRY_INTERVAL = 5 * 60 * 1000;

enum ConnectionMode {
  NONE,
  POLL,
  WEBSOCKET,
}

export interface ConnectionCallbacks {
  onInfoChanged: (info: InfoResponse) => void;
  onPlotsChanged: (plots: PlotsResponse) => void;
  onConnectionChanged: (connected: boolean) => void;
  onDeviceActiveChanged: (active: boolean) => void;
  onRenderersChanged: (renderers: RendererResponse[]) => void;
  onTitleChanged: (title: string) => void;
  onWebFontsChanged: (css: string) => void;
}

export class Connection {
  private bases: string[];
  private token?: string;
  private allowWebsockets: boolean;
  private callbacks: ConnectionCallbacks;

  private mode = ConnectionMode.NONE;
  // Bumped on disconnect; async results of an older session are dropped.
  private generation = 0;
  private connected?: boolean;
  private baseResolved = false;
  private lastState?: StateResponse;
  // Counts handled states, to drop a fetched state that a newer one overtook.
  private stateSeq = 0;
  private wsRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private wsManager: WebSocketManager | null = null;
  private probing = false;
  private refresh: Promise<void> | null = null;
  private infoPending = false;
  private plotsPending = false;
  // Until /fonts.css answered for this server.
  private webFontsPending = false;

  // API base URL in use (ends in "/").
  base: string;
  info?: InfoResponse;
  renderers: RendererResponse[] = [];
  plots?: PlotsResponse;

  constructor(
    bases: string[],
    token: string | undefined,
    allowWebsockets: boolean,
    callbacks: ConnectionCallbacks,
  ) {
    this.bases = bases;
    this.base = bases[0];
    this.token = token;
    this.allowWebsockets = allowWebsockets;
    this.callbacks = callbacks;
  }

  async connect(): Promise<void> {
    const gen = this.generation;
    // Report the first state of a (possibly new) server unconditionally.
    this.lastState = undefined;
    this.connected = undefined;
    this.baseResolved = false;
    await this.refreshAll();
    if (gen !== this.generation) return;

    if (this.allowWebsockets) {
      this.startWebSocket();
    } else {
      this.startPolling();
    }
  }

  disconnect(): void {
    this.generation++;
    this.stopPolling();
    if (this.wsRetryTimer) clearTimeout(this.wsRetryTimer);
    this.wsRetryTimer = null;
    this.wsManager?.disconnect();
    this.wsManager = null;
    this.mode = ConnectionMode.NONE;
    // The old session's chain and probe end on their own; their results are
    // dropped by the generation checks.
    this.refresh = null;
    this.infoPending = false;
    this.plotsPending = false;
    this.probing = false;
  }

  async reconnect(): Promise<void> {
    this.disconnect();
    await this.connect();
  }

  getUpid(): string {
    return this.plots?.state.upid.toString() ?? "0";
  }

  private setConnected(connected: boolean): void {
    if (this.connected === connected) return;
    this.connected = connected;
    if (!connected) this.lastState = undefined;
    this.callbacks.onConnectionChanged(connected);
  }

  // Info before renderers and plots, so plot URLs carry the server id. Only
  // one chain runs at a time; requests meanwhile are folded into it.
  private refreshAll(): Promise<void> {
    this.infoPending = true;
    return this.runRefresh();
  }

  private requestPlots(): void {
    this.plotsPending = true;
    this.runRefresh();
  }

  private runRefresh(): Promise<void> {
    if (!this.refresh) {
      const gen = this.generation;
      this.refresh = (async () => {
        await Promise.resolve(); // this.refresh is set before the body runs
        try {
          while (
            gen === this.generation &&
            (this.infoPending || this.plotsPending)
          ) {
            if (this.infoPending) {
              this.infoPending = false;
              if (!(await this.updateInfo(gen))) {
                if (gen === this.generation) this.plotsPending = false;
                return;
              }
              await this.updateRenderers(gen);
              this.webFontsPending = true;
              this.plotsPending = true;
            }
            if (this.plotsPending) {
              this.plotsPending = false;
              // Before plots, so the first plot is shown in the right mode.
              if (this.webFontsPending) await this.updateWebFonts(gen);
              await this.updatePlots(gen);
            }
          }
        } finally {
          if (gen === this.generation) this.refresh = null;
        }
      })();
    }
    return this.refresh;
  }

  // Until one answers, every candidate base is tried (the page location
  // first, then an explicit `hgd=` server).
  private async updateInfo(gen: number): Promise<boolean> {
    const candidates = this.baseResolved ? [this.base] : this.bases;
    for (const base of candidates) {
      try {
        const info = await fetchInfo(base, this.token);
        if (gen !== this.generation) return false;
        this.base = base;
        this.baseResolved = true;
        this.info = info;
        this.callbacks.onInfoChanged(info);
        return true;
      } catch {
        // try the next candidate
      }
    }
    return false;
  }

  private async updateRenderers(gen: number): Promise<void> {
    try {
      const renderers = await fetchRenderers(this.base, this.token);
      if (gen !== this.generation) return;
      this.renderers = renderers;
      this.callbacks.onRenderersChanged(this.renderers);
    } catch {
      // ignore fetch errors
    }
  }

  // On errors the mode stays as it is, and the next state retries.
  private async updateWebFonts(gen: number): Promise<void> {
    try {
      const css = await fetchWebFonts(this.base, this.token);
      if (gen !== this.generation) return;
      this.webFontsPending = false;
      this.callbacks.onWebFontsChanged(css);
    } catch {
      // retried
    }
  }

  private async updatePlots(gen: number): Promise<void> {
    try {
      const plots = await fetchPlots(this.base, this.token);
      if (gen !== this.generation) return;
      this.plots = plots;
      this.callbacks.onPlotsChanged(this.plots);
    } catch {
      // ignore fetch errors
    }
  }

  private async fetchStateOnce(gen: number): Promise<void> {
    const seq = this.stateSeq;
    try {
      const state = await fetchState(this.base, this.token);
      if (gen === this.generation && seq === this.stateSeq) {
        this.handleRemoteState(state);
      }
    } catch {
      // the next state message or poll catches up
    }
  }

  private startWebSocket(): void {
    this.stopPolling();
    this.mode = ConnectionMode.WEBSOCKET;
    const gen = this.generation;

    const manager = new WebSocketManager(
      () => {
        const url = new URL(wsUrl(this.base));
        if (this.token) url.searchParams.set("token", this.token);
        return url.toString();
      },
      (state) => {
        if (gen === this.generation) this.handleRemoteState(state);
      },
      (open) => {
        if (gen !== this.generation) return;
        if (open) {
          this.setConnected(true);
          // Catch up on anything missed while disconnected (plots, and info
          // on a new server id).
          if (!this.info) this.refreshAll();
          this.fetchStateOnce(gen);
        } else {
          this.onWebSocketFailure(gen, manager);
        }
      },
    );
    this.wsManager = manager;
    manager.connect();
  }

  // Probe plain HTTP on every WebSocket failure. If it answers, the server
  // is up and only the socket failed (e.g. a proxy that refuses WebSockets):
  // stay connected, keep the view current and fall back to polling after
  // repeated failures. Otherwise report the connection lost.
  private async onWebSocketFailure(
    gen: number,
    manager: WebSocketManager,
  ): Promise<void> {
    if (!this.baseResolved) this.refreshAll();
    if (this.probing) return;
    this.probing = true;
    const seq = this.stateSeq;
    let state: StateResponse | undefined;
    try {
      state = await fetchState(this.base, this.token);
    } catch {
      state = undefined;
    }
    if (gen !== this.generation) return;
    this.probing = false;
    // The socket may have reconnected meanwhile.
    if (this.wsManager !== manager || manager.open) return;
    if (!state) {
      this.setConnected(false);
      return;
    }
    this.setConnected(true);
    if (seq === this.stateSeq) this.handleRemoteState(state);
    if (manager.failures >= WS_FALLBACK_FAILURES) this.fallBackToPolling();
  }

  private fallBackToPolling(): void {
    console.warn("httpgd: WebSocket unavailable, falling back to polling.");
    this.wsManager?.disconnect();
    this.wsManager = null;
    this.startPolling();
    const gen = this.generation;
    this.wsRetryTimer = setTimeout(() => {
      this.wsRetryTimer = null;
      if (gen === this.generation && this.mode === ConnectionMode.POLL) {
        this.startWebSocket();
      }
    }, WS_RETRY_INTERVAL);
  }

  private startPolling(): void {
    this.stopPolling();
    this.mode = ConnectionMode.POLL;
    this.schedulePoll(0);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  // Each poll is scheduled after the previous one finished, so slow
  // responses cannot pile up or apply out of order.
  private schedulePoll(delay: number): void {
    const gen = this.generation;
    this.pollTimer = setTimeout(() => this.poll(gen), delay);
  }

  private async poll(gen: number): Promise<void> {
    this.pollTimer = null;
    let state: StateResponse;
    try {
      state = await fetchState(this.base, this.token);
    } catch {
      if (gen !== this.generation || this.mode !== ConnectionMode.POLL) return;
      this.setConnected(false);
      if (!this.baseResolved) this.refreshAll();
      this.schedulePoll(POLL_RETRY_INTERVAL);
      return;
    }
    if (gen !== this.generation || this.mode !== ConnectionMode.POLL) return;
    this.setConnected(true);
    this.handleRemoteState(state);
    this.schedulePoll(POLL_INTERVAL);
  }

  private handleRemoteState(state: StateResponse): void {
    this.stateSeq++;
    const old = this.lastState;
    this.lastState = state;

    if (!old || old.active !== state.active) {
      this.callbacks.onDeviceActiveChanged(state.active);
    }

    if (state.title !== undefined && (!old || old.title !== state.title)) {
      this.callbacks.onTitleChanged(state.title);
    }

    // Missing info (failed initial fetch) or a new server id (device restarted
    // on this port, so plot ids and upids restart): refresh info first.
    if (!this.info || (state.id !== undefined && state.id !== this.info.id)) {
      this.refreshAll();
    } else if (
      !old ||
      old.upid !== state.upid ||
      old.hsize !== state.hsize ||
      this.webFontsPending
    ) {
      this.requestPlots();
    }
  }
}
