# On posix all requests must be done from an extra session
# otherwise the main session will deadlock.
fetch_get <- function(...) {
  if (.Platform$OS.type == "windows") {
    httr::GET(...)
  } else {
    (function() {
      with(future::plan("multisession"), local = TRUE)
      future::value(future::future({
        httr::GET(...)
      }))
    })()
  }
}

# Call before hgd() so a skip cannot leave a device open.
skip_if_no_server_deps <- function() {
  testthat::skip_if_not_installed("httr")
  if (.Platform$OS.type != "windows") {
    testthat::skip_if_not_installed("future", "1.40.0")
  }
}

# Base socket helpers: the request goes out byte for byte (httr would
# normalize paths) and WebSocket handshakes need no extra package. None of
# these requests needs the R thread, so they are safe in the main session.
raw_connect <- function(port, timeout = 5) {
  socketConnection("127.0.0.1", port,
    blocking = TRUE, open = "r+b",
    timeout = timeout
  )
}

raw_request <- function(path, headers = character(), method = "GET") {
  paste0(
    method, " ", path, " HTTP/1.1\r\n",
    paste0(headers, "\r\n", collapse = ""),
    "\r\n"
  )
}

# Returns list(status, lines) where lines holds headers and body.
raw_http_get <- function(port, path, headers = character(), method = "GET") {
  con <- raw_connect(port)
  on.exit(close(con))
  writeBin(charToRaw(raw_request(path, c(
    sprintf("Host: 127.0.0.1:%d", port), "Connection: close", headers
  ), method)), con)
  lines <- readLines(con, warn = FALSE)
  status <- if (length(lines) > 0) {
    as.integer(sub("^HTTP/1\\.[01] (\\d+).*$", "\\1", lines[1]))
  } else {
    NA_integer_
  }
  list(status = status, lines = lines)
}

# Opens a WebSocket. Returns the connection, or NULL if the upgrade failed.
ws_open <- function(port, query = "", headers = character(), timeout = 5,
                    path = "/") {
  con <- raw_connect(port, timeout)
  writeBin(charToRaw(raw_request(paste0(path, query), c(
    sprintf("Host: 127.0.0.1:%d", port),
    "Upgrade: websocket",
    "Connection: Upgrade",
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
    "Sec-WebSocket-Version: 13",
    headers
  ))), con)
  status <- readLines(con, n = 1, warn = FALSE)
  if (length(status) == 0 || !grepl(" 101 ", status)) {
    close(con)
    return(NULL)
  }
  repeat {
    line <- readLines(con, n = 1, warn = FALSE)
    if (length(line) == 0 || line == "") break
  }
  con
}

# Sends a masked text frame (client frames must be masked).
ws_send_text <- function(con, text) {
  payload <- charToRaw(text)
  stopifnot(length(payload) < 126)
  mask <- as.raw(c(0x12, 0x34, 0x56, 0x78))
  writeBin(c(
    as.raw(0x81), as.raw(bitwOr(0x80L, length(payload))), mask,
    xor(payload, rep_len(mask, length(payload)))
  ), con)
}

# Reads one unmasked server text frame, or NULL on timeout.
ws_read_text <- function(con) {
  head <- readBin(con, "raw", 2)
  if (length(head) < 2) {
    return(NULL)
  }
  len <- bitwAnd(as.integer(head[2]), 0x7FL)
  if (len == 126) {
    ext <- as.integer(readBin(con, "raw", 2))
    len <- ext[1] * 256 + ext[2]
  }
  rawToChar(readBin(con, "raw", len))
}

# Runs R code in a background Rscript until stop_r_background() kills it.
# Returns the file the process writes its PID to.
start_r_background <- function(lines) {
  pid_file <- tempfile()
  script <- tempfile(fileext = ".R")
  writeLines(c(
    sprintf("writeLines(as.character(Sys.getpid()), %s)", deparse(pid_file)),
    lines
  ), script)
  system2(file.path(R.home("bin"), "Rscript"), shQuote(script),
    wait = FALSE, stdout = FALSE, stderr = FALSE
  )
  pid_file
}

r_background_pid <- function(pid_file, timeout = 30) {
  end <- Sys.time() + timeout
  repeat {
    pid <- if (file.exists(pid_file)) {
      suppressWarnings(as.integer(readLines(pid_file, warn = FALSE)))
    }
    if (length(pid) == 1 && !is.na(pid)) {
      return(pid)
    }
    if (Sys.time() > end) {
      return(NA_integer_)
    }
    Sys.sleep(0.1)
  }
}

stop_r_background <- function(pid_file) {
  pid <- r_background_pid(pid_file, timeout = 0)
  if (!is.na(pid)) {
    tools::pskill(pid)
  }
}

# Busy-R and HTTP tests (test-busy.R, test-http.R).

# R_WAIT_MS in src/httpgd_webserver.cpp: how long requests wait for R to start
# them.
r_wait <- 1.5

# Lines of a background client script: helpers, then `body`.
busy_client_lines <- function(port, dir, body) {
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
      lines <- tryCatch(readLines(con, warn = FALSE),
                        error = function(e) "timeout")
      close(con)
      status <- if (length(lines) && grepl("^HTTP/", lines[1])) {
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
  )--", body, r"--(
    saveRDS(res, file.path(dir, "res.rds.tmp"))
    file.rename(file.path(dir, "res.rds.tmp"), file.path(dir, "res.rds"))
  )--")
}

# Starts the client, waits until it is connected, runs `busy` (which blocks R)
# and returns the client's results.
with_busy_client <- function(body, busy) {
  dir <- tempfile()
  dir.create(dir)
  on.exit(unlink(dir, recursive = TRUE), add = TRUE)
  wait_for_file <- function(name) {
    end <- Sys.time() + 30
    while (!file.exists(file.path(dir, name)) && Sys.time() < end) {
      Sys.sleep(0.05)
    }
    file.exists(file.path(dir, name))
  }
  pid_file <- start_r_background(
    busy_client_lines(hgd_details()$port, dir, body)
  )
  on.exit(stop_r_background(pid_file), add = TRUE, after = FALSE)
  testthat::expect_true(wait_for_file("ready"))
  file.create(file.path(dir, "go"))
  info <- busy()
  testthat::expect_true(wait_for_file("res.rds"))
  c(readRDS(file.path(dir, "res.rds")), info)
}

state_upid <- function(json) jsonlite::fromJSON(json)$upid

# Reads one HTTP response from `con` by its Content-Length (bytewise:
# readLines() buffers). `read_body = FALSE` reads only the head.
http_read_response <- function(con, read_body = TRUE) {
  head <- raw()
  end_of_head <- as.raw(c(13, 10, 13, 10))
  while (length(head) < 4 || !identical(tail(head, 4), end_of_head)) {
    byte <- readBin(con, "raw", 1)
    if (length(byte) == 0) break
    head <- c(head, byte)
  }
  lines <- strsplit(rawToChar(head), "\r\n", fixed = TRUE)[[1]]
  len <- grep("^content-length:", lines, ignore.case = TRUE, value = TRUE)
  len <- if (length(len)) as.integer(sub("^[^:]*:", "", len[1])) else 0L
  if (!read_body) len <- 0L
  body <- raw()
  while (length(body) < len) {
    part <- readBin(con, "raw", len - length(body))
    if (length(part) == 0) break
    body <- c(body, part)
  }
  body <- rawToChar(body)
  list(
    status = if (length(lines)) lines[1] else "", headers = lines[-1],
    body = body
  )
}

# Opens n connections that each send `count` pipelined requests for `path` and
# never read the responses.
open_hogs <- function(port, path, n = 8, count = 50) {
  req <- raw_request(path, sprintf("Host: 127.0.0.1:%d", port))
  lapply(seq_len(n), function(i) {
    con <- raw_connect(port, timeout = 10)
    writeBin(charToRaw(strrep(req, count)), con)
    con
  })
}

# Width of the root <svg> element in a response body, as a number: unigd
# writes it as "720.00" or "720", depending on its version.
svg_width <- function(body) {
  m <- regmatches(body, regexpr("<svg[^>]* width=\"[0-9.]+\"", body))
  as.numeric(sub(".*width=\"([0-9.]+)\"$", "\\1", m))
}

# /plot with renderer=auto (test-auto.R).
fetch_auto <- function(...) {
  res <- fetch_get(hgd_url("plot", renderer = "auto", ...))
  h <- httr::headers(res)
  list(
    status = httr::status_code(res), type = h[["content-type"]],
    renderer = h[["x-httpgd-renderer"]], body = httr::content(res, as = "raw")
  )
}
