export interface ConnectionParams {
  // Candidate API base URLs (ending in "/"), tried in order on connect.
  // The page location comes first: a page served by httpgd (directly or
  // through a proxy) always reaches its own server there. An explicit `hgd=`
  // server is the fallback, for editors that load the page from elsewhere.
  bases: string[];
  token?: string;
  allowWebsockets: boolean;
  sidebarHidden: boolean;
  // Format of the shown plots: "auto" (SVG or PNG, whichever the server
  // expects to show faster), "svg" or "png".
  renderer: ViewRenderer;
}

export type ViewRenderer = "auto" | "svg" | "png";

function viewRenderer(value: string | null): ViewRenderer {
  const v = value?.toLowerCase();
  return v === "svg" || v === "png" ? v : "auto";
}

function flag(params: URLSearchParams, names: string[], fallback: boolean) {
  for (const name of names) {
    const v = params.get(name);
    if (v !== null) return !["0", "false"].includes(v.toLowerCase());
  }
  return fallback;
}

// Directory the client page was served from, so path-prefixed reverse
// proxies (code-server /proxy/<port>/, JupyterHub, RStudio /p/<id>/) work.
export function pageBase(href: string): string {
  const url = new URL(".", href);
  url.pathname = url.pathname.replace(/\/live\/$/, "/");
  return url.href;
}

// Base URL from a `hgd=` value: host:port[/prefix] or a full http(s)/ws(s) URL.
export function explicitBase(value: string, pageProtocol: string): string {
  let v = value.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(v)?.[1].toLowerCase();
  if (scheme === "ws" || scheme === "wss") {
    v = v.replace(/^ws/i, "http");
  } else if (!scheme) {
    v = `${pageProtocol === "https:" ? "https" : "http"}://${v}`;
  }
  const url = new URL(v);
  url.pathname = url.pathname.replace(/\/live\/?$/, "/");
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  url.search = "";
  url.hash = "";
  return url.href;
}

export function parseConnectionParams(
  href: string = window.location.href,
): ConnectionParams {
  const page = new URL(href);
  const params = page.searchParams;
  const bases: string[] = [];
  if (page.protocol === "http:" || page.protocol === "https:") {
    bases.push(pageBase(href));
  }
  const explicit = params.get("hgd") || params.get("host");
  if (explicit) {
    try {
      const base = explicitBase(explicit, page.protocol);
      if (!bases.includes(base)) bases.push(base);
    } catch {
      // invalid value: ignore
    }
  }
  if (bases.length === 0) bases.push(pageBase(href));
  return {
    bases,
    token: params.get("token") || undefined,
    allowWebsockets: flag(params, ["ws", "websockets"], true),
    sidebarHidden: !flag(params, ["sidebar", "history"], true),
    renderer: viewRenderer(params.get("renderer")),
  };
}

export function apiUrl(base: string, path: string): URL {
  return new URL(path, base);
}

export function wsUrl(base: string): string {
  return base.replace(/^http/i, "ws");
}
