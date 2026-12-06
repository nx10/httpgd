# HTTP handling of the vendored Crow (patches 11, 12, 13 and 15 in
# src/lib/VENDOR.md): keep-alive, pipelining, HEAD, CORS preflights and
# clients that do not read.

test_that("keep-alive connections serve several requests", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  on.exit(dev.off())
  plot(1:10)
  port <- hgd_details()$port
  con <- raw_connect(port, timeout = 10)
  on.exit(close(con), add = TRUE, after = FALSE)
  req <- raw_request("/state", sprintf("Host: 127.0.0.1:%d", port))
  for (i in 1:2) {
    writeBin(charToRaw(req), con)
    res <- http_read_response(con)
    expect_match(res$status, "200", fixed = TRUE)
    expect_match(res$body, "upid", fixed = TRUE)
  }
  # A plot that needs no R and does not wait keeps the connection too.
  host <- sprintf("Host: 127.0.0.1:%d", port)
  writeBin(charToRaw(raw_request("/plot", host)), con)
  res <- http_read_response(con)
  expect_match(res$status, "200", fixed = TRUE)
  writeBin(charToRaw(req), con)
  res <- http_read_response(con)
  expect_match(res$status, "200", fixed = TRUE)
})

test_that("a pipelined request after one that waits for R is not mixed up", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  on.exit(dev.off())
  plot(1:10)
  port <- hgd_details()$port
  host <- sprintf("Host: 127.0.0.1:%d", port)
  con <- raw_connect(port, timeout = 10)
  on.exit(close(con), add = TRUE, after = FALSE)
  # Both requests and more input in one write, so the server reads them
  # together and has unread input when it closes.
  writeBin(charToRaw(paste0(
    raw_request("/plot?width=500&height=400", host),
    raw_request("/state", host),
    strrep("x", 20000)
  )), con)
  t0 <- Sys.time()
  lines <- tryCatch(
    readLines(con, warn = FALSE),
    error = function(e) {
      stop("reading the response: ", conditionMessage(e))
    }
  )
  seconds <- as.numeric(Sys.time() - t0, units = "secs")
  # The whole first response, then a clean close (no reset).
  expect_lt(seconds, r_wait + 5)
  expect_equal(sum(grepl("^HTTP/1\\.1 ", lines)), 1)
  expect_match(lines[1], "200", fixed = TRUE)
  expect_true(any(grepl("</svg>", lines, fixed = TRUE)))
  expect_equal(sum(grepl("^connection:", lines, ignore.case = TRUE)), 1)
  expect_true(any(grepl("^connection: close", lines, ignore.case = TRUE)))
})

test_that("a response does not leak a Connection header into the next one", {
  skip_on_cran()
  skip_if_no_server_deps()
  tok <- "abc123"
  hgd(token = tok, silent = TRUE)
  on.exit(dev.off())
  port <- hgd_details()$port
  host <- sprintf("Host: 127.0.0.1:%d", port)
  con <- raw_connect(port, timeout = 10)
  on.exit(close(con), add = TRUE, after = FALSE)
  auth <- paste0("X-HTTPGD-TOKEN: ", tok)
  writeBin(charToRaw(raw_request("/state", c(host, auth))), con)
  first <- http_read_response(con)
  expect_match(first$status, "200", fixed = TRUE)
  writeBin(charToRaw(raw_request("/state", host)), con)
  second <- http_read_response(con)
  expect_match(second$status, "401", fixed = TRUE)
  conn <- grepl("^connection:", second$headers, ignore.case = TRUE)
  expect_equal(sum(conn), 1)
})

test_that("a request without a route gets its response and a clean close", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  on.exit(dev.off())
  con <- raw_connect(hgd_details()$port, timeout = 10)
  on.exit(close(con), add = TRUE, after = FALSE)
  # Parsing stops at the URL, so the long header stays unread.
  pad <- paste0("X-Pad: ", strrep("y", 20000))
  writeBin(charToRaw(raw_request("/state", c("Host: x", pad), "DELETE")), con)
  lines <- tryCatch(
    readLines(con, warn = FALSE),
    error = function(e) stop("reading the response: ", conditionMessage(e))
  )
  expect_match(lines[1], "405", fixed = TRUE)
  expect_true(any(grepl("^connection: close", lines, ignore.case = TRUE)))
  expect_false(any(grepl("keep-alive", lines, ignore.case = TRUE)))
})

test_that("clients that pipeline requests and do not read block no one", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(silent = TRUE)
  dev <- dev.cur()
  on.exit(if (dev %in% dev.list()) dev.off(dev))
  port <- hgd_details()$port
  # Static files need no token.
  hogs <- open_hogs(port, "/bundle.js")
  on.exit(for (con in hogs) close(con), add = TRUE, after = FALSE)
  Sys.sleep(0.5)
  for (i in 1:4) {
    auth <- paste0("X-HTTPGD-TOKEN: ", hgd_details()$token)
    res <- raw_http_get(port, "/state", auth)
    expect_equal(res$status, 200L)
  }
  t0 <- Sys.time()
  dev.off(dev)
  expect_lt(as.numeric(Sys.time() - t0, units = "secs"), 5)
})

test_that("closing the device does not wait for a client that does not read", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  dev <- dev.cur()
  on.exit(if (dev %in% dev.list()) dev.off(dev))
  plot(stats::runif(2e5))
  port <- hgd_details()$port
  # The stored plot (no R needed) is several MB of SVG.
  hogs <- open_hogs(port, "/plot", n = 2, count = 3)
  on.exit(for (con in hogs) close(con), add = TRUE, after = FALSE)
  Sys.sleep(1)
  t0 <- Sys.time()
  dev.off(dev)
  expect_lt(as.numeric(Sys.time() - t0, units = "secs"), 5)
})

test_that("pipelined requests are answered in order on one connection", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  on.exit(dev.off())
  port <- hgd_details()$port
  host <- sprintf("Host: 127.0.0.1:%d", port)
  con <- raw_connect(port, timeout = 10)
  on.exit(close(con), add = TRUE, after = FALSE)
  writeBin(charToRaw(paste0(
    raw_request("/bundle.js", host),
    raw_request("/state", host),
    raw_request("/info", host)
  )), con)
  first <- http_read_response(con)
  expect_match(first$status, "200", fixed = TRUE)
  expect_gt(nchar(first$body), 1000)
  second <- http_read_response(con)
  third <- http_read_response(con)
  expect_match(second$body, "upid", fixed = TRUE)
  expect_match(third$body, "version", fixed = TRUE)
})

test_that("a HEAD response has no body, also an error response", {
  skip_on_cran()
  skip_if_no_server_deps()
  tok <- "abc123"
  hgd(token = tok, silent = TRUE)
  on.exit(dev.off())
  port <- hgd_details()$port
  host <- sprintf("Host: 127.0.0.1:%d", port)
  auth <- paste0("X-HTTPGD-TOKEN: ", tok)
  # A HEAD request and a pipelined GET: the GET's response must follow the
  # HEAD response's head directly.
  head_then_get <- function(path, headers) {
    con <- raw_connect(port, timeout = 10)
    on.exit(close(con))
    writeBin(charToRaw(paste0(
      raw_request(path, headers, "HEAD"),
      raw_request("/state", c(host, auth))
    )), con)
    first <- http_read_response(con, read_body = FALSE)
    second <- http_read_response(con)
    expect_match(second$status, "200", fixed = TRUE, info = path)
    expect_match(second$body, "upid", fixed = TRUE, info = path)
    first
  }
  # A static file keeps the file's length.
  static <- head_then_get("/bundle.js", host)
  expect_match(static$status, "200", fixed = TRUE)
  len <- grep("^content-length:", static$headers,
    ignore.case = TRUE, value = TRUE
  )
  size <- file.size(system.file("www", "bundle.js", package = "httpgd"))
  expect_equal(as.numeric(sub("^[^:]*: *", "", len)), size)
  # Unauthorized.
  expect_match(head_then_get("/state", host)$status, "401", fixed = TRUE)
  # No Host header.
  expect_match(head_then_get("/state", auth)$status, "400", fixed = TRUE)
})

test_that("CORS preflights are answered and keep the connection alive", {
  skip_on_cran()
  skip_if_no_server_deps()
  tok <- "abc123"
  hgd(token = tok, cors = TRUE, silent = TRUE)
  on.exit(dev.off())
  port <- hgd_details()$port
  host <- sprintf("Host: 127.0.0.1:%d", port)
  preflight <- c(
    "Origin: http://example.com",
    "Access-Control-Request-Method: GET",
    "Access-Control-Request-Headers: x-httpgd-token"
  )
  # The token header is allowed, also under a path prefix.
  for (path in c("/state", "/x/y/state")) {
    res <- raw_http_get(port, path, preflight, method = "OPTIONS")
    lines <- sub("\r$", "", res$lines)
    expect_true(res$status %in% c(200L, 204L), info = path)
    expect_true("Access-Control-Allow-Origin: *" %in% lines, info = path)
    expect_true(
      "Access-Control-Allow-Headers: X-HTTPGD-TOKEN, *" %in% lines,
      info = path
    )
  }
  # With an Upgrade header.
  res <- raw_http_get(port, "/state", c(
    "Origin: http://example.com",
    "Access-Control-Request-Method: GET",
    "Upgrade: websocket"
  ), method = "OPTIONS")
  expect_true(res$status %in% c(200L, 204L))
  # Keep-alive: the next request on the connection is answered.
  con <- raw_connect(port, timeout = 10)
  on.exit(close(con), add = TRUE, after = FALSE)
  writeBin(charToRaw(raw_request("/state", c(host, preflight), "OPTIONS")), con)
  res <- http_read_response(con)
  expect_match(res$status, "204", fixed = TRUE)
  close_header <- grepl("^connection: close", res$headers, ignore.case = TRUE)
  expect_false(any(close_header))
  writeBin(charToRaw(raw_request("/state", c(
    host, paste0("X-HTTPGD-TOKEN: ", tok)
  ))), con)
  res <- http_read_response(con)
  expect_match(res$status, "200", fixed = TRUE)
  expect_match(res$body, "upid", fixed = TRUE)
})
