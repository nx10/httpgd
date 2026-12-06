test_that("User defined token", {
  skip_on_cran()
  testtok <- "123abc"
  hgd(token = testtok, silent = TRUE)
  hs <- hgd_details()
  dev.off()
  expect_equal(hs$token, testtok)
})

test_that("Token R seed independence", {
  set.seed(1234)
  a <- hgd_generate_token(8)
  set.seed(1234)
  b <- hgd_generate_token(8)
  expect_false(isTRUE(all.equal(a, b)))
})

test_that("WebSocket requires the token", {
  skip_on_cran()
  skip_if_no_server_deps()
  tok <- "abc123"
  hgd(token = tok, silent = TRUE)
  port <- hgd_details()$port
  no_token <- ws_open(port)
  wrong_token <- ws_open(port, "?token=xyz321")
  query_token <- ws_open(port, paste0("?token=", tok))
  header_token <- ws_open(port, headers = paste0("X-HTTPGD-TOKEN: ", tok))
  dev.off()
  expect_null(no_token)
  expect_null(wrong_token)
  expect_false(is.null(query_token))
  expect_false(is.null(header_token))
  close(query_token)
  close(header_token)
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

test_that("Static files are served", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  port <- hgd_details()$port
  status <- vapply(
    c("/bundle.js", "/index.css", "/favicon.ico"),
    function(p) raw_http_get(port, p)$status, integer(1)
  )
  dev.off()
  expect_equal(unname(status), c(200L, 200L, 200L))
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
    "/C:DESCRIPTION"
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

test_that("CORS preflight allows the token header", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(cors = TRUE, silent = TRUE)
  port <- hgd_details()$port
  preflight <- c(
    "Origin: http://example.com",
    "Access-Control-Request-Method: GET",
    "Access-Control-Request-Headers: x-httpgd-token"
  )
  res <- raw_http_get(port, "/state", preflight, method = "OPTIONS")
  res_prefix <- raw_http_get(port, "/x/y/state", preflight, method = "OPTIONS")
  dev.off()
  for (r in list(res, res_prefix)) {
    lines <- sub("\r$", "", r$lines)
    expect_true(r$status %in% c(200L, 204L))
    expect_true("Access-Control-Allow-Origin: *" %in% lines)
    expect_true("Access-Control-Allow-Headers: X-HTTPGD-TOKEN, *" %in% lines)
  }
})

test_that("Generated tokens are alphanumeric and distinct", {
  toks <- vapply(1:50, function(i) hgd_generate_token(16), character(1))
  expect_true(all(grepl("^[A-Za-z0-9]{16}$", toks)))
  expect_equal(length(unique(toks)), length(toks))
  expect_equal(hgd_generate_token(0), "")
})

test_that("Default token has 16 characters", {
  skip_on_cran()
  skip_if_no_server_deps()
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
