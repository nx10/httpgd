# Vendored Libraries

## CrowCpp (src/lib/crow/)

- **Upstream:** https://github.com/CrowCpp/Crow
- **Version:** 1.2.1.2
- **License:** BSD-3-Clause (see inst/licenses/CrowCpp-BSD-3-Clause.txt)

### Patches applied on top of upstream

1. **logging.h:65** - Commented out `std::cerr` in `CerrLogHandler::log()`.
   CRAN policy forbids writing to stderr from compiled code. httpgd sets a
   custom log handler (`HttpgdLogHandler`) so this default is never used.

2. **common.h:236-248** - Commented out `std::cerr` calls in
   `routing_params::debug_print()`. Same CRAN policy reason.

3. **http_parser_merged.h:1932-1934** - Removed read of potentially
   uninitialized `parser->data` in `http_parser_init()`. GCC 14 warns about
   reading `parser->data` before the struct is initialized; replaced with
   `memset` + `parser->data = NULL`.

4. **common.h:350** - Removed space in literal operator declaration
   `operator"" _method` → `operator""_method`. Clang 20 warns about this
   (`-Wdeprecated-literal-operator`); the spaced form is deprecated in C++23.

5. **middlewares/cors.h:101** - Changed `CORSRules() = delete` to
   `CORSRules() : handler_(nullptr) {}`. Clang 21 requires `CORSHandler` to be
   default-constructible for `std::tuple` member initialization in `Crow()`.

6. **app.h:211** - Added explicit `middlewares_()` initialization in the
   `Crow()` default constructor. Clang 21 errors when a member of type
   `std::tuple<Middlewares...>` is not explicitly initialized in the
   constructor.

7. **http_server.h:52** - `Server` constructor opens, binds and listens on
   the acceptor itself and uses `SO_EXCLUSIVEADDRUSE` on Windows instead of
   asio's default `SO_REUSEADDR`, which on Windows lets a second server bind
   a port that is already in use. Other platforms keep `SO_REUSEADDR`.

8. **app.h:233-246, 790** - Added `Crow::url_rewrite()`, a function that
   `handle_initial()` applies to `req.url` before routing. Crow picks the route
   as soon as the URL is parsed, before any middleware runs, so middleware
   cannot rewrite it. The rewritten url is used for routing, WebSocket upgrades
   and middleware; `req.raw_url` keeps the original. httpgd uses it to route
   requests from reverse proxies that keep their path prefix
   (`strip_path_prefix()` in `src/httpgd_webserver.cpp`).

9. **parser.h:34-40** - `on_url()` routes only the complete URL. The parser
   also calls it with a partial URL at the end of every read, and Crow routed
   each part, so a request line split across reads could get a 404 for its
   first part (more likely with a path prefix). The query start `qs_point` is
   relative to the read that contained the `?`, so the URL now ends at the
   first `?` of `raw_url`. Not fixed upstream as of 1.3.5.

10. **http_connection.h:180** - The `Request:` log line shows the path as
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
      that the handler returned without completing the response (other
      responses keep the connection alive as before). The parser then stops
      (the rest of the read, i.e. pipelined requests, is dropped) and the
      connection closes after the response (`Connection: close`). Before, a
      pipelined request in the same read was parsed into the pending
      request's `req_` and handled into its `res`. Reading is not resumed
      after a deferred response, which also avoids the streamed write branch
      of `do_write_general()`, which never restarts reading.
    - **http_connection.h `complete_request()`, `write_deferred()`,
      `start_write_deadline()`, `drain_and_close()`, http_response.h
      `deferred_token`** - a deferred response is written asynchronously,
      with a 60 s write timeout instead of the idle deadline (a client that
      does not read can not block the IO thread, a slow one still gets a
      large plot; 60 s is a hard cap on the whole transfer). The response's
      `deferred_token` is released once the write has finished or failed, so
      httpgd can wait for that; the drain after it is best effort. Deferred
      static file responses are answered with 500 (httpgd never defers
      them). Then the connection sends FIN and reads and drops the remaining
      input until the client closes or the deadline passes, instead of closing
      with unread input (which resets the connection and can lose the
      response).
    - **http_connection.h `handle_url()`, `do_read()`** - a request without
      a route (parsing stops at its URL) is answered like a deferred
      response: `Connection: close`, no Keep-Alive header (the flags were
      those of the previous request), then `drain_and_close()`, so the 404 is
      not lost to a reset. The read error that follows leaves the socket to
      `drain_and_close()`.
    - **http_connection.h `handle()`** - removed the `Connection: Keep-Alive`
      header that upstream set on `res` after the handler returned. For a
      synchronous response it came after the response was written
      (`prepare_buffers()` emits the header itself), so it leaked into the
      next response on the connection.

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
2. Replace contents of `src/lib/crow/` with `include/crow/` from the release
3. Update `src/lib/crow.h` if new headers were added
4. Re-apply the patches listed above (check if upstream has fixed any)
5. Build and run `R CMD check` - look for new warnings or the `std::cerr` NOTE
