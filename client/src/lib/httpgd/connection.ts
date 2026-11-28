import type {
  StateResponse,
  PlotsResponse,
  RendererResponse,
  InfoResponse,
} from "./types";
import { fetchState, fetchPlots, fetchRenderers, fetchInfo } from "./api";
import { WebSocketManager } from "./websocket";
import { wsUrl } from "./url";

const POLL_INTERVAL = 500;
const POLL_RETRY_INTERVAL = 2000;
// Consecutive WebSocket failures before falling back to polling, if plain
// HTTP still works (e.g. a proxy that does not forward WebSockets).
const WS_FALLBACK_FAILURES = 3;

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
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private wsManager: WebSocketManager | null = null;
  private probing = false;
  private refresh: Promise<void> | null = null;
  private infoPending = false;
  private plotsPending = false;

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
    this.wsManager?.disconnect();
    this.wsManager = null;
    this.mode = ConnectionMode.NONE;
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
      this.refresh = (async () => {
        try {
          while (this.infoPending || this.plotsPending) {
            if (this.infoPending) {
              this.infoPending = false;
              if (!(await this.updateInfo())) {
                this.plotsPending = false;
                return;
              }
              await this.updateRenderers();
              this.plotsPending = true;
            }
            if (this.plotsPending) {
              this.plotsPending = false;
              await this.updatePlots();
            }
          }
        } finally {
          this.refresh = null;
        }
      })();
    }
    return this.refresh;
  }

  // Until one answers, every candidate base is tried (an explicit `hgd=`
  // host first, then the page location).
  private async updateInfo(): Promise<boolean> {
    const candidates = this.baseResolved ? [this.base] : this.bases;
    for (const base of candidates) {
      try {
        const info = await fetchInfo(base, this.token);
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

  private async updateRenderers(): Promise<void> {
    try {
      this.renderers = await fetchRenderers(this.base, this.token);
      this.callbacks.onRenderersChanged(this.renderers);
    } catch {
      // ignore fetch errors
    }
  }

  private async updatePlots(): Promise<void> {
    try {
      this.plots = await fetchPlots(this.base, this.token);
      this.callbacks.onPlotsChanged(this.plots);
    } catch {
      // ignore fetch errors
    }
  }

  private async fetchStateOnce(gen: number): Promise<void> {
    try {
      const state = await fetchState(this.base, this.token);
      if (gen === this.generation) this.handleRemoteState(state);
    } catch {
      // the next state message or poll catches up
    }
  }

  private startWebSocket(): void {
    this.stopPolling();
    this.mode = ConnectionMode.WEBSOCKET;
    const gen = this.generation;

    const manager = new WebSocketManager(
      () => wsUrl(this.base),
      (state) => {
        if (gen === this.generation) this.handleRemoteState(state);
      },
      (connected) => {
        if (gen !== this.generation) return;
        this.setConnected(connected);
        if (connected) {
          // Catch up on anything missed while disconnected (lastState was
          // reset, so this refreshes plots, and info on a new server id).
          if (!this.info) this.refreshAll();
          this.fetchStateOnce(gen);
        } else if (!this.baseResolved) {
          this.refreshAll();
        } else if (manager.failures >= WS_FALLBACK_FAILURES) {
          this.fallBackToPolling(gen);
        }
      },
    );
    this.wsManager = manager;
    manager.connect();
  }

  private async fallBackToPolling(gen: number): Promise<void> {
    if (this.probing) return;
    this.probing = true;
    try {
      await fetchState(this.base, this.token);
    } catch {
      return; // server unreachable: keep retrying the WebSocket
    } finally {
      this.probing = false;
    }
    if (gen !== this.generation || this.mode !== ConnectionMode.WEBSOCKET) {
      return;
    }
    console.warn("httpgd: WebSocket unavailable, falling back to polling.");
    this.wsManager?.disconnect();
    this.wsManager = null;
    this.startPolling();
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
    } else if (!old || old.upid !== state.upid || old.hsize !== state.hsize) {
      this.requestPlots();
    }
  }
}
