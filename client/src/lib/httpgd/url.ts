export interface ConnectionParams {
  // Candidate API base URLs (ending in "/"), tried in order on connect.
  bases: string[];
  token?: string;
  allowWebsockets: boolean;
  sidebarHidden: boolean;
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
  const explicit = params.get("hgd") || params.get("host");
  if (explicit) {
    try {
      bases.push(explicitBase(explicit, page.protocol));
    } catch {
      // invalid value: fall back to the page location
    }
  }
  const own = pageBase(href);
  if (!bases.includes(own)) bases.push(own);
  return {
    bases,
    token: params.get("token") || undefined,
    allowWebsockets: flag(params, ["ws", "websockets"], true),
    sidebarHidden: !flag(params, ["sidebar", "history"], true),
  };
}

export function apiUrl(base: string, path: string): URL {
  return new URL(path, base);
}

export function wsUrl(base: string): string {
  return base.replace(/^http/i, "ws");
}
