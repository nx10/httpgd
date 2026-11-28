# R busy in C code that processes no events (a long computation, or an event
# loop that runs no input handlers, like Rserve's): the server keeps answering.
# Requests come from a background R process while this session is blocked.

busy_client_lines <- function(port, dir) {
  fns <- c("raw_connect", "raw_request", "ws_open", "ws_read_text")
  defs <- vapply(fns, function(f) {
    paste0(f, " <- ", paste(deparse(get(f)), collapse = "\n"))
  }, character(1))
  c(defs, sprintf("port <- %d; dir <- %s", port, deparse(dir)), r"--(
    now <- function() as.numeric(Sys.time())
    send <- function(path) {
      con <- raw_connect(port, timeout = 20)
      writeBin(charToRaw(raw_request(path, c(
        sprintf("Host: 127.0.0.1:%d", port), "Connection: close"
      ))), con)
      con
    }
    receive <- function(con, t0) {
      lines <- readLines(con, warn = FALSE)
      close(con)
      status <- if (length(lines)) {
        as.integer(sub("^HTTP/1\\.[01] (\\d+).*$", "\\1", lines[1]))
      } else {
        NA_integer_
      }
      list(status = status, seconds = now() - t0,
           body = paste(lines, collapse = "\n"))
    }
    fetch <- function(path) {
      t0 <- now()
      receive(send(path), t0)
    }
    res <- list()
    ws <- ws_open(port, timeout = 20)
    file.create(file.path(dir, "ready"))
    while (!file.exists(file.path(dir, "go"))) Sys.sleep(0.01)
    Sys.sleep(0.2)
    t0 <- now()
    # Requests that need R first, then requests that must not wait for them.
    slow <- list(
      plot_new = send("/plot?width=500&height=400"),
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
    saveRDS(res, file.path(dir, "res.rds.tmp"))
    file.rename(file.path(dir, "res.rds.tmp"), file.path(dir, "res.rds"))
  )--")
}

test_that("the server answers while R is busy and catches up afterwards", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not_installed("jsonlite")
  dir <- tempfile()
  dir.create(dir)
  on.exit(unlink(dir, recursive = TRUE), add = TRUE)
  hgd(token = FALSE, silent = TRUE)
  on.exit(dev.off(), add = TRUE, after = FALSE)
  plot(1:10, main = "busy_probe")
  plot(1:5)
  port <- hgd_details()$port
  state_upid <- function(json) jsonlite::fromJSON(json)$upid
  upid <- state_upid(tail(raw_http_get(port, "/state")$lines, 1))

  pid_file <- start_r_background(busy_client_lines(port, dir))
  on.exit(stop_r_background(pid_file), add = TRUE, after = FALSE)
  wait_for_file <- function(name) {
    end <- Sys.time() + 30
    while (!file.exists(file.path(dir, name)) && Sys.time() < end) {
      Sys.sleep(0.05)
    }
    file.exists(file.path(dir, name))
  }
  expect_true(wait_for_file("ready"))

  file.create(file.path(dir, "go"))
  httpgd_test_block_(4000)
  block_end <- as.numeric(Sys.time())

  # R is available again: the skipped tasks run, the client is notified.
  expect_true(wait_for_file("res.rds"))
  res <- readRDS(file.path(dir, "res.rds"))

  expect_equal(res$state$status, 200L)
  expect_lt(res$state$seconds, 0.5)
  expect_equal(res$plot_stored$status, 200L)
  expect_lt(res$plot_stored$seconds, 0.5)
  # New size: the stored plot at its stored size, within about the wait.
  expect_equal(res$plot_new$status, 200L)
  expect_lt(res$plot_new$seconds, 3)
  expect_match(res$plot_new$body, 'width="720.00"', fixed = TRUE)
  expect_match(res$plot_new$body, "Cache-Control: no-store", fixed = TRUE)
  expect_equal(res$remove$status, 503L)
  expect_match(res$remove$body, "R is busy", fixed = TRUE)
  expect_equal(res$clear$status, 503L)
  # All answered while R was still blocked.
  expect_lt(res$busy_done, block_end)

  expect_false(is.na(res$ws_msg))
  expect_gt(state_upid(res$ws_msg), upid)
  expect_gt(res$ws_time, block_end - 0.1)
  expect_equal(res$plot_after$status, 200L)
  expect_match(res$plot_after$body, 'width="500.00"', fixed = TRUE)
  expect_equal(unigd::ugd_state()$hsize, 2)
})
