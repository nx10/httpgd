import type {
  StateResponse,
  PlotsResponse,
  RendererResponse,
  InfoResponse,
  PlotRequest,
  RemoveRequest,
} from "./types";
import { apiUrl } from "./url";

function headers(token?: string): HeadersInit {
  const h: Record<string, string> = {};
  if (token) {
    h["X-HTTPGD-TOKEN"] = token;
  }
  return h;
}

async function fetchOk(url: URL, token?: string): Promise<Response> {
  const res = await fetch(url, { headers: headers(token) });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res;
}

async function fetchJson<T>(url: URL, token?: string): Promise<T> {
  return (await fetchOk(url, token)).json();
}

export async function fetchState(
  base: string,
  token?: string,
): Promise<StateResponse> {
  return fetchJson<StateResponse>(apiUrl(base, "state"), token);
}

export async function fetchPlots(
  base: string,
  token?: string,
): Promise<PlotsResponse> {
  return fetchJson<PlotsResponse>(apiUrl(base, "plots"), token);
}

export async function fetchRenderers(
  base: string,
  token?: string,
): Promise<RendererResponse[]> {
  const data = await fetchJson<{ renderers: RendererResponse[] }>(
    apiUrl(base, "renderers"),
    token,
  );
  return data.renderers;
}

export async function fetchInfo(
  base: string,
  token?: string,
): Promise<InfoResponse> {
  return fetchJson<InfoResponse>(apiUrl(base, "info"), token);
}

export async function removePlot(
  base: string,
  req: RemoveRequest,
  token?: string,
): Promise<void> {
  const url = apiUrl(base, "remove");
  url.searchParams.set("id", req.id);
  await fetchOk(url, token);
}

export async function clearPlots(base: string, token?: string): Promise<void> {
  await fetchOk(apiUrl(base, "clear"), token);
}

export function getPlotUrl(
  base: string,
  req: PlotRequest,
  token?: string,
  cacheStr?: string,
): string {
  const url = apiUrl(base, "plot");
  if (req.id) url.searchParams.set("id", req.id);
  if (req.renderer) url.searchParams.set("renderer", req.renderer);
  if (req.width != null)
    url.searchParams.set("width", Math.round(req.width).toString());
  if (req.height != null)
    url.searchParams.set("height", Math.round(req.height).toString());
  if (req.zoom != null) url.searchParams.set("zoom", req.zoom.toString());
  if (req.download) url.searchParams.set("download", req.download);
  if (token) url.searchParams.set("token", token);
  if (cacheStr) url.searchParams.set("c", cacheStr);
  return url.toString();
}
