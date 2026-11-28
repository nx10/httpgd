# R busy in C code that processes no events (a long computation, or an event
# loop that runs no input handlers, like Rserve's): the server keeps answering.
# Requests come from a background R process while this session is blocked.

# R_WAIT_MS in src/httpgd_webserver.cpp: how long requests wait for R to start
# them.
r_wait <- 1.5

test_that("the server answers while R is busy and catches up afterwards", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not_installed("jsonlite")
  hgd(token = FALSE, silent = TRUE)
  on.exit(dev.off())
  plot(1:10, main = "busy_probe")
  plot(1:5)
  port <- hgd_details()$port
  upid <- state_upid(tail(raw_http_get(port, "/state")$lines, 1))

  client <- r"--(
    # Requests that need R first, then requests that must not wait for them.
    slow <- list(
      plot_new = send("/plot?width=500&height=400"),
      download = send("/plot?width=600&height=400&download=p.svg"),
      remove = send("/remove?index=1"),
      clear = send("/clear")
    )
    Sys.sleep(0.1)
    res$state <- fetch("/state")
    res$plot_stored <- fetch("/plot")
    for (n in names(slow)) res[[n]] <- receive(slow[[n]], t0)
    res$busy_done <- now()
    # The notification arrives once R runs the skipped tasks.
    msg <- if (!is.null(ws)) ws_read_text(ws)
    res$ws_msg <- if (is.null(msg)) NA_character_ else msg
    res$ws_time <- now()
    res$plot_after <- fetch("/plot?width=500&height=400")
  )--"
  res <- with_busy_client(client, function() {
    httpgd_test_block_(8000)
    list(block_end = as.numeric(Sys.time()))
  })

  # Requests that do not need R do not wait for it.
  expect_equal(res$state$status, 200L)
  expect_lt(res$state$seconds, 0.8 * r_wait)
  expect_equal(res$plot_stored$status, 200L)
  expect_lt(res$plot_stored$seconds, 0.8 * r_wait)
  # New size: the stored plot at its stored size, after about the wait.
  expect_equal(res$plot_new$status, 200L)
  expect_gt(res$plot_new$seconds, 0.8 * r_wait)
  expect_lt(res$plot_new$seconds, r_wait + 3)
  expect_match(res$plot_new$body, 'width="720.00"', fixed = TRUE)
  expect_match(res$plot_new$body, "Cache-Control: no-store", fixed = TRUE)
  # Exports must have the requested size.
  expect_equal(res$download$status, 503L)
  expect_equal(res$remove$status, 503L)
  expect_match(res$remove$body, "R is busy", fixed = TRUE)
  expect_equal(res$clear$status, 503L)
  # All answered while R was still blocked.
  expect_lt(res$busy_done, res$block_end)

  expect_false(is.na(res$ws_msg))
  expect_gt(state_upid(res$ws_msg), upid)
  expect_gt(res$ws_time, res$block_end - 0.1)
  expect_equal(res$plot_after$status, 200L)
  expect_match(res$plot_after$body, 'width="500.00"', fixed = TRUE)
  expect_equal(unigd::ugd_state()$hsize, 2)
})

test_that("plots are answered while too many requests wait for R", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  on.exit(dev.off())
  plot(1:10)
  # More new sizes than the threads that wait for R (4) and their queue (16),
  # and more than the 40 that fitted when renders shared their pool.
  client <- r"--(
    slow <- lapply(1:48, function(i) {
      send(sprintf("/plot?width=%d&height=300", 300 + i))
    })
    res$plots <- lapply(slow, receive, t0 = t0)
  )--"
  res <- with_busy_client(client, function() {
    httpgd_test_block_(9000)
    list()
  })
  status <- vapply(res$plots, `[[`, integer(1), "status")
  bodies <- vapply(res$plots, `[[`, character(1), "body")
  no_store <- grepl("Cache-Control: no-store", bodies, fixed = TRUE)
  # The stored plot, also for those that found the queue full: no 503.
  expect_equal(status, rep(200L, 48))
  expect_true(all(no_store))
})

test_that("closing the device answers requests that wait for R", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  dev <- dev.cur()
  on.exit(if (dev %in% dev.list()) dev.off(dev))
  plot(1:10)
  client <- r"--(
    slow <- list(
      plot_new = send("/plot?width=500&height=400"),
      remove = send("/remove?index=0"),
      clear = send("/clear")
    )
    for (n in names(slow)) res[[n]] <- receive(slow[[n]], t0)
  )--"
  res <- with_busy_client(client, function() {
    # The requests are queued for R when the device closes.
    httpgd_test_block_(1000)
    dev.off(dev)
    list()
  })
  for (n in c("plot_new", "remove", "clear")) {
    # A real HTTP response, no timeout or bare close.
    expect_false(identical(res[[n]]$body, "timeout"), info = n)
    expect_lt(res[[n]]$seconds, 8)
  }
  # 503 (not 404) for requests the closing device failed. On Windows R may
  # have run them before it closed, and a clear or remove that ran first
  # leaves no plot to render or remove.
  ran_first <- res$clear$status == 200L || res$remove$status == 200L
  rendered <- res$plot_new$status %in% c(200L, 503L)
  expect_true(rendered || (res$plot_new$status == 404L && ran_first))
  expect_true(res$clear$status %in% c(200L, 503L))
  removed <- res$remove$status %in% c(200L, 503L)
  cleared_first <- res$remove$status == 404L && res$clear$status == 200L
  expect_true(removed || cleared_first)
})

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
  # Plots are answered off the request workers, which closes the connection.
  host <- sprintf("Host: 127.0.0.1:%d", port)
  writeBin(charToRaw(raw_request("/plot", host)), con)
  res <- http_read_response(con)
  expect_match(res$status, "200", fixed = TRUE)
  close_header <- grepl("^connection: close", res$headers, ignore.case = TRUE)
  expect_true(any(close_header))
  expect_length(readBin(con, "raw", 1), 0)
})

test_that("large renders do not hold up other requests", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE, width = 600, height = 400)
  on.exit(dev.off())
  plot(stats::rnorm(5000), stats::rnorm(5000))
  port <- hgd_details()$port
  host <- sprintf("Host: 127.0.0.1:%d", port)
  # The stored size zoomed (no R needed), one per request worker: when they
  # rendered there, /state waited for one.
  path <- "/plot?renderer=png&width=4800&height=3200&zoom=8"
  secs <- function(t0) as.numeric(Sys.time() - t0, units = "secs")
  t0 <- Sys.time()
  renders <- lapply(1:4, function(i) {
    con <- raw_connect(port, timeout = 30)
    writeBin(charToRaw(raw_request(path, c(host, "Connection: close"))), con)
    con
  })
  on.exit(for (con in renders) close(con), add = TRUE, after = FALSE)
  Sys.sleep(0.05)
  state <- raw_http_get(port, "/state")
  state_done <- secs(t0)
  # Reads a response to the end: its status and when it was complete.
  receive <- function(con) {
    head <- readBin(con, "raw", 12)
    while (length(readBin(con, "raw", 65536)) > 0) NULL
    list(status = as.integer(rawToChar(head[10:12])), done = secs(t0))
  }
  # The first render shares a request worker with /state (Crow picks the
  # least busy one, the first of equals).
  first <- receive(renders[[1]])
  rest <- lapply(renders[-1], receive)
  expect_equal(state$status, 200L)
  expect_lt(state_done, first$done / 2)
  status <- c(first$status, vapply(rest, `[[`, integer(1), "status"))
  expect_equal(status, rep(200L, 4))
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

test_that("a CORS preflight keeps the connection alive", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, cors = TRUE, silent = TRUE)
  on.exit(dev.off())
  port <- hgd_details()$port
  host <- sprintf("Host: 127.0.0.1:%d", port)
  con <- raw_connect(port, timeout = 10)
  on.exit(close(con), add = TRUE, after = FALSE)
  writeBin(charToRaw(raw_request("/state", c(
    host, "Origin: http://example.com",
    "Access-Control-Request-Method: GET",
    "Access-Control-Request-Headers: x-httpgd-token"
  ), "OPTIONS")), con)
  res <- http_read_response(con)
  expect_match(res$status, "204", fixed = TRUE)
  close_header <- grepl("^connection: close", res$headers, ignore.case = TRUE)
  expect_false(any(close_header))
  writeBin(charToRaw(raw_request("/state", host)), con)
  res <- http_read_response(con)
  expect_match(res$status, "200", fixed = TRUE)
  expect_match(res$body, "upid", fixed = TRUE)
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

test_that("a HEAD request for a static file has the file's length", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  on.exit(dev.off())
  port <- hgd_details()$port
  host <- sprintf("Host: 127.0.0.1:%d", port)
  size <- file.size(system.file("www", "bundle.js", package = "httpgd"))
  con <- raw_connect(port, timeout = 10)
  on.exit(close(con), add = TRUE, after = FALSE)
  writeBin(charToRaw(raw_request("/bundle.js", host, "HEAD")), con)
  head <- raw()
  while (!identical(tail(head, 4), as.raw(c(13, 10, 13, 10)))) {
    byte <- readBin(con, "raw", 1)
    if (length(byte) == 0) break
    head <- c(head, byte)
  }
  lines <- strsplit(rawToChar(head), "\r\n", fixed = TRUE)[[1]]
  expect_match(lines[1], "200", fixed = TRUE)
  len <- grep("^content-length:", lines, ignore.case = TRUE, value = TRUE)
  expect_equal(as.numeric(sub("^[^:]*: *", "", len)), size)
  # No body follows: the next bytes are the next response.
  writeBin(charToRaw(raw_request("/state", host)), con)
  res <- http_read_response(con)
  expect_match(res$status, "200", fixed = TRUE)
  expect_match(res$body, "upid", fixed = TRUE)
})

test_that("a HEAD request with an error response sends no body", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = "abc123", silent = TRUE)
  on.exit(dev.off())
  port <- hgd_details()$port
  host <- sprintf("Host: 127.0.0.1:%d", port)
  con <- raw_connect(port, timeout = 10)
  on.exit(close(con), add = TRUE, after = FALSE)
  # Unauthorized, then a request that may have the state.
  writeBin(charToRaw(paste0(
    raw_request("/state", host, "HEAD"),
    raw_request("/state", c(host, "X-HTTPGD-TOKEN: abc123"))
  )), con)
  first <- http_read_response(con)
  expect_match(first$status, "401", fixed = TRUE)
  second <- http_read_response(con)
  expect_match(second$status, "200", fixed = TRUE)
  expect_match(second$body, "upid", fixed = TRUE)
})

test_that("a CORS preflight with an Upgrade header is answered", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, cors = TRUE, silent = TRUE)
  on.exit(dev.off())
  res <- raw_http_get(hgd_details()$port, "/state", c(
    "Origin: http://example.com",
    "Access-Control-Request-Method: GET",
    "Upgrade: websocket"
  ), method = "OPTIONS")
  expect_true(res$status %in% c(200L, 204L))
})

test_that("a HEAD request that gets an error leaves the next response intact", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  on.exit(dev.off())
  port <- hgd_details()$port
  con <- raw_connect(port, timeout = 10)
  on.exit(close(con), add = TRUE, after = FALSE)
  # No Host header: 400.
  writeBin(charToRaw(paste0(
    raw_request("/state", method = "HEAD"),
    raw_request("/state", sprintf("Host: 127.0.0.1:%d", port))
  )), con)
  first <- http_read_response(con)
  expect_match(first$status, "400", fixed = TRUE)
  second <- http_read_response(con)
  expect_match(second$status, "200", fixed = TRUE)
  expect_match(second$body, "upid", fixed = TRUE)
})
