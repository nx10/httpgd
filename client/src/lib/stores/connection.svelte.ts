import type { RendererResponse } from "$lib/httpgd/types";

class ConnectionStore {
  connected = $state(false);
  deviceActive = $state(true);
  renderers = $state<RendererResponse[]>([]);

  // A lost connection takes priority over the inactive indicator.
  get showInactive(): boolean {
    return this.connected && !this.deviceActive;
  }

  setConnected(value: boolean) {
    this.connected = value;
  }

  setDeviceActive(value: boolean) {
    this.deviceActive = value;
  }

  setRenderers(value: RendererResponse[]) {
    this.renderers = value;
  }
}

export const connectionStore = new ConnectionStore();
