import type {
  StateResponse,
  PlotsResponse,
  RendererResponse,
  InfoResponse,
} from "./types";
import { fetchState, fetchPlots, fetchRenderers, fetchInfo } from "./api";
import { WebSocketManager } from "./websocket";

const POLL_INTERVAL = 500;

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
  private host: string;
  private token?: string;
  private allowWebsockets: boolean;
  private callbacks: ConnectionCallbacks;

  private mode = ConnectionMode.NONE;
  private lastState?: StateResponse;
  private pollConnected = false;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private wsManager: WebSocketManager | null = null;
  private refresh: Promise<void> | null = null;
  private plotsPending = false;
  private plotsSeq = 0;
  private plotsApplied = 0;

  info?: InfoResponse;
  renderers: RendererResponse[] = [];
  plots?: PlotsResponse;

  constructor(
    host: string,
    token: string | undefined,
    allowWebsockets: boolean,
    callbacks: ConnectionCallbacks,
  ) {
    this.host = host;
    this.token = token;
    this.allowWebsockets = allowWebsockets;
    this.callbacks = callbacks;
  }

  async connect(): Promise<void> {
    // Report the first state of a (possibly new) server unconditionally.
    this.lastState = undefined;
    if (this.refresh) await this.refresh;
    await this.refreshAll();

    if (this.allowWebsockets) {
      this.startWebSocket();
    } else {
      this.startPolling();
    }
  }

  disconnect(): void {
    this.stopPolling();
    this.wsManager?.disconnect();
    this.wsManager = null;
    this.mode = ConnectionMode.NONE;
  }

  // Info before renderers and plots, so plot URLs carry the server id. Only
  // one chain runs at a time; plot requests meanwhile join its last fetch.
  private refreshAll(): Promise<void> {
    if (!this.refresh) {
      this.refresh = (async () => {
        try {
          if (!(await this.updateInfo())) return;
          await this.updateRenderers();
          do {
            this.plotsPending = false;
            await this.updatePlots();
          } while (this.plotsPending);
        } finally {
          this.refresh = null;
        }
      })();
    }
    return this.refresh;
  }

  private requestPlots(): void {
    if (this.refresh) {
      this.plotsPending = true;
    } else {
      this.updatePlots();
    }
  }

  private async updateInfo(): Promise<boolean> {
    try {
      this.info = await fetchInfo(this.host, this.token);
      this.callbacks.onInfoChanged(this.info);
      return true;
    } catch {
      return false;
    }
  }

  private async updateRenderers(): Promise<void> {
    try {
      this.renderers = await fetchRenderers(this.host, this.token);
      this.callbacks.onRenderersChanged(this.renderers);
    } catch {
      // ignore fetch errors
    }
  }

  async updatePlots(): Promise<void> {
    const seq = ++this.plotsSeq;
    try {
      const plots = await fetchPlots(this.host, this.token);
      // Drop a response that a newer one already overtook.
      if (seq <= this.plotsApplied) return;
      this.plotsApplied = seq;
      this.plots = plots;
      this.callbacks.onPlotsChanged(plots);
    } catch {
      // ignore fetch errors
    }
  }

  getUpid(): string {
    return this.plots?.state.upid.toString() ?? "0";
  }

  async reconnect(): Promise<void> {
    this.disconnect();
    await this.connect();
  }

  private startWebSocket(): void {
    this.stopPolling();
    this.mode = ConnectionMode.WEBSOCKET;

    this.wsManager = new WebSocketManager(
      this.host,
      this.token,
      (state) => this.handleRemoteState(state),
      (connected) => {
        if (connected) {
          this.callbacks.onConnectionChanged(true);
          // Refresh on reconnect, retrying info if it failed before.
          if (!this.info) {
            this.refreshAll();
          } else {
            this.updateRenderers();
            this.requestPlots();
          }
        } else {
          this.callbacks.onConnectionChanged(false);
          this.wsManager?.disconnect();
          this.wsManager = null;
          this.stopPolling();
          this.mode = ConnectionMode.NONE;
        }
      },
    );
    this.wsManager.connect();
  }

  private startPolling(): void {
    this.stopPolling();
    this.mode = ConnectionMode.POLL;
    this.pollConnected = false;
    this.pollTimer = setInterval(() => this.poll(), POLL_INTERVAL);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async poll(): Promise<void> {
    try {
      const state = await fetchState(this.host, this.token);
      if (!this.pollConnected) {
        this.pollConnected = true;
        this.callbacks.onConnectionChanged(true);
      }
      this.handleRemoteState(state);
    } catch {
      if (this.mode === ConnectionMode.POLL) {
        this.callbacks.onConnectionChanged(false);
        this.stopPolling();
        this.mode = ConnectionMode.NONE;
      }
    }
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
