test_that("State status OK", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  res <- fetch_get(hgd_url("state"))
  dev.off()
  expect_equal(httr::status_code(res), 200)
})

test_that("State token check", {
  skip_on_cran()
  skip_if_no_server_deps()
  tok <- "abc123"
  hgd(token = tok, silent = TRUE)
  res_no_token <- fetch_get(
    hgd_url("state", omit_token = TRUE)
  )
  res_wrong_token <- fetch_get(
    hgd_url("state", omit_token = TRUE, token = "xyz321")
  )
  res_correct_token <- fetch_get(
    hgd_url("state", omit_token = TRUE, token = tok)
  )
  dev.off()
  expect_equal(httr::status_code(res_no_token), 401)
  expect_equal(httr::status_code(res_wrong_token), 401)
  expect_equal(httr::status_code(res_correct_token), 200)
})

test_that("live status OK", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  plot.new()
  res <- fetch_get(hgd_url("live"))
  dev.off()
  expect_equal(httr::status_code(res), 200)
})

test_that("Render status OK", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  plot.new()
  res <- fetch_get(hgd_url("plot"))
  dev.off()
  expect_equal(httr::status_code(res), 200)
})

test_that("All renderers OK", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  plot.new()
  vres <- vapply(unigd::ugd_renderers()$id, function(renderer_id) {
    httr::status_code(fetch_get(hgd_url("plot", renderer = renderer_id))) == 200
  }, logical(1))
  dev.off()
  expect_true(all(vres))
})

test_that("Plot identical", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  plot.new()
  res <- fetch_get(hgd_url("plot", renderer = "json"))
  uplt <- unigd::ugd_render(as = "json")
  dev.off()
  expect_equal(httr::content(res, as = "text"), uplt)
})

test_that("Served SVGs import web_fonts first, escaped", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not_installed("xml2")
  url <- "https://fonts.example.com/a.css?\"x\"]]>"
  hgd(
    token = FALSE, silent = TRUE, width = 720, height = 576,
    web_fonts = url
  )
  plot.new()
  text(0.5, 0.5, "a")
  # stored size, and a new size (replayed)
  res <- list(
    fetch_get(hgd_url("plot")),
    fetch_get(hgd_url("plot", width = 300, height = 200))
  )
  dev.off()
  # the second one was replayed, not served at the stored size
  resized <- httr::content(res[[2]], as = "text", encoding = "UTF-8")
  x <- xml2::read_xml(resized)
  expect_equal(as.numeric(xml2::xml_attr(x, "width")), 300)
  expect_equal(as.numeric(xml2::xml_attr(x, "height")), 200)
  expect_null(httr::headers(res[[2]])[["cache-control"]])
  for (r in res) {
    expect_equal(httr::status_code(r), 200)
    x <- xml2::read_xml(httr::content(r, as = "text", encoding = "UTF-8"))
    style <- xml2::xml_text(xml2::xml_find_first(x, "//d1:style"))
    lines <- trimws(strsplit(style, "\n")[[1]])
    lines <- lines[nzchar(lines)]
    expect_equal(
      lines[1],
      "@import url(\"https://fonts.example.com/a.css?\\\"x\\\"]]>\");"
    )
    expect_match(lines[2], "^[.]httpgd line,")
  }
})

test_that("Served SVGs have no web fonts by default", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  plot.new()
  res <- fetch_get(hgd_url("plot"))
  dev.off()
  svg <- httr::content(res, as = "text", encoding = "UTF-8")
  expect_no_match(svg, "@import")
})

test_that("/fonts.css serves the web fonts of the SVGs, looked up once", {
  skip_on_cran()
  skip_if_no_server_deps()
  lookups <- 0
  local_mocked_bindings(
    fonts_as_import = function(family, type) {
      lookups <<- lookups + 1
      paste0("https://fonts.example.com/", family, ".css")
    },
    .package = "unigd"
  )
  tok <- "abc123"
  hgd(token = tok, silent = TRUE, web_fonts = "Roboto")
  plot.new()
  res <- fetch_get(hgd_url("fonts.css"))
  no_token <- fetch_get(hgd_url("fonts.css", omit_token = TRUE))
  svg <- fetch_get(hgd_url("plot"))
  dev.off()
  expect_equal(lookups, 1)
  expect_equal(httr::status_code(res), 200)
  expect_match(httr::headers(res)[["content-type"]], "^text/css")
  css <- httr::content(res, as = "text", encoding = "UTF-8")
  expect_equal(
    trimws(css),
    "@import url(\"https://fonts.example.com/Roboto.css\");"
  )
  svg <- httr::content(svg, as = "text", encoding = "UTF-8")
  expect_true(grepl(css, svg, fixed = TRUE))
  expect_equal(httr::status_code(no_token), 401)
})

test_that("/fonts.css is empty without web fonts", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  res <- fetch_get(hgd_url("fonts.css"))
  dev.off()
  expect_equal(httr::status_code(res), 200)
  expect_equal(httr::content(res, as = "text", encoding = "UTF-8"), "")
})

test_that("Renderer info identical", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not_installed("jsonlite")
  hgd(token = FALSE, silent = TRUE)
  res <- fetch_get(hgd_url("renderers"))
  dev.off()
  df_res <- jsonlite::fromJSON(httr::content(res, as = "text"))$renderers
  df_ugd <- unigd::ugd_renderers()

  # this API should change at some point
  names(df_res)[names(df_res) == "bin"] <- "text"
  df_res$text <- !df_res$text

  sort_df <- function(df, id_col = "id") {
    df[order(df[[id_col]]), order(colnames(df))]
  }
  df_res <- sort_df(df_res)
  df_ugd <- sort_df(df_ugd)

  expect_equal(colnames(df_res), colnames(df_ugd))
  for (cname in colnames(df_res)) {
    expect_equal(df_res[[cname]], df_ugd[[cname]])
  }
})

test_that("Clear plots", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not_installed("jsonlite")
  fetch_json_hgd <- function(...) {
    jsonlite::fromJSON(
      httr::content(
        fetch_get(hgd_url(...)),
        as = "text"
      ),
      simplifyVector = FALSE
    )
  }

  hgd(token = FALSE, silent = TRUE)
  for (i in seq_len(10)) {
    plot(0, main = sprintf("plot_%i", i))
  }

  json_plots <- fetch_json_hgd("plots")

  expect_equal(length(json_plots$plots), 10)
  expect_equal(json_plots$state$hsize, 10)

  fetch_get(hgd_url("clear"))

  json_plots <- fetch_json_hgd("plots")

  expect_equal(length(json_plots$plots), 0)
  expect_equal(json_plots$state$hsize, 0)

  dev.off()
})

test_that("Delete plot", {
  skip_on_cran()
  skip_if_no_server_deps()
  fetch_txt_hgd <- function(...) {
    httr::content(
      fetch_get(hgd_url(...)),
      as = "text"
    )
  }

  hgd(token = FALSE, silent = TRUE)
  for (i in seq_len(10)) {
    plot(0, main = sprintf("plot_%i", i))
  }

  json_p4 <- fetch_txt_hgd("plot", index = 4 - 1, renderer = "json")
  json_p5 <- fetch_txt_hgd("plot", index = 5 - 1, renderer = "json")

  expect_true(grepl("\"str\": \"plot_4\"", json_p4))
  expect_true(grepl("\"str\": \"plot_5\"", json_p5))

  fetch_get(paste0(hgd_url("remove", index = 5 - 1)))

  json_p4 <- fetch_txt_hgd("plot", index = 4 - 1, renderer = "json")
  json_p5 <- fetch_txt_hgd("plot", index = 5 - 1, renderer = "json")

  expect_true(grepl("\"str\": \"plot_4\"", json_p4))
  expect_true(grepl("\"str\": \"plot_6\"", json_p5))

  dev.off()
})

test_that("Delete plot status", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  for (i in seq_len(10)) {
    plot(0, main = sprintf("plot_%i", i))
  }

  expect_equal(httr::status_code(fetch_get(hgd_url("remove", index = 4))), 200)
  expect_equal(httr::status_code(fetch_get(hgd_url("remove", index = 99))), 404)
  # Out-of-range ids must not wrap around to an existing plot.
  d <- hgd_details()
  base <- sprintf("http://%s:%s", d$host, d$port)
  for (bad in c("4294967296", "-1", "x")) {
    expect_equal(httr::status_code(fetch_get(paste0(base, "/remove?id=", bad))), 404)
  }
  for (bad in c("4294967296", "x")) {
    expect_equal(httr::status_code(fetch_get(paste0(base, "/plot?index=", bad))), 404)
  }
  # -1 is the newest plot, as hgd_url(0) requests it.
  expect_equal(httr::status_code(fetch_get(paste0(base, "/plot?index=-1"))), 200)
  expect_equal(unigd::ugd_state()$hsize, 9)

  dev.off()
})

test_that("Plot size and zoom are validated", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  plot.new()
  status <- function(...) httr::status_code(fetch_get(hgd_url("plot", ...)))
  ok <- c(
    status(width = 400, height = 300),
    status(width = 400, height = 300, zoom = 2),
    status(width = 10000, height = 10, zoom = 0.01),
    status(width = 400)
  )
  bad <- c(
    status(width = 400, height = 300, zoom = 0),
    status(width = 400, height = 300, zoom = -1),
    status(width = 400, height = 300, zoom = "Inf"),
    status(width = 400, height = 300, zoom = "NaN"),
    status(width = 400, height = 300, zoom = "abc"),
    status(width = 400, height = 300, zoom = 1000),
    status(width = 0, height = 300),
    status(width = -400, height = 300),
    status(width = 10001, height = 300),
    status(width = 400, height = "1000000000"),
    status(width = "abc", height = 300),
    status(width = 10000, height = 10000)
  )
  dev.off()
  expect_equal(ok, rep(200, length(ok)))
  expect_equal(bad, rep(400, length(bad)))
})

test_that("A plot R can not replay comes at its stored size, uncached", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE, width = 720, height = 576)
  on.exit(dev.off())
  get <- function() {
    res <- fetch_get(hgd_url("plot",
      width = 400, height = 300,
      download = "p.svg"
    ))
    list(
      status = httr::status_code(res),
      cache = httr::headers(res)[["cache-control"]],
      body = httr::content(res, "text", encoding = "UTF-8")
    )
  }
  dev.control("inhibit")
  plot(1:10)
  inhibited <- get()
  dev.control("enable")
  plot(1:10)
  replayed <- get()
  expect_equal(inhibited$status, 200)
  expect_equal(svg_width(inhibited$body), 720)
  expect_equal(inhibited$cache, "no-store")
  expect_equal(replayed$status, 200)
  expect_equal(svg_width(replayed$body), 400)
  expect_null(replayed$cache)
})

test_that("Port in use is an error and the running server keeps working", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  first <- dev.cur()
  port <- hgd_details()$port
  devs <- dev.list()
  expect_error(
    hgd(port = port, token = FALSE, silent = TRUE),
    "Failed to start server"
  )
  devs_after <- dev.list()
  res <- fetch_get(hgd_url("state", which = first))
  dev.off(first)
  expect_equal(devs_after, devs)
  expect_equal(httr::status_code(res), 200)
})

test_that("Invalid host or port is an error", {
  skip_on_cran()
  skip_if_no_server_deps()
  devs <- dev.list()
  expect_error(hgd(host = "not-an-address", silent = TRUE), "invalid host")
  expect_error(hgd(port = 70000, silent = TRUE), "Invalid port")
  expect_equal(dev.list(), devs)
})

test_that("Device can be closed right after opening", {
  skip_on_cran()
  skip_if_no_server_deps()
  devs <- dev.list()
  for (i in seq_len(20)) {
    hgd(silent = TRUE)
    dev.off()
  }
  expect_equal(dev.list(), devs)
})

test_that("Closing the device with a request in flight does not hang", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  plot(1:10)
  # Another process clears the plots in a loop; each request needs the R
  # thread.
  bg <- start_r_background(c(
    "options(timeout = 2)",
    sprintf("u <- %s", deparse(hgd_url("clear"))),
    "repeat {",
    "  try(suppressWarnings(readLines(url(u), warn = FALSE)), silent = TRUE)",
    "}"
  ))
  on.exit(stop_r_background(bg))
  expect_false(is.na(r_background_pid(bg)))
  Sys.sleep(1)
  # Keep the R thread busy without serving events so a request waits for it.
  m <- matrix(stats::runif(1e6), 1000)
  invisible(crossprod(m))
  dev.off()
  # R is still usable and later devices work.
  hgd(token = FALSE, silent = TRUE)
  res <- fetch_get(hgd_url("state"))
  dev.off()
  expect_equal(httr::status_code(res), 200)
})

test_that("Closing one of two devices keeps the other working", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  first <- dev.cur()
  hgd(token = FALSE, silent = TRUE)
  # The last server to start used to own the global log handler.
  dev.off()
  status <- vapply(seq_len(5), function(i) {
    httr::status_code(fetch_get(hgd_url("state", which = first)))
  }, numeric(1))
  dev.off(first)
  expect_equal(status, rep(200, 5))
})

test_that("Server version matches the package version", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not_installed("jsonlite")
  hgd(token = FALSE, silent = TRUE)
  res <- fetch_get(hgd_url("info"))
  dev.off()
  info <- jsonlite::fromJSON(httr::content(res, as = "text"))
  # Update src/httpgd_version.h together with DESCRIPTION.
  expect_equal(
    info$version,
    paste("httpgd", utils::packageVersion("httpgd"))
  )
})

test_that("Requests while hgd() starts get 200 or 503", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not_installed("curl")
  hgd(token = FALSE, silent = TRUE)
  port <- hgd_details()$port
  dev.off()
  out <- tempfile()
  bg <- start_r_background(c(
    sprintf("u <- 'http://127.0.0.1:%d/state'", port),
    sprintf("out <- %s", deparse(out)),
    "repeat {",
    "  h <- curl::new_handle(timeout = 1, connecttimeout = 1)",
    "  s <- tryCatch(curl::curl_fetch_memory(u, handle = h)$status_code,",
    "    error = function(e) NA_integer_)",
    "  if (!is.na(s)) cat(s, file = out, append = TRUE, fill = TRUE)",
    "}"
  ))
  on.exit(stop_r_background(bg))
  expect_false(is.na(r_background_pid(bg)))
  for (i in seq_len(5)) {
    hgd(port = port, token = FALSE, silent = TRUE)
    Sys.sleep(0.2)
    dev.off()
  }
  hgd(port = port, token = FALSE, silent = TRUE)
  # Wait for some answers from the last server.
  end <- Sys.time() + 10
  while (!file.exists(out) && Sys.time() < end) Sys.sleep(0.1)
  Sys.sleep(0.5)
  dev.off()
  stop_r_background(bg)
  status <- if (file.exists(out)) scan(out, quiet = TRUE) else numeric()
  expect_true(length(status) > 0)
  expect_true(all(status %in% c(200, 503)))
})

test_that("Port can be reused right after closing with clients connected", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  port <- hgd_details()$port
  ws <- ws_open(port)
  keep_alive <- raw_connect(port)
  writeBin(charToRaw(raw_request(
    "/state", sprintf("Host: 127.0.0.1:%d", port)
  )), keep_alive)
  first_line <- readLines(keep_alive, n = 1, warn = FALSE)
  dev.off()
  reopened <- tryCatch(
    {
      hgd(port = port, token = FALSE, silent = TRUE)
      TRUE
    },
    error = function(e) conditionMessage(e)
  )
  if (isTRUE(reopened)) dev.off()
  close(ws)
  close(keep_alive)
  expect_match(first_line, " 200 ")
  expect_true(isTRUE(reopened), info = reopened)
})

test_that("hgd_attach() can be retried after a failed start", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  busy <- dev.cur()
  port <- hgd_details()$port
  unigd::ugd()
  dev <- dev.cur()
  expect_error(
    hgd_attach(which = dev, port = port, silent = TRUE),
    "Failed to start server"
  )
  expect_true(hgd_attach(which = dev, token = FALSE, silent = TRUE))
  elapsed <- system.time(details <- hgd_details(dev))[["elapsed"]]
  res <- fetch_get(hgd_url("state", which = dev))
  dev.off(dev)
  dev.off(busy)
  expect_true(details$port > 0)
  expect_lt(elapsed, 1)
  expect_equal(httr::status_code(res), 200)
})

test_that("hgd_attach() on an attached device opens no second server", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  port <- hgd_details()$port
  expect_false(hgd_attach(which = dev.cur(), token = FALSE, silent = TRUE))
  same_port <- hgd_details()$port
  res <- fetch_get(hgd_url("state"))
  dev.off()
  expect_equal(same_port, port)
  expect_equal(httr::status_code(res), 200)
})
