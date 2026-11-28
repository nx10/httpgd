const SVG_NS = "http://www.w3.org/2000/svg";
const WEB_FONTS_ID = "httpgd-web-fonts";

/**
 * Parse SVG markup into an svg element of this document. The markup is
 * parsed as XML into an inert document (no scripts run, nothing loads) and
 * only its root element is imported, never written as HTML.
 */
export function parseSvg(text: string): SVGSVGElement {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const root = doc.documentElement;
  if (
    root.namespaceURI !== SVG_NS ||
    root.localName !== "svg" ||
    doc.getElementsByTagName("parsererror").length > 0
  ) {
    throw new Error("Invalid SVG");
  }
  return document.importNode(root, true) as unknown as SVGSVGElement;
}

/**
 * Set the web fonts CSS of the page ("" removes it). Unchanged CSS is left
 * as it is, so the fonts are not loaded again.
 */
export function setWebFonts(css: string): void {
  let style = document.getElementById(WEB_FONTS_ID);
  if (!css) {
    style?.remove();
    return;
  }
  if (!style) {
    style = document.createElement("style");
    style.id = WEB_FONTS_ID;
    document.head.appendChild(style);
  }
  if (style.textContent !== css) style.textContent = css;
}
