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
