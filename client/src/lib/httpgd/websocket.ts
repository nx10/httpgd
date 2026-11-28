import type { StateResponse } from "./types";

export type WsMessageHandler = (state: StateResponse) => void;
export type WsStatusHandler = (connected: boolean) => void;

const RETRY_MIN = 500;
const RETRY_MAX = 5000;

// Reconnects with exponential backoff until disconnect() is called.
export class WebSocketManager {
  private ws: WebSocket | null = null;
  private url: () => string;
  private onMessage: WsMessageHandler;
  private onStatus: WsStatusHandler;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  // Consecutive attempts that failed or closed since the last open.
  failures = 0;
  open = false;

  constructor(
    url: () => string,
    onMessage: WsMessageHandler,
    onStatus: WsStatusHandler,
  ) {
    this.url = url;
    this.onMessage = onMessage;
    this.onStatus = onStatus;
  }

  connect(): void {
    this.closed = false;
    this.clearReconnect();

    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url());
    } catch {
      this.fail();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.failures = 0;
      this.open = true;
      this.onStatus(true);
    };

    ws.onmessage = (event) => {
      try {
        const data: StateResponse = JSON.parse(event.data);
        this.onMessage(data);
      } catch {
        // ignore malformed messages
      }
    };

    ws.onclose = () => {
      this.ws = null;
      this.open = false;
      this.fail();
    };

    ws.onerror = () => {
      ws.close();
    };
  }

  disconnect(): void {
    this.closed = true;
    this.open = false;
    this.clearReconnect();
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.close();
      this.ws = null;
    }
  }

  private fail(): void {
    this.failures++;
    this.onStatus(false);
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.closed) return;
    this.clearReconnect();
    const delay = Math.min(RETRY_MIN * 2 ** (this.failures - 1), RETRY_MAX);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
