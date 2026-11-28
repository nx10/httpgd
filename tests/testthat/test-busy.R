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
      remove = send("/remove?index=1"),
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
    # A response, or at least a clean close, and no timeout.
    expect_false(identical(res[[n]]$body, "timeout"), info = n)
    expect_lt(res[[n]]$seconds, 8)
  }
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
  # Both requests in one write, so the server reads them together.
  writeBin(charToRaw(paste0(
    raw_request("/plot?width=500&height=400", host),
    raw_request("/state", host)
  )), con)
  t0 <- Sys.time()
  lines <- readLines(con, warn = FALSE)
  seconds <- as.numeric(Sys.time() - t0, units = "secs")
  # The first response, then the server closes the connection.
  expect_lt(seconds, r_wait + 5)
  expect_equal(sum(grepl("^HTTP/1\\.1 ", lines)), 1)
  expect_match(lines[1], "200", fixed = TRUE)
  expect_true(any(grepl("<svg", lines, fixed = TRUE)))
  expect_true(any(grepl("^connection: close", lines, ignore.case = TRUE)))
})
