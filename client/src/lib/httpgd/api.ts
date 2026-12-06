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

// State reads are answered by the server thread; remove, clear and renders
// wait for R, which can be busy.
const READ_TIMEOUT = 5000;
export const R_TIMEOUT = 30000;

// A stuck request (half-open connection, sleeping laptop, proxy holding it)
// must fail, or the serialized polls and refreshes stall behind it.
export function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), ms);
  return ctrl.signal;
}

async function fetchOk(
  url: URL,
  token?: string,
  timeout = READ_TIMEOUT,
  okStatuses: number[] = [],
): Promise<Response> {
  const res = await fetch(url, {
    headers: headers(token),
    signal: timeoutSignal(timeout),
  });
  if (!res.ok && !okStatuses.includes(res.status)) {
    throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  }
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
  const info = await fetchJson<InfoResponse>(apiUrl(base, "info"), token);
  // Anything else answering at this address is not a httpgd server.
  if (typeof info?.id !== "string") throw new Error("Not a httpgd server");
  return info;
}

// CSS of the device's web fonts, "" without.
export async function fetchWebFonts(
  base: string,
  token?: string,
): Promise<string> {
  // 404: a server without the route, so without web fonts.
  const res = await fetchOk(apiUrl(base, "fonts.css"), token, undefined, [404]);
  return res.status === 404 ? "" : res.text();
}

// A plot to inline: SVG markup, or an image (renderer "auto" may answer
// with PNG).
export type FetchedPlot = { svg: string } | { image: Blob };

export async function fetchPlot(
  url: string,
  signal: AbortSignal,
): Promise<FetchedPlot> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  const type = res.headers.get("Content-Type") ?? "";
  if (type.startsWith("image/svg+xml")) return { svg: await res.text() };
  return { image: await res.blob() };
}

export async function removePlot(
  base: string,
  req: RemoveRequest,
  token?: string,
): Promise<void> {
  const url = apiUrl(base, "remove");
  url.searchParams.set("id", req.id);
  // 404: already removed (e.g. a fast double delete).
  await fetchOk(url, token, R_TIMEOUT, [404]);
}

export async function clearPlots(base: string, token?: string): Promise<void> {
  // 404: nothing to clear.
  await fetchOk(apiUrl(base, "clear"), token, R_TIMEOUT, [404]);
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
    url.searchParams.set(
      "width",
      Math.max(1, Math.round(req.width)).toString(),
    );
  if (req.height != null)
    url.searchParams.set(
      "height",
      Math.max(1, Math.round(req.height)).toString(),
    );
  if (req.zoom != null) url.searchParams.set("zoom", req.zoom.toString());
  if (req.inline) url.searchParams.set("inline", "true");
  if (req.download) url.searchParams.set("download", req.download);
  if (token) url.searchParams.set("token", token);
  if (cacheStr) url.searchParams.set("c", cacheStr);
  return url.toString();
}
