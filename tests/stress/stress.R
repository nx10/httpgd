# Stress test: the R session that runs httpgd.
#
# run.mjs starts R reading commands from stdin, sources this file and then
# sends one `.stress$step()` per line, so every step is a top-level task as
# in interactive use. Each step does one random action on the devices and
# checks the plot history against a model of what the session did. Lines
# starting with "@@" are read by run.mjs.
#
# Files in the output directory:
#   server.json            devices (port, token), written atomically; clients
#                          re-read it to follow device restarts
#   ack-<client>.txt       written by clients: epoch they have quiesced for
#   session-failures.jsonl invariant violations
#   busy.jsonl             intervals in which R was busy
#   session.json           summary written by finish()

.stress <- local({
  self <- environment()

  out <- NULL
  opts <- NULL
  devs <- list() # key -> device model (environment)
  dev_counter <- 0L
  fixed_port <- NULL
  gen <- 0L # bumped on every device change
  epoch <- 0L
  mutate <- TRUE
  phase <- "mutate"
  phase_left <- 0L
  step_no <- 0L
  failures <- 0L
  counts <- list()
  errors <- list()
  warns <- list()
  draw_errors <- list()
  has_ggplot <- FALSE
  renderers <- character()
  t_start <- NULL
  last_action <- ""

  trap <- new.env()
  trap$armed <- FALSE

  `%||%` <- function(a, b) if (is.null(a)) b else a

  bump <- function(tab, key, n = 1L) {
    tab[[key]] <- (tab[[key]] %||% 0L) + n
    tab
  }

  json_str <- function(x) {
    x <- enc2utf8(as.character(x))
    x <- gsub("\\", "\\\\", x, fixed = TRUE)
    x <- gsub("\"", "\\\"", x, fixed = TRUE)
    x <- gsub("\n", "\\n", x, fixed = TRUE)
    x <- gsub("\r", "\\r", x, fixed = TRUE)
    x <- gsub("\t", "\\t", x, fixed = TRUE)
    x <- gsub("[[:cntrl:]]", "", x)
    paste0("\"", x, "\"")
  }

  # Minimal JSON writer: named lists are objects, length-1 atomics scalars,
  # everything else arrays. I() forces an array.
  json <- function(x) {
    if (is.null(x)) {
      return("null")
    }
    if (is.environment(x)) x <- as.list(x)
    if (is.list(x)) {
      if (length(x) && !is.null(names(x)) && !inherits(x, "AsIs")) {
        fields <- paste0(json_str(names(x)), ":", vapply(x, json, ""))
        return(paste0("{", paste(fields, collapse = ","), "}"))
      }
      return(paste0("[", paste(vapply(x, json, ""), collapse = ","), "]"))
    }
    one <- function(v) {
      if (is.na(v)) {
        "null"
      } else if (is.logical(v)) {
        if (v) "true" else "false"
      } else if (is.numeric(v)) {
        format(v, digits = 15, scientific = FALSE, trim = TRUE)
      } else {
        json_str(v)
      }
    }
    vals <- vapply(as.list(x), one, "")
    if (length(x) == 1 && !inherits(x, "AsIs")) vals else
      paste0("[", paste(vals, collapse = ","), "]")
  }

  now <- function() as.numeric(Sys.time())

  write_atomic <- function(name, text) {
    path <- file.path(out, name)
    tmp <- paste0(path, ".tmp")
    writeLines(text, tmp, useBytes = TRUE)
    for (i in 1:50) {
      if (suppressWarnings(file.rename(tmp, path))) {
        return(invisible(TRUE))
      }
      Sys.sleep(0.01) # Windows: a reader has the file open
    }
    stop("could not write ", name)
  }

  append_line <- function(name, text) {
    cat(text, "\n", sep = "", file = file.path(out, name), append = TRUE)
  }

  fail <- function(type, ...) {
    detail <- paste0(...)
    self$failures <- failures + 1L
    rec <- list(
      time = now(), step = step_no, action = last_action, phase = phase,
      type = type, detail = detail
    )
    append_line("session-failures.jsonl", json(rec))
    cat("@@FAIL ", type, ": ", gsub("\n", " ", detail), "\n", sep = "")
    flush(stdout())
  }

  # Device lifecycle and phases, for triage.
  log_event <- function(event, ...) {
    append_line("events.jsonl", json(list(
      time = now(), step = step_no, event = event, ...
    )))
  }

  log_busy <- function(kind, t0, t1) {
    append_line("busy.jsonl", json(list(kind = kind, start = t0, end = t1)))
  }

  # Devices ---------------------------------------------------------------

  write_server <- function() {
    self$gen <- gen + 1L
    dl <- lapply(unname(devs), function(d) {
      list(
        key = d$key, num = d$num, port = d$port, token = d$token,
        state = d$state
      )
    })
    write_atomic("server.json", json(list(
      gen = gen, epoch = epoch, mutate = mutate, pid = Sys.getpid(),
      time = now(), devices = I(dl)
    )))
  }

  new_model <- function(key, num, port, token) {
    d <- new.env()
    d$key <- key
    d$num <- num
    d$port <- port
    d$token <- token
    d$state <- "open"
    d$known <- numeric() # every plot id seen on this device
    d$gone <- numeric() # ids seen and removed since
    d$expected <- NULL # exact model, only in the exact phase
    d$upid <- -1
    d$kinds <- list() # plot id -> "base" or "grid"
    d$kind <- "none" # what the device draws on now
    d$inhibit <- FALSE
    d
  }

  fixed_in_use <- function() {
    any(vapply(devs, function(d) identical(d$port, fixed_port), TRUE))
  }

  open_device <- function(fixed = FALSE) {
    port <- if (fixed && !is.null(fixed_port) && !fixed_in_use()) {
      fixed_port
    } else {
      0L
    }
    t0 <- now()
    tries <- 0L
    repeat {
      tries <- tries + 1L
      res <- tryCatch(
        {
          hgd(
            port = port, token = TRUE, silent = TRUE,
            title = sprintf("stress %d", dev_counter + 1L)
          )
          TRUE
        },
        error = function(e) conditionMessage(e)
      )
      if (isTRUE(res)) break
      if (port == 0L || tries >= 40L) {
        fail("device_open", "hgd(port = ", port, ") failed ", tries,
             " times: ", res)
        if (port == 0L) {
          return(NULL)
        }
        port <- 0L
        tries <- 0L
        next
      }
      Sys.sleep(0.25)
    }
    if (tries > 1L) {
      self$counts <- bump(counts, "fixed_port_retries", tries - 1L)
    }
    kind <- if (port == 0L) "random" else "fixed"
    self$counts <- bump(counts, paste0("open_port_", kind))
    num <- dev.cur()
    det <- hgd_details(num)
    if (is.null(fixed_port)) self$fixed_port <- det$port
    if (port != 0L && det$port != port) {
      fail("device_port", "asked for port ", port, ", got ", det$port)
    }
    self$dev_counter <- dev_counter + 1L
    key <- sprintf("d%d", dev_counter)
    d <- new_model(key, num, det$port, det$token)
    if (phase == "exact") d$expected <- numeric()
    self$devs[[key]] <- d
    log_event("open", key = key, num = num, port = det$port)
    write_server()
    check_device(d, allowed_new = 0L)
    d
  }

  close_device <- function(d) {
    d$state <- "closing"
    write_server()
    t0 <- now()
    log_event("closing", key = d$key, port = d$port)
    dev.off(d$num)
    dt <- now() - t0
    log_event("closed", key = d$key, seconds = dt)
    if (dt > 15) {
      fail("slow_close", sprintf("dev.off() took %.1f s", dt))
    }
    self$devs[[d$key]] <- NULL
    write_server()
    if (d$num %in% dev.list()) {
      fail("device_close", "device ", d$num, " still open after dev.off()")
    }
  }

  current <- function() {
    cur <- dev.cur()
    for (d in devs) if (d$num == cur) {
      return(d)
    }
    NULL
  }

  # Makes sure the current device is one of ours.
  ensure_device <- function() {
    d <- current()
    if (!is.null(d)) {
      return(d)
    }
    if (length(devs)) {
      d <- devs[[1]]
      dev.set(d$num)
      return(d)
    }
    open_device(fixed = runif(1) < 0.5)
  }

  # After an interrupt: devices that are no longer ours or half open.
  reconcile_devices <- function() {
    dl <- dev.list()
    for (d in devs) {
      same <- tryCatch(hgd_details(d$num)$port == d$port,
        error = function(e) FALSE
      )
      if (!(d$num %in% dl) || !isTRUE(same)) {
        self$counts <- bump(counts, "reconcile_lost_device")
        if (d$num %in% dl) try(dev.off(d$num), silent = TRUE)
        self$devs[[d$key]] <- NULL
      } else if (d$state != "open") {
        # interrupted between marking it closing and dev.off()
        self$counts <- bump(counts, "reconcile_reopened")
        d$state <- "open"
      }
    }
    ours <- vapply(devs, function(d) d$num, 0)
    for (i in seq_along(dl)) {
      if (!(dl[i] %in% ours)) {
        self$counts <- bump(counts, paste0("reconcile_stray_", names(dl)[i]))
        try(dev.off(dl[i]), silent = TRUE)
      }
    }
    write_server()
  }

  # Model checks ----------------------------------------------------------

  plot_ids <- function(num) {
    res <- unigd::ugd_id(1, Inf, which = num, state = TRUE)
    ids <- vapply(res$plots, function(p) as.numeric(p$id), 0)
    list(ids = ids, state = res$state)
  }

  # Loose: holds while clients remove and clear plots. allowed_new is how
  # many pages the last action may have added.
  check_device <- function(d, allowed_new = 0L, interrupted = FALSE) {
    r <- tryCatch(plot_ids(d$num), error = function(e) e)
    if (inherits(r, "error")) {
      fail("model_query", "ugd_id() on ", d$key, ": ", conditionMessage(r))
      return(invisible())
    }
    ids <- r$ids
    st <- r$state
    if (length(ids) != st$hsize) {
      fail("model_hsize", d$key, ": hsize ", st$hsize, " but ",
           length(ids), " ids")
    }
    if (length(ids) > 1 && any(diff(ids) <= 0)) {
      fail("model_order", d$key, ": ids not increasing: ",
           paste(ids, collapse = ","))
    }
    max_known <- if (length(d$known)) max(d$known) else -1
    new <- ids[ids > max_known]
    old <- ids[ids <= max_known]
    if (length(new) > allowed_new + interrupted) {
      fail("model_new", d$key, ": ", length(new), " new plots (allowed ",
           allowed_new, "): ", paste(new, collapse = ","))
    }
    if (any(!(old %in% d$known))) {
      fail("model_unknown", d$key, ": unknown ids ",
           paste(old[!(old %in% d$known)], collapse = ","))
    }
    if (any(ids %in% d$gone)) {
      fail("model_resurrected", d$key, ": removed ids back: ",
           paste(ids[ids %in% d$gone], collapse = ","))
    }
    if (st$upid < d$upid) {
      fail("model_upid", d$key, ": upid went back from ", d$upid,
           " to ", st$upid)
    }
    active <- unname(d$num == dev.cur())
    if (isTRUE(st$active) != active) {
      fail("model_active", d$key, ": active ", st$active, ", current ",
           active)
    }
    if (!is.null(d$expected) && !interrupted) {
      exp <- d$expected
      ok <- if (allowed_new > 0L && length(ids) == length(exp) + 1L) {
        identical(ids[-length(ids)], exp) && length(new) == 1L
      } else {
        allowed_new == 0L && identical(ids, exp)
      }
      if (!ok && allowed_new > 0L && identical(ids, exp)) {
        # the action drew no page (for example an error before plot.new)
        ok <- TRUE
      }
      if (!ok) {
        fail("model_exact", d$key, ": expected [", paste(exp, collapse = ","),
             "] got [", paste(ids, collapse = ","), "]")
      }
    }
    d$gone <- union(d$gone, setdiff(d$known, ids))
    d$known <- union(d$known, ids)
    d$upid <- st$upid
    if (!is.null(d$expected)) d$expected <- ids
    if (length(new)) {
      for (id in new) d$kinds[[as.character(id)]] <- d$kind
    }
    invisible(ids)
  }

  check_all <- function(d_new = NULL, allowed_new = 0L, interrupted = FALSE) {
    for (d in devs) {
      check_device(d,
        allowed_new = if (identical(d, d_new)) allowed_new else 0L,
        interrupted = interrupted
      )
    }
  }

  # The server's view must match R's in the exact phase. /plots does not
  # need R's thread, so this session can ask its own server. But before R
  # writes to a socket it runs the input handlers that are ready, on POSIX
  # also httpgd's R tasks (R_SocketWait()), for as long as clients queue
  # more. The request is late if it may have gone out after the server's
  # 5 s idle timeout closed the connection.
  http_get <- function(d, path) {
    t0 <- now()
    con <- socketConnection("127.0.0.1", d$port,
      blocking = TRUE, open = "r+b",
      timeout = 10
    )
    on.exit(close(con))
    writeBin(charToRaw(paste0(
      "GET ", path, " HTTP/1.1\r\nHost: 127.0.0.1\r\n",
      "X-HTTPGD-TOKEN: ", d$token, "\r\nConnection: close\r\n\r\n"
    )), con)
    late <- now() - t0 > 4
    lines <- readLines(con, warn = FALSE)
    list(
      status = lines[1], body = paste(lines[-1], collapse = "\n"),
      late = late
    )
  }

  check_http <- function(d) {
    r <- tryCatch(http_get(d, "/plots"), error = function(e) e)
    if (inherits(r, "error")) {
      fail("http_plots", d$key, ": ", conditionMessage(r))
      return(invisible())
    }
    if (is.na(r$status) && r$late) {
      self$counts <- bump(counts, "http_late")
      return(invisible())
    }
    if (!grepl(" 200 ", r$status)) {
      fail("http_plots", d$key, ": status ", r$status)
      return(invisible())
    }
    m <- regmatches(r$body, gregexpr("\\{\"id\":\"[0-9]+\"\\}", r$body))[[1]]
    ids <- as.numeric(gsub("[^0-9]", "", m))
    exp <- d$expected %||% plot_ids(d$num)$ids
    if (!identical(ids, exp)) {
      fail("http_model", d$key, ": /plots [", paste(ids, collapse = ","),
           "], model [", paste(exp, collapse = ","), "]")
    }
  }

  # Exact phase: clients stop removing and clearing; then the model must
  # match exactly.
  quiesce <- function() {
    self$epoch <- epoch + 1L
    self$mutate <- FALSE
    write_server()
    t0 <- now()
    acked <- function() {
      n <- 0L
      for (i in seq_len(opts$clients)) {
        f <- file.path(out, sprintf("ack-%d.txt", i))
        # Windows: fails while the client replaces the file
        v <- tryCatch(
          suppressWarnings(as.integer(readLines(f, warn = FALSE)[1])),
          error = function(e) NULL
        )
        if (length(v) == 1 && !is.na(v) && v >= epoch) n <- n + 1L
      }
      n
    }
    # Without every ack, removes and clears may still be in flight: no exact
    # phase (clients stopping no longer ack).
    repeat {
      n <- acked()
      if (n >= opts$clients) break
      stopping <- file.exists(file.path(out, "stop"))
      if (stopping || now() - t0 > 90) {
        if (!stopping) {
          fail("quiesce", n, "/", opts$clients, " clients acked epoch ",
               epoch, " after 90 s")
        }
        release()
        return(FALSE)
      }
      Sys.sleep(0.05)
    }
    # Requests answered before the ack may still have R tasks queued.
    Sys.sleep(0.2)
    self$phase <- "exact"
    self$counts <- bump(counts, "exact_phases")
    for (d in devs) {
      check_device(d)
      d$expected <- plot_ids(d$num)$ids
      check_http(d)
    }
    TRUE
  }

  release <- function() {
    self$phase <- "mutate"
    for (d in devs) d$expected <- NULL
    self$mutate <- TRUE
    write_server()
  }

  # Actions ---------------------------------------------------------------

  rsize <- function() {
    u <- runif(1)
    if (u < 0.6) {
      c(sample(100:1200, 1), sample(100:900, 1))
    } else if (u < 0.85) {
      c(sample(1:100, 1), sample(1:100, 1))
    } else {
      c(sample(1000:4000, 1), sample(1000:3000, 1))
    }
  }

  draw_call <- function(expr) {
    tryCatch(expr, error = function(e) {
      self$draw_errors <- bump(draw_errors, substr(conditionMessage(e), 1, 80))
    })
  }

  act_new_base <- function(d) {
    d$kind <- "base"
    n <- sample(c(10, 100, 1000, 5000), 1, prob = c(4, 3, 2, 1))
    switch(sample(5, 1),
      plot(runif(n), runif(n), main = sprintf("base %d", step_no)),
      hist(rnorm(n), main = sprintf("hist %d", step_no)),
      barplot(runif(10), col = rainbow(10)),
      image(matrix(runif(400), 20)),
      plot(sin(seq(0, 10, length.out = n)), type = "l")
    )
    1L
  }

  act_new_grid <- function(d) {
    d$kind <- "grid"
    grid::grid.newpage()
    grid::grid.rect(gp = grid::gpar(fill = sample(colors(), 1)))
    n <- sample(c(10, 200, 2000), 1)
    grid::pushViewport(grid::viewport(width = 0.8, height = 0.8))
    grid::grid.points(grid::unit(runif(n), "npc"), grid::unit(runif(n), "npc"),
      pch = 20
    )
    grid::grid.text(sprintf("grid %d", step_no))
    grid::popViewport()
    1L
  }

  act_new_ggplot <- function(d) {
    if (!has_ggplot) {
      return(act_new_grid(d))
    }
    d$kind <- "grid"
    n <- sample(c(10, 500, 3000), 1)
    df <- data.frame(x = rnorm(n), y = rnorm(n), g = sample(letters[1:4], n,
      replace = TRUE
    ))
    p <- ggplot2::ggplot(df, ggplot2::aes(x, y, colour = g)) +
      ggplot2::geom_point() +
      ggplot2::ggtitle(sprintf("ggplot %d", step_no))
    if (runif(1) < 0.3) p <- p + ggplot2::facet_wrap(~g)
    print(p)
    1L
  }

  act_trap <- function(d) {
    # A plot whose replay errors (any resize) while the trap is armed.
    d$kind <- "base"
    plot(1:10, main = sprintf("trap %d", step_no))
    trap$armed <- FALSE
    recordGraphics(
      {
        if (isTRUE(trap$armed)) stop("stress: replay trap")
        points(5, 5, pch = 19, cex = 3)
      },
      list(), environment()
    )
    trap$armed <- TRUE
    1L
  }

  act_draw <- function(d) {
    k <- sample(c(1, 10, 100), 1)
    if (d$kind == "base") {
      usr <- par("usr")
      draw_call(switch(sample(4, 1),
        points(runif(k, usr[1], usr[2]), runif(k, usr[3], usr[4])),
        lines(runif(k + 1, usr[1], usr[2]), runif(k + 1, usr[3], usr[4])),
        abline(h = runif(1, usr[3], usr[4]), col = "red"),
        text(mean(usr[1:2]), mean(usr[3:4]), sprintf("step %d", step_no))
      ))
    } else if (d$kind == "grid") {
      draw_call(switch(sample(3, 1),
        grid::grid.points(
          grid::unit(runif(k), "npc"), grid::unit(runif(k), "npc"),
          pch = 3
        ),
        grid::grid.lines(
          grid::unit(runif(k + 1), "npc"), grid::unit(runif(k + 1), "npc")
        ),
        grid::grid.circle(r = grid::unit(runif(1) / 3, "npc"))
      ))
    } else {
      return(act_new_base(d))
    }
    0L
  }

  act_render <- function(d) {
    st <- unigd::ugd_state(d$num)
    sz <- rsize()
    as <- sample(renderers, 1)
    if (as %in% c("png", "tiff") && prod(sz) > 4e6) sz <- c(800, 600)
    zoom <- sample(c(1, 1, 1, 0.5, 2), 1)
    by_id <- runif(1) < 0.3 && st$hsize > 0
    page <- if (by_id) {
      unigd::ugd_id(sample(st$hsize, 1), which = d$num)
    } else {
      sample(0:max(st$hsize, 1), 1)
    }
    if (by_id && !inherits(page, "unigd_pid")) {
      return(0L) # removed meanwhile
    }
    page_s <- if (by_id) paste("id", page$id) else page
    exp_ok <- st$hsize > 0 && (by_id || page <= st$hsize)
    t0 <- now()
    r <- tryCatch(
      unigd::ugd_render(page,
        width = sz[1], height = sz[2], zoom = zoom,
        as = as, which = d$num
      ),
      error = function(e) e
    )
    ms <- as.integer(1000 * (now() - t0))
    self$counts <- bump(counts, "render_seconds_x1000", ms)
    if (inherits(r, "error")) {
      # In the mutate phase clients may have removed the page meanwhile.
      if (exp_ok && phase == "exact") {
        fail("render", "ugd_render(", page_s, ", ", as, ") on ", d$key,
             ": ", conditionMessage(r))
      }
      self$counts <- bump(counts, "render_error")
      return(0L)
    }
    if (!exp_ok && phase == "exact") {
      fail("render", "ugd_render(", page_s, ") on ", d$key, " with hsize ",
           st$hsize, " did not fail")
    }
    valid <- if (as == "svg") {
      is.character(r) && grepl("^<\\?xml|^<svg", r) &&
        grepl("</svg>\\s*$", r)
    } else if (as == "png") {
      is.raw(r) && length(r) > 8 &&
        identical(r[1:8], as.raw(c(137, 80, 78, 71, 13, 10, 26, 10)))
    } else if (as == "strings") {
      is.character(r) # empty for a plot without text
    } else {
      length(r) > 0 && (is.raw(r) || nchar(r) > 0)
    }
    if (!isTRUE(valid)) {
      fail("render_output", "ugd_render(", as, ") on ", d$key,
           " returned invalid output of length ", length(r))
    }
    0L
  }

  act_remove <- function(d) {
    st <- unigd::ugd_state(d$num)
    if (st$hsize > 0 && runif(1) < 0.3) {
      pid <- unigd::ugd_id(sample(st$hsize, 1), which = d$num)
      if (!inherits(pid, "unigd_pid")) {
        return(0L)
      }
      r <- tryCatch(unigd::ugd_remove(pid, which = d$num),
        error = function(e) e
      )
      if (!is.null(d$expected)) {
        if (!isTRUE(r)) {
          fail("remove", "ugd_remove(id ", pid$id, ") on ", d$key, ": ",
               if (inherits(r, "error")) conditionMessage(r) else format(r))
        }
        d$expected <- d$expected[d$expected != pid$id]
      }
    } else {
      page <- sample(0:max(st$hsize, 1), 1)
      r <- tryCatch(unigd::ugd_remove(page, which = d$num),
        error = function(e) e
      )
      if (!is.null(d$expected)) {
        should <- st$hsize > 0 && page <= st$hsize
        if (!identical(isTRUE(r), should)) {
          fail("remove", "ugd_remove(", page, ") on ", d$key, " with hsize ",
               st$hsize, ": ",
               if (inherits(r, "error")) conditionMessage(r) else format(r))
        }
        if (should) {
          i <- if (page == 0) length(d$expected) else page
          d$expected <- d$expected[-i]
        }
      }
    }
    ids <- plot_ids(d$num)$ids
    d$kind <- if (length(ids)) d$kinds[[as.character(max(ids))]] %||% "none"
    else "none"
    0L
  }

  act_clear <- function(d) {
    unigd::ugd_clear(which = d$num)
    if (!is.null(d$expected)) d$expected <- numeric()
    d$kind <- "none"
    0L
  }

  act_cycle <- function(d) {
    close_device(d)
    open_device(fixed = runif(1) < 0.5)
    -1L
  }

  act_devices <- function(d) {
    n <- length(devs)
    u <- runif(1)
    if (n < 3 && u < 0.4) {
      open_device(fixed = runif(1) < 0.3)
    } else if (n > 1 && u < 0.7) {
      close_device(devs[[sample(n, 1)]])
    } else if (n > 1) {
      dev.set(devs[[sample(n, 1)]]$num)
    }
    -1L
  }

  act_busy_c <- function(d) {
    ms <- sample(c(200, 1000, 2500, 6000), 1, prob = c(4, 3, 2, 1))
    t0 <- now()
    httpgd:::httpgd_test_block_(ms)
    log_busy("c", t0, now())
    0L
  }

  act_busy_r <- function(d) {
    s <- sample(c(0.3, 1, 3), 1)
    t0 <- now()
    x <- 0
    while (now() - t0 < s) x <- x + sum(runif(1000))
    log_busy("r", t0, now())
    0L
  }

  act_idle <- function(d) {
    Sys.sleep(sample(c(0.01, 0.05, 0.2, 0.6), 1, prob = c(3, 4, 2, 1)))
    0L
  }

  act_inhibit <- function(d) {
    d$inhibit <- !d$inhibit
    dev.control(if (d$inhibit) "inhibit" else "enable")
    0L
  }

  act_trap_toggle <- function(d) {
    trap$armed <- !trap$armed
    0L
  }

  act_title <- function(d) {
    hgd_title(sprintf("stress %d üß", step_no))
    if (!identical(hgd_title(), sprintf("stress %d üß", step_no))) {
      fail("title", "hgd_title() did not round trip")
    }
    0L
  }

  actions <- list(
    new_base = list(f = act_new_base, w = 8, new = 1L),
    new_grid = list(f = act_new_grid, w = 3, new = 1L),
    new_ggplot = list(f = act_new_ggplot, w = 3, new = 1L),
    trap = list(f = act_trap, w = 1, new = 1L),
    draw = list(f = act_draw, w = 10, new = 1L),
    render = list(f = act_render, w = 6, new = 0L),
    remove = list(f = act_remove, w = 3, new = 0L),
    clear = list(f = act_clear, w = 0.7, new = 0L),
    cycle = list(f = act_cycle, w = 1.2, new = 0L),
    devices = list(f = act_devices, w = 1.2, new = 0L),
    busy_c = list(f = act_busy_c, w = 2, new = 0L),
    busy_r = list(f = act_busy_r, w = 2, new = 0L),
    idle = list(f = act_idle, w = 22, new = 0L),
    inhibit = list(f = act_inhibit, w = 0.7, new = 0L),
    trap_toggle = list(f = act_trap_toggle, w = 1, new = 0L),
    title = list(f = act_title, w = 0.5, new = 0L)
  )

  # Entry points ----------------------------------------------------------

  init <- function(out_dir, seed, clients, ggplot = TRUE) {
    self$out <- normalizePath(out_dir, winslash = "/")
    self$opts <- list(clients = clients)
    set.seed(seed)
    self$t_start <- now()
    # A preloaded sanitizer runtime stays loaded; child processes (shells
    # crash with libtsan) must not get it.
    Sys.unsetenv("LD_PRELOAD")
    suppressPackageStartupMessages({
      library(httpgd)
      library(unigd)
    })
    self$has_ggplot <- ggplot && requireNamespace("ggplot2", quietly = TRUE)
    self$renderers <- intersect(
      c("svg", "png", "json", "pdf", "strings", "meta", "tikz"),
      unigd::ugd_renderers()$id
    )
    # Non-interactive R stops at an error or interrupt at top level. Steps
    # catch interrupts themselves; one outside a step (for example while R
    # reads the next command) is ignored.
    options(error = function() NULL, warn = 1)
    globalCallingHandlers(interrupt = function(c) invokeRestart("resume"))
    self$phase_left <- sample(30:80, 1)
    open_device()
    cat(sprintf(
      "@@READY pid=%d ggplot=%s renderers=%s R=%s unigd=%s httpgd=%s\n",
      Sys.getpid(), has_ggplot, paste(renderers, collapse = ","),
      getRversion(), packageVersion("unigd"), packageVersion("httpgd")
    ))
    flush(stdout())
    invisible()
  }

  pick_action <- function() {
    w <- vapply(actions, function(a) a$w, 0)
    if (!has_ggplot) w["new_ggplot"] <- 0
    if (phase == "exact") {
      w[c("cycle", "devices")] <- w[c("cycle", "devices")] / 2
    }
    names(actions)[sample(length(actions), 1, prob = w)]
  }

  run_action <- function(name) {
    a <- actions[[name]]
    d <- ensure_device()
    if (is.null(d)) {
      return(list(d = NULL, new = 0L, interrupted = FALSE))
    }
    interrupted <- FALSE
    new <- 0L
    withCallingHandlers(
      tryCatch(
        {
          n <- a$f(d)
          new <- if (n < 0L) 0L else a$new
        },
        interrupt = function(e) {
          interrupted <<- TRUE
        },
        error = function(e) {
          msg <- substr(conditionMessage(e), 1, 120)
          self$errors <- bump(errors, paste0(name, ": ", msg))
          if (grepl("unigd|httpgd|IPC|server", msg, ignore.case = TRUE)) {
            fail("action_error", name, ": ", conditionMessage(e))
          }
        }
      ),
      warning = function(w) {
        self$warns <- bump(warns, substr(conditionMessage(w), 1, 80))
        invokeRestart("muffleWarning")
      }
    )
    list(d = d, new = new, interrupted = interrupted)
  }

  step <- function() {
    self$step_no <- step_no + 1L
    t0 <- now()
    name <- "phase"
    interrupted <- FALSE
    # run.mjs waits for this line: print it however the step ends.
    printed <- FALSE
    on.exit(if (!printed) {
      cat(sprintf("@@STEP %d %s %.3f %s\n", step_no, name, now() - t0, phase))
      flush(stdout())
    })
    tryCatch(
      {
        if (phase_left <= 0L) {
          if (phase == "mutate") {
            self$last_action <- "quiesce"
            exact <- quiesce()
            self$phase_left <- if (exact) sample(10:30, 1) else sample(30:80, 1)
          } else {
            release()
            self$phase_left <- sample(30:80, 1)
          }
        } else {
          self$phase_left <- phase_left - 1L
          name <- pick_action()
          self$last_action <- name
          self$counts <- bump(counts, name)
          r <- run_action(name)
          interrupted <- r$interrupted
          if (interrupted) {
            self$counts <- bump(counts, paste0("interrupted_", name))
            reconcile_devices()
          }
          check_all(r$d, r$new, interrupted)
          if (phase == "exact" && runif(1) < 0.2) {
            for (d in devs) check_http(d)
          }
          d <- current()
          big <- !is.null(d) && unigd::ugd_state(d$num)$hsize > 60
          if (big && phase == "mutate") {
            unigd::ugd_clear(which = d$num)
            d$kind <- "none"
            self$counts <- bump(counts, "history_trim")
          }
        }
      },
      interrupt = function(e) {
        self$counts <- bump(counts, "interrupted_step")
        try(reconcile_devices())
        try(check_all(interrupted = TRUE))
      },
      error = function(e) {
        fail("step_error", name, ": ", conditionMessage(e))
      }
    )
    dt <- now() - t0
    if (dt > 5 || interrupted) {
      log_event("step", action = name, start = t0, seconds = dt,
        interrupted = interrupted
      )
    }
    cat(sprintf("@@STEP %d %s %.3f %s\n", step_no, name, dt, phase))
    printed <- TRUE
    flush(stdout())
    invisible()
  }

  finish <- function() {
    self$last_action <- "finish"
    tryCatch(
      {
        if (phase == "exact") release()
        for (d in devs) close_device(d)
        left <- dev.list()
        if (length(left)) {
          open_devs <- paste(names(left), collapse = ",")
          fail("finish", "devices left open: ", open_devs)
        }
      },
      error = function(e) fail("finish", conditionMessage(e))
    )
    write_atomic("session.json", json(list(
      steps = step_no, seconds = now() - t_start, failures = failures,
      devices_opened = dev_counter, counts = counts, errors = errors,
      warnings = warns, draw_errors = draw_errors
    )))
    cat("@@DONE failures=", failures, "\n", sep = "")
    flush(stdout())
    invisible()
  }

  self
})
