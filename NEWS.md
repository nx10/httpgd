# httpgd (development version)

- The viewer shows large plots much faster: each plot comes as SVG or as PNG, whichever the browser shows faster, chosen by the server from what the plot draws and the pixels it is shown at (new `renderer=auto` of `/plot`). In Chrome on Windows, a scatter plot of 1e6 points (`plot(x, y)`) appears about 0.6 to 1.3 s after the call instead of 15 s, and one of 1e5 points after 0.1 to 0.2 s instead of 1.4 to 1.7 s (720 x 576 and 1920 x 1080 windows, devicePixelRatio 1 and 2); small plots stay SVG and take as long as before. Plots are requested in device pixels (`width` and `height` times `devicePixelRatio`, also fractional ones, with `zoom` times the ratio), so PNGs are sharp on high-resolution screens and after browser zoom, and requested again when the ratio changes. Thumbnails use `auto` too, so a large plot in the history is no longer a large SVG. Download SVG asks for SVG explicitly (with `auto` it could have saved a PNG as `plot.svg`), at the view's CSS pixels as before; downloaded and copied PNGs have the view's device pixels. With web fonts, a plot that comes as PNG is shown as an image (in the server's fonts). Add `renderer=svg` or `renderer=png` to the viewer's URL (`hgd_browse(renderer = "svg")`) to always get one format. `/plot` responses carry the renderer in a new `X-Httpgd-Renderer` header (exposed to other origins with `cors = TRUE`). Requires unigd 0.2.0.9005 or later, for its plot stats.
- httpgd is now compiled as C++20 and needs a compiler that supports it (`SystemRequirements: C++20`); R 4.6 already uses C++20 by default. As C++17 (the default of R 4.5 and earlier), the libc++ of the macOS 11 SDK warned that the `std::allocator<void>` used by the 'AsioHeaders' headers is deprecated, which CRAN reported for the r-oldrel-macos flavours.
- With `web_fonts`, the viewer shows the plot inline as portable SVG (`svgp`) instead of as an image, so fonts from URLs work there too, and the page gets the fonts once (from the new `/fonts.css` route) instead of with every plot (#138). Thumbnails, the export preview and the PNGs the viewer makes itself (copy and download PNG) are still drawn from images, in the fonts of the browser. Without `web_fonts` the viewer is unchanged. `hgd()` resolves `web_fonts` once with `unigd::ugd_web_fonts_css()`, so font family names are looked up online only once.
- New `web_fonts` argument to `hgd()` (and option `httpgd.web_fonts`) that adds web fonts to the plots, as in `unigd::ugd()`, so that a browser on another machine can show the fonts that R used (#138). See the new "Fonts" section of the "Remote access" vignette. Requires unigd 0.2.0.9004 or later.
- The server no longer stops responding while R is busy, for example under Rserve or during a long computation (#144). Requests that need R (a plot at a new size, `/remove`, `/clear`) no longer wait on the request workers, and they wait at most 1.5 seconds for R to start them; a request R has started still runs to completion. If R does not start it in time, `/plot` returns the stored plot at its stored size (with `Cache-Control: no-store`; exports with `download` get 503 instead), `/remove` and `/clear` return 503, and clients are notified with a new `upid` once R is available again, so the viewer asks again. Under Rserve, which processes events only while it evaluates code, that can be as late as the next plot. `/state`, thumbnails and static files are always answered at once. A connection whose request waited this way is closed after the response. Closing the device answers requests that wait for R before the server stops. Requires unigd 0.2.0.9002 or later.
- `/plot` serves a plot that R can not replay at a new size at its stored size, also with `download`: a plot recorded with the display list inhibited (`dev.control("inhibit")`), or one that R is drawing on at the moment. Such responses now carry `Cache-Control: no-store` like the other responses at the stored size. Before, they were not marked, and the code and documentation claimed that exports always have the requested size.
- Fixed data races and undefined behavior in the vendored Crow found by the sanitizers: uninitialized request flags, the server's shutdown flag, and the WebSocket payload limit, which every WebSocket handshake wrote.
- All responses are now written asynchronously; a client that stops reading for 60 seconds is disconnected, a slow one still gets large plots. Before, a client that sent requests (also unauthenticated ones, such as for `/bundle.js`) without reading the responses could block the request workers, so the server stopped answering and `dev.off()` hung. Keep-alive and pipelined requests still work, now also after a CORS preflight. A request that waits for R when the device closes gets 503 instead of 404. A HEAD request for a static file now reports the file's length instead of 0.
- The server now runs 4 request workers. Before, it ran 1 (the comment said 2), so one request waiting for R held up all others.
- New "Remote access" vignette: host, port and token, security notes, SSH port forwarding, reverse proxies (nginx, Caddy) and editor proxies (code-server, JupyterHub, RStudio Server), the `hgd` URL parameter and the polling fallback (#229).
- New `title` argument to `hgd()` (and option `httpgd.title`) and new `hgd_title()` to get or set the browser tab title of connected clients, useful to tell several R sessions apart (#232, @r2evans).
- An inactive device is shown as a small "Device inactive" banner in the history sidebar (or a badge when the sidebar is hidden) instead of an overlay that blocks the plot view (#233, @r2evans).
- Adding a plot no longer refetches every history thumbnail; only the newest plot, which can still change, is reloaded (#260, @r2evans).
- Thumbnails no longer go stale when an older plot becomes the newest again or when a device is restarted on the same port.
- `hgd()` validates `title` before opening the device, so an invalid title no longer leaves an orphaned device behind.
- `hgd_details()`, `hgd_title()` and other `hgd_*()` functions now error instead of crashing R when the target device is not a httpgd device.
- `hgd_url()` with a numeric plot index or a plot ID from `unigd::ugd_id()` now links to the rendered plot instead of a missing page (#252).
- `/plot` and `/remove` return 404 when the requested `index` or `id` matches no plot. Before, `/plot` served the last plot and `/remove?id=` with an unknown id removed the last plot.
- `hgd_url()` errors on endpoints that are not a single string, plot ID or plot index. Query parameters in `...` override the generated `index` or `id`.
- Server tests are skipped on CRAN.
- The WebSocket endpoint now requires the security token like the HTTP endpoints (as `token` query parameter or `X-HTTPGD-TOKEN` header), and messages sent by one client are no longer forwarded to the other clients. The bundled client sends the token; so does vscode-R since 3.2.0. Clients that open the WebSocket without the token are rejected and have to poll instead.
- The static file route only serves plain file names from the client directory. Before, on Windows, a path with `..\` could read files outside of it. Crow's default `/static/` route (files in a `static/` folder of the working directory) is disabled.
- `hgd(cors = FALSE)`, the default, now sends no CORS headers. Before, `Access-Control-Allow-Origin: *` was sent regardless of `cors`.
- Security tokens are drawn from the operating system's random source instead of a time-seeded generator, and `token = TRUE` now generates 16 instead of 8 characters.
- The `download` file name of `/plot` is sanitized before it goes into the `Content-Disposition` header: control characters are removed, quotes, backslashes and path separators are replaced, and non-ASCII names are sent as RFC 5987 `filename*`.
- `/plot` returns 400 for invalid sizes: `width` and `height` must be whole numbers from 1 to 10000 pixels with at most 50 megapixels in total, and `zoom` a number from 0.01 to 100. Before, `zoom = 0` or very large sizes could make R allocate huge buffers.
- `hgd()` starts the server before attaching it to the device and errors with the reason when it cannot start (for example when the port is in use, or for an invalid `host` or `port`), instead of crashing R or returning a device without a server. A failed start leaves no server attached, so it can be retried on the same device. Requests that arrive before the device is attached get 503. On Windows a port that is already in use is no longer silently shared.
- Closing the device right after opening it no longer hangs.
- Closing the device while a request that needs R (such as `/remove`, `/clear` or a re-render in `/plot`) is in progress no longer hangs R. New requests get 503 once the device is closing, and requests in progress are given up by unigd. Requires unigd 0.2.0.9001 or later.
- Closing one of several httpgd devices no longer leaves the others logging through a freed handler.
- `/info` and `hgd_details()` report the actual package version (it said 2.1.3).
- The token is compared in constant time.
- The plot viewer works behind reverse proxies that serve it under a path prefix (code-server, VS Code remote, JupyterHub, RStudio Server viewer): API and WebSocket URLs are derived from the page address including its path (#200, likely #183).
- The server also answers under any path prefix (`/absproxy/8888/plots`, and `/absproxy/8888/` for the WebSocket), so the viewer works without configuration behind reverse proxies that keep their prefix, such as code-server `/absproxy/<port>/`, `jupyter-server-proxy` `/proxy/absolute/<port>/` or nginx without prefix stripping.
- `hgd(cors = TRUE)` sends `Access-Control-Allow-Headers: X-HTTPGD-TOKEN, *`: the token header by name, for browsers without wildcard support, and any other header. Before, it sent `Access-Control-Allow-Origin, *`.
- `hgd_url(explicit = TRUE)` adds the `hgd={host}:{port}` parameter again, as documented (#253). `host` can also be a base URL with scheme and path prefix, e.g. `hgd_url(host = "https://example.com/proxy/8888")`.
- The viewer accepts `?hgd=` values with a scheme (`http://`, `https://`, `ws://`, `wss://`); before, `?hgd=http://...` produced an invalid WebSocket URL. The page address is tried first, so a `hgd` host that is wrong for a proxied viewer no longer matters; `hgd` is used when no httpgd server answers at the page address.
- The viewer reconnects automatically after the WebSocket connection drops, and falls back to polling when WebSockets do not get through but HTTP does (retrying the WebSocket every 5 minutes). While HTTP still answers, a failing WebSocket no longer shows "Connection lost".
- Requests time out (5 s, or 30 s for requests that wait for R), so a stuck connection counts as lost instead of stalling updates.
- In polling mode, the viewer reports the connection state correctly, keeps retrying after an outage, ignores responses from before a reconnect and never runs more than one `/state` or `/plots` request at a time.
- Keyboard shortcuts no longer capture Ctrl or Cmd combinations (Cmd+D, Ctrl+C, Ctrl+S, browser zoom), and Alt+D (clear all plots) works on macOS.
- The preview in the viewer's Export dialog is scaled down to fit the dialog, so it is no longer cut off in short windows. The dialog uses up to 85% of the window width (at most 64rem) instead of 512 px, its size and format controls wrap in narrow windows instead of overflowing, and the preview says "Invalid size." instead of "No plot selected." when the size or zoom is invalid. The toolbar buttons and the dialog's inputs have accessible names ("Previous plot", "Newest plot (2/5)", "More actions", "Width in pixels" and so on).
- Removing or clearing plots and downloading the SVG show an error message when the server request fails, instead of silently doing nothing or saving an error page. Clearing an empty history or removing an already removed plot is not an error.
- Resizing the viewer waits for the size to settle (200 ms) before requesting a new render, instead of rendering on every resize step.
- The history thumbnail of the plot on screen uses the same image as the plot view, so the browser fetches and decodes it once. Before, every update while R drew a large plot also requested a full render for the thumbnail, and decoding it delayed the final plot by seconds. When it can not share the image (another plot is selected, `web_fonts`, a very wide or tall view, or the image failed), the newest thumbnail is updated once the updates settle (250 ms), and at least every second while R keeps drawing.
- `hgd_watch()` no longer clears the plots on every interval while a watched file is missing.
- The viewer accepts `websockets=0` (as documented) as well as `ws=0`, and `history=0` as well as `sidebar=0`; the documentation now names `ws=0`.
- Require R >= 4.3.0 (as unigd does) and cpp11 >= 0.5.4.
- Updated the web client's build toolchain and dependencies (Vite 8, TypeScript 7 type checking, Lucide 1, tailwind-variants 4).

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
