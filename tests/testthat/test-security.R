test_that("Token R seed independence", {
  set.seed(1234)
  a <- hgd_generate_token(8)
  set.seed(1234)
  b <- hgd_generate_token(8)
  expect_false(isTRUE(all.equal(a, b)))
})

test_that("WebSocket requires the token, also under a path prefix", {
  skip_on_cran()
  skip_if_no_server_deps()
  tok <- "abc123"
  hgd(token = tok, silent = TRUE)
  on.exit(dev.off())
  port <- hgd_details()$port
  query <- paste0("?token=", tok)
  expect_refused <- function(...) {
    con <- ws_open(port, ...)
    if (!is.null(con)) close(con)
    expect_null(con, info = paste(...))
  }
  expect_equal(hgd_details()$token, tok)
  for (path in c("/", "/absproxy/8888/", "/x/y/", "/httpgd/")) {
    expect_refused(path = path)
    expect_refused("?token=xyz321", path = path)
    for (con in list(
      ws_open(port, query, path = path),
      ws_open(port, headers = paste0("X-HTTPGD-TOKEN: ", tok), path = path)
    )) {
      expect_false(is.null(con), info = path)
      if (!is.null(con)) close(con)
    }
  }
  # A route is not a prefix.
  expect_refused(query, path = "/live/")
  # Clients under a prefix get the notifications.
  con <- ws_open(port, query, path = "/absproxy/8888/", timeout = 2)
  expect_false(is.null(con))
  on.exit(if (!is.null(con)) close(con), add = TRUE, after = FALSE)
  plot(1:10)
  expect_match(ws_read_text(con), "\"upid\"", fixed = TRUE)
})

test_that("WebSocket without token when the token is off", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  con <- ws_open(hgd_details()$port)
  dev.off()
  expect_false(is.null(con))
  close(con)
})

test_that("WebSocket messages are not relayed to other clients", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  port <- hgd_details()$port
  sender <- ws_open(port)
  receiver <- ws_open(port, timeout = 2)
  ws_send_text(sender, "{\"upid\": 1, \"title\": \"forged\"}")
  Sys.sleep(0.5)
  plot(1:10)
  first <- ws_read_text(receiver)
  dev.off()
  close(sender)
  close(receiver)
  expect_false(is.null(first))
  expect_false(grepl("forged", first, fixed = TRUE))
  expect_true(grepl("\"upid\"", first, fixed = TRUE))
})

test_that("Static files are served, also under a path prefix", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  port <- hgd_details()$port
  paths <- c(
    "/bundle.js", "/index.css", "/favicon.ico",
    "/x/y/bundle.js", "/x/y/index.css", "/absproxy/8888/favicon.ico"
  )
  status <- vapply(
    paths,
    function(p) raw_http_get(port, p)$status, integer(1)
  )
  dev.off()
  expect_equal(unname(status), rep(200L, length(paths)))
})

test_that("Static route does not leave the www directory", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(silent = TRUE)
  port <- hgd_details()$port
  paths <- c(
    "/..\\DESCRIPTION",
    "/..\\..\\httpgd\\DESCRIPTION",
    "/..%5cDESCRIPTION",
    "/..%2fDESCRIPTION",
    "/..",
    "/.%2e/DESCRIPTION",
    "/C:DESCRIPTION",
    # under a path prefix
    "/x/../DESCRIPTION",
    "/x/y/../../DESCRIPTION",
    "/x/y/..\\DESCRIPTION",
    "/x/y/..\\..\\httpgd\\DESCRIPTION",
    "/x/y/..%5cDESCRIPTION",
    "/x/y/..%2fDESCRIPTION",
    "/x/y/..",
    "/x/y/.%2e/DESCRIPTION",
    "/x/y/C:DESCRIPTION",
    "/x/..%2f../DESCRIPTION"
  )
  res <- lapply(paths, function(p) raw_http_get(port, p))
  dev.off()
  for (i in seq_along(paths)) {
    expect_true(res[[i]]$status %in% c(400L, 404L), info = paths[[i]])
    found <- any(grepl("^Package: httpgd", res[[i]]$lines))
    expect_false(found, info = paths[[i]])
  }
})

test_that("No static route outside the www directory", {
  skip_on_cran()
  skip_if_no_server_deps()
  td <- tempfile()
  dir.create(file.path(td, "static"), recursive = TRUE)
  writeLines("not public", file.path(td, "static", "file.txt"))
  old_wd <- setwd(td)
  on.exit(setwd(old_wd))
  hgd(token = FALSE, silent = TRUE)
  res <- raw_http_get(hgd_details()$port, "/static/file.txt")
  dev.off()
  expect_equal(res$status, 404L)
  expect_false(any(grepl("not public", res$lines)))
})

test_that("No CORS headers unless cors = TRUE", {
  skip_on_cran()
  skip_if_no_server_deps()
  origin <- httr::add_headers(Origin = "http://example.com")
  hgd(token = FALSE, cors = FALSE, silent = TRUE)
  res_off <- fetch_get(hgd_url("state"), origin)
  dev.off()
  hgd(token = FALSE, cors = TRUE, silent = TRUE)
  res_on <- fetch_get(hgd_url("state"), origin)
  dev.off()
  expect_equal(httr::status_code(res_off), 200)
  expect_false(any(grepl("^access-control-", names(httr::headers(res_off)))))
  expect_equal(httr::headers(res_on)[["access-control-allow-origin"]], "*")
  expect_equal(
    httr::headers(res_on)[["access-control-allow-headers"]],
    "X-HTTPGD-TOKEN, *"
  )
  # scripts on other origins can read which renderer auto chose
  expect_equal(
    httr::headers(res_on)[["access-control-expose-headers"]],
    "X-Httpgd-Renderer"
  )
})

test_that("Generated tokens are alphanumeric and distinct", {
  toks <- vapply(1:50, function(i) hgd_generate_token(16), character(1))
  expect_true(all(grepl("^[A-Za-z0-9]{16}$", toks)))
  expect_equal(length(unique(toks)), length(toks))
  expect_equal(hgd_generate_token(0), "")
  # The default token of hgd() has 16 characters.
  skip_on_cran()
  hgd(silent = TRUE)
  tok <- hgd_details()$token
  dev.off()
  expect_match(tok, "^[A-Za-z0-9]{16}$")
})

test_that("Download file name is sanitized", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  plot.new()
  disposition <- function(name) {
    res <- fetch_get(hgd_url("plot", download = name))
    list(
      status = httr::status_code(res),
      value = httr::headers(res)[["content-disposition"]],
      injected = httr::headers(res)[["x-injected"]]
    )
  }
  injected <- disposition("a\r\nX-Injected: 1\".svg")
  separators <- disposition("../dir\\plot.svg")
  unicode <- disposition(paste0("pl", intToUtf8(246), "t.svg"))
  dev.off()
  expect_equal(injected$status, 200)
  expect_null(injected$injected)
  expect_equal(injected$value, "attachment; filename=\"aX-Injected_ 1_.svg\"")
  expect_equal(separators$value, "attachment; filename=\".._dir_plot.svg\"")
  expect_equal(
    unicode$value,
    "attachment; filename=\"pl_t.svg\"; filename*=UTF-8''pl%C3%B6t.svg"
  )
})
