# httpgd (development version)

## Breaking changes

- The WebSocket requires the token, like the HTTP endpoints. The bundled viewer and vscode-R (since 3.2.0) send it (#283).
- No CORS headers unless `hgd(cors = TRUE)`. Before, `Access-Control-Allow-Origin: *` was always sent (#283).
- `/plot` and `/remove` return 404 for an `index` or `id` that matches no plot. Before, they used the last plot (#283).
- `/plot` returns 400 for invalid sizes: `width` and `height` from 1 to 10000 pixels and at most 50 megapixels, `zoom` from 0.01 to 100 (#283).
- While R is busy, `/plot` at a new size returns the plot at its stored size, and `/remove`, `/clear` and downloads return 503 (#144, #290).
- `token = TRUE` generates 16 characters instead of 8 (#283).
- Requires R >= 4.3.0, a C++20 compiler and unigd >= 1.0.0.

## New features

- The viewer shows each plot as SVG or PNG, whichever the browser shows faster. A scatter plot of 1e6 points now appears in about a second instead of 15. Add `renderer=svg` or `renderer=png` to the viewer URL to always get one format (`renderer=auto` in `/plot`, #306).
- Plots are rendered at the screen's pixel density, so they are sharp on high-DPI screens and after browser zoom (#306).
- New `web_fonts` argument to `hgd()` (option `httpgd.web_fonts`): browsers on other machines show the fonts R used (#138, #294, #296).
- New `title` argument to `hgd()` and new `hgd_title()` to set the browser tab title (#232, @r2evans).
- The viewer and the server work behind reverse proxies, with or without a path prefix: code-server, JupyterHub, RStudio Server, nginx, Caddy (#200, #289).
- `hgd_url()` links to a rendered plot when given a plot index or a `unigd::ugd_id()` (#252), and accepts a base URL as `host` for proxies.
- New "Remote access" vignette: SSH, reverse proxies, editor proxies, fonts (#229, #287).
- The VS Code, RStudio and Docker vignettes are merged into "Editors and containers", which also covers Positron, Jupyter notebooks and AI agents (HTTP API, MCP tools with mcptools and btw) (#311, #314).

## Viewer

- Reconnects after the WebSocket drops, and falls back to polling when only HTTP gets through (#282).
- An inactive device is shown as a small banner instead of an overlay (#233, @r2evans).
- New plots no longer reload every thumbnail (#260, @r2evans), and the newest thumbnail reuses the main image (#301).
- Resizing waits for the size to settle before asking for a new render (#282).
- Keyboard shortcuts leave Ctrl and Cmd combinations to the browser, and Alt+D works on macOS (#282).
- The export preview fits the dialog, and toolbar buttons have accessible names (#298).
- Failed removes, clears and SVG downloads show an error message (#282).
- `?hgd=` accepts URLs with a scheme (`http://`, `https://`, `ws://`, `wss://`) (#282).

## Server

- The server keeps answering while R is busy, for example under Rserve or during a long computation (#144, #290).
- Slow clients, or clients that never read, can no longer block the server or `dev.off()` (#291).
- `hgd()` reports why the server could not start (port in use, invalid host) instead of crashing R. On Windows, a port in use is no longer shared (#283).
- Closing the device no longer hangs, also right after opening it or with requests in flight (#283, #291).
- `/plot` responses name the renderer in the `X-Httpgd-Renderer` header. New `/fonts.css` route (#296, #306).
- `/info` and `hgd_details()` report the package version correctly.

## Security

- Static files are served only from the viewer's directory. On Windows, `..\` paths could read other files. Crow's default `/static/` route is disabled (#283).
- Tokens come from the operating system's random source and are compared in constant time (#283).
- `download` file names are sanitized before they go into `Content-Disposition` (#283).
- Messages from one WebSocket client are no longer relayed to the others (#283).

## Fixes

- `hgd_*()` functions give an error instead of crashing R when the device is not a httpgd device.
- `hgd()` checks `title` before opening a device, and closes the device if the server does not start.
- `hgd_url(explicit = TRUE)` adds the `hgd` parameter again (#253).
- `hgd_watch()` no longer clears the plots on every interval while a watched file is missing.
- The viewer accepts `websockets=0` and `history=0`, as documented.
- Closing one of several devices no longer breaks the others.
- Fixed data races in the vendored Crow found by sanitizers (#293).

# httpgd 2.1.4

- Address CRAN review feedback (documentation, code style).
- Add R linting CI.

# httpgd 2.1.3

- Fix compilation failure with 'Clang 21' (middleware default constructor).
- Add Clang 21 R CMD check to CI.

# httpgd 2.1.2

- Fix compilation failure with 'Clang 21' (vendored 'CrowCpp' tuple member initialization).

# httpgd 2.1.1

- Fix compilation failure with 'Clang 21' (vendored 'CrowCpp' CORS middleware default constructor).

# httpgd 2.1.0

- Update vendored 'CrowCpp' library to v1.2.1.
- Update 'AsioHeaders' dependency to >= 1.28.2 (fixes macOS deprecation warnings).
- Remove unused code causing compiler warnings.
- Modernize build system and CI/CD workflows.
- Require R >= 4.2.0.

# httpgd 2.0.4

- Fix 'Clang 19' deprecation warning.

# httpgd 2.0.3

- Drop 'C++14' requirement.

# httpgd 2.0.2

- Fix 'gcc 14' compile warning.

# httpgd 2.0.1

- Fix compilation issues with 'clang 18' and 'libc++'.

# httpgd 2.0.0

- Split graphics rendering and R interface to separate package 'unigd'.
- Large refactoring and rewrite.
- Numerous fixes and improvements in 'unigd' (see 'NEWS.md' there).
- Migrate to crow web server library (due to belle being deprecated).
- Add live reload feature.
- Switched from 'Boost' to 'Asio'
- Various library updates.
- Various minor fixes and improvements.

# httpgd 1.3.0

- Fixes for R 4.2 UCRT support (thanks Tomas Kalibera and Uwe Ligges).
- Added 'pkgdown' documentation and various vignettes (thanks eitsupi for the article on Docker).
- Added RStudio viewer support.
- Added version info API.
- Added SVGZ support.
- Improved client export dialog.
- Minor fixes and internal changes.

# httpgd 1.2.1

- Fix macOS builds.
- Minor documentation changes.

# httpgd 1.2.0

- Client rewrite and static build pipeline.
- Added client export dialog.
- Various client UI improvements.
- Implemented modular rendering.
  - Cairo based renderers for PNG, PDF, EPS and PS.
  - Portable SVG renderer (for easier embedding and styling).
  - Special renderers: Serialized JSON, meta information and strings.
  - Additions to R and HTTP APIs for selecting and listing available renderers. 
- All startup default parameters can now be set as options.
- Zoom level is now handled server side.
- Fix some graphical errors of the SVG renderer.
- Improved server URL generation.
- Browser can be specified when the server URL is opened from R.
- Dependency updates and UCRT support.

# httpgd 1.1.1

- Fixed font weight related rendering crash.
- Small client adjustments.

# httpgd 1.1.0

- Added plot history sidebar.
- Improved SVG rendering performance.
- Added static plot ID API.
- Font handling improvements.
- Various client improvements.
- Added API documentation vignette.
- Fixed client device inactive desynchronisation.
- Fixes for R devel.
- Library updates.

# httpgd 1.0.1

- Fix memory allocation issues with graphics device creation and libpng.
- Set `cpp11` as a compile time only dependency.

# httpgd 1.0.0

- First official version intended for release on CRAN.
