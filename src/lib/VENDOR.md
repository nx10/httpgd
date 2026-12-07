# Vendored Libraries

## CrowCpp (src/lib/crow/)

- **Upstream:** https://github.com/CrowCpp/Crow
- **Version:** 1.2.1.2
- **License:** BSD-3-Clause (see inst/licenses/CrowCpp-BSD-3-Clause.txt)
- **Third-party files in it:** `http_parser_merged.h` (http-parser, MIT, see
  inst/licenses/http-parser-MIT.txt) and `TinySHA1.hpp` (ISC, see
  inst/licenses/TinySHA1-ISC.txt; based on Boost.Uuid's SHA-1, Boost Software
  License 1.0, see inst/licenses/Boost-BSL-1.0.txt). All are listed in
  LICENSE.note and Authors@R.
- `mime_types.h` is a type list generated from nginx's `conf/mime.types`.

### Patches applied on top of upstream

1. **logging.h `CerrLogHandler::log()`** - Commented out `std::cerr`.
   CRAN policy forbids writing to stderr from compiled code. httpgd sets a
   custom log handler (`HttpgdLogHandler`) so this default is never used.

2. **common.h `routing_params::debug_print()`** - Commented out the
   `std::cerr` calls. Same CRAN policy reason.

3. **http_parser_merged.h `http_parser_init()`** - Removed read of
   potentially uninitialized `parser->data`. GCC 14 warns about reading
   `parser->data` before the struct is initialized; replaced with `memset` +
   `parser->data = NULL`.

4. **common.h `operator""_method`** - Removed space in literal operator
   declaration `operator"" _method` → `operator""_method`. Clang 20 warns
   about this (`-Wdeprecated-literal-operator`); the spaced form is
   deprecated in C++23.

5. **middlewares/cors.h `CORSRules()`** - Changed `CORSRules() = delete` to
   `CORSRules() : handler_(nullptr) {}`. Clang 21 requires `CORSHandler` to be
   default-constructible for `std::tuple` member initialization in `Crow()`.

6. **app.h `Crow()`** - Added explicit `middlewares_()` initialization in the
   default constructor. Clang 21 errors when a member of type
   `std::tuple<Middlewares...>` is not explicitly initialized in the
   constructor.

7. **http_server.h `Server()`** - The constructor opens, binds and listens on
   the acceptor itself and uses `SO_EXCLUSIVEADDRUSE` on Windows instead of
   asio's default `SO_REUSEADDR`, which on Windows lets a second server bind
   a port that is already in use. Other platforms keep `SO_REUSEADDR`.

8. **app.h `url_rewrite()`, `handle_initial()`** - Added
   `Crow::url_rewrite()`, a function (member `url_rewrite_`) that
   `handle_initial()` applies to `req.url` before routing. Crow picks the
   route as soon as the URL is parsed, before any middleware runs, so
   middleware cannot rewrite it. The rewritten url is used for routing, WebSocket upgrades
   and middleware; `req.raw_url` keeps the original. httpgd uses it to route
   requests from reverse proxies that keep their path prefix
   (`strip_path_prefix()` in `src/httpgd_webserver.cpp`).

9. **parser.h `on_url()`** - Routes only the complete URL. The parser
   also calls it with a partial URL at the end of every read, and Crow routed
   each part, so a request line split across reads could get a 404 for its
   first part (more likely with a path prefix). The query start `qs_point` is
   relative to the read that contained the `?`, so the URL now ends at the
   first `?` of `raw_url`. Not fixed upstream as of 1.3.5.

10. **http_connection.h `handle()`** - The `Request:` log line shows the path as
    received (`raw_url` without the query, which holds the token) instead of
    the rewritten `url`. httpgd's log handler drops Crow's log messages; this
    only matters when debugging.

11. **Responses completed after the handler returned.** httpgd completes
    requests that wait for R later: the handler returns, and `res.end()` is
    posted to the connection's IO thread (`req.io_context`).
    - **http_response.h `end()`** calls a copy of `complete_request_handler_`.
      The handler can hold the only reference to the connection that owns
      the response, and `prepare_buffers()` resets it, so the connection was
      destroyed in the middle of `complete_request()`.
    - **http_connection.h `handle()`, `response_pending()`, parser.h
      `on_message_complete()`, `feed()`** - `handle()` records in `deferred_`
      that the handler returned without completing the response. The parser
      then stops (the rest of the read, i.e. pipelined requests, is dropped)
      and the connection closes after the response (`Connection: close`).
      Before, a pipelined request in the same read was parsed into the
      pending request's `req_` and handled into its `res`.
    - **http_connection.h `complete_request()`, `write_response()`,
      `drain_and_close()`, http_response.h `deferred_token`** - the
      response's `deferred_token` is released once the write has finished or
      failed, so httpgd can wait for that; the drain after it is best effort.
      Deferred static file responses are answered with 500 (httpgd never
      defers them). Then the connection sends FIN and reads and drops the
      remaining input until the client closes or the deadline passes, instead
      of closing with unread input (which resets the connection and can lose
      the response). Responses to `Connection: close` requests end the same
      way.
    - **http_connection.h `handle_url()`, `after_feed()`** - a request
      without a route (parsing stops at its URL) is answered like a deferred
      response: `Connection: close`, no Keep-Alive header (the flags were
      those of the previous request), then `drain_and_close()`, so the 404 is
      not lost to a reset. The read error that follows leaves the socket to
      `drain_and_close()`.
    - **http_connection.h `handle()`** - removed the `Connection: Keep-Alive`
      header that upstream set on `res` after the handler returned. For a
      synchronous response it came after the response was written
      (`prepare_buffers()` emits the header itself), so it leaked into the
      next response on the connection.
    - **http_response.h `abandon()`** - drops the completion and is-alive
      handlers of a response that is never completed (httpgd's IO threads
      stopped before it was). Both reference the connection that owns the
      response, so the connection was leaked.

12. **http_connection.h `write_response()`, `after_feed()`,
    `start_write_deadline()`, `do_read()`, parser.h `feed()`, `feed_rest()`**
    - Every response is written asynchronously, with a 60 s timeout without
    progress instead of the idle deadline, restarted after each written part
    (a client that stops reading can not block the IO thread, a slow one
    still gets a large plot). Upstream wrote synchronously and without a deadline
    (`do_write_general()`, `do_write_static()`, both removed), so clients
    that pipeline requests without reading blocked every IO thread, and
    `dev.off()`, which joins them, hung. While a response is written the
    parser stops after its request (`response_pending()`); the rest of the
    read is parsed once the write has finished, so keep-alive and pipelining
    work as before. `Connection::res_stream_threshold_` is removed, so
    `App::stream_threshold()` has no effect. Static files are read into the
    body in `complete_request()`, before the head is built: its `Content-Length` is
    the size read (the file may have changed since `stat`), and a file that
    can not be read is answered with 500.

13. **http_connection.h `handle_url()`, `handle()`** - OPTIONS requests (CORS
    preflights), which the router answers in `handle_url()`, are completed
    once the whole request is parsed, in `handle()`, instead of stopping the
    parser and closing the connection, so keep-alive works for cross-origin
    clients. The preflight is checked before the WebSocket upgrade branch,
    so an OPTIONS request with an `Upgrade` header is answered too.

14. **http_connection.h `handle_header()`** - `Expect: 100-continue` gets no
    `100 Continue`: it was a synchronous write, and no httpgd route takes a
    request body (clients send the body after a short wait).

15. **http_response.h `end()`** - for a HEAD request of a static file, keeps
    the file's `Content-Length` instead of setting it to 0 (the empty body).
    **http_connection.h `prepare_buffers()`, `write_response()`** - HEAD
    responses get no default error body (4xx and 5xx), and no body bytes are
    written for HEAD, so pipelined requests stay in sync.
    **http_response.h `clear()`** also resets `skip_body` and
    `manual_length_header`, which a HEAD request that did not go through
    `end()` (e.g. a 400) left set, so the next response on the connection
    lost its body.

16. **http_request.h `request`** - `http_ver_major`, `http_ver_minor`,
    `keep_alive`, `close_connection` and `upgrade` are value-initialized.
    `request()` left them uninitialized and `HTTPParser::clear()` copies a
    fresh request, which reads them (undefined behavior, reported by UBSan).

17. **http_server.h `shutting_down_`** is a `std::atomic<bool>`. `stop()`
    writes it on the thread that stops the server while `do_accept()` reads it
    on the server thread.

18. **routing.h `WebSocketRule::handle_upgrade()`** passes the payload limit
    as a local instead of storing it in the shared `max_payload_` member,
    which IO threads wrote concurrently on every upgrade.

httpgd also builds Crow with `CROW_DISABLE_STATIC_DIR` (`src/Makevars*`), which
removes the built-in `/static/<path>` route serving `static/` of the working
directory.

### Known issues in this version

- `App::stop()` closes no WebSockets: 1.2.1.2 never registers connections
  in `websockets_`. Destroying the server still closes their sockets, but
  the `Connection` objects of WebSockets open at that point leak. Upstream
  fixed this with shared_ptr connections (CrowCpp/Crow@9609ba21); revisit
  when updating.

### Patches that were needed in older versions but are now fixed upstream

- **json.h** `_LIBCPP_VERSION` preprocessor guard - fixed in v1.2.1.

### How to update

1. Download the release from https://github.com/CrowCpp/Crow/releases
2. Replace contents of `src/lib/crow/` with `include/crow/` from the release.
   Not vendored (never included): `middlewares/cookie_parser.h`,
   `middlewares/session.h`, `middlewares/utf-8.h`, `multipart.h`,
   `multipart_view.h`, and the umbrella header `include/crow.h` (it only
   includes the other headers, among them the two multipart ones). httpgd
   includes `crow/app.h`, `crow/json.h` and `crow/middlewares/cors.h`
   directly. Check that no vendored header of the new release includes an
   omitted one; this must print nothing:
   `grep -rnE '#include ["<]crow/(multipart(_view)?|middlewares/(cookie_parser|session|utf-8))\.h' src/lib/crow`
3. Re-apply the patches listed above (check if upstream has fixed any)
4. Build and run `R CMD check` - look for new warnings or the `std::cerr` NOTE
