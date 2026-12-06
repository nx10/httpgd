# Reverse proxies that keep their path prefix (code-server /absproxy/<port>/,
# jupyter-server-proxy /proxy/absolute/<port>/) forward it to httpgd.

test_that("API routes work under a path prefix", {
  skip_on_cran()
  skip_if_no_server_deps()
  tok <- "abc123"
  hgd(token = tok, silent = TRUE)
  plot(1:10)
  port <- hgd_details()$port
  base <- sprintf("http://127.0.0.1:%d/x/y", port)
  eps <- c("live", "state", "plots", "plot", "renderers", "info", "fonts.css")
  status <- vapply(
    eps,
    function(ep) httr::status_code(fetch_get(hgd_url(ep, host = base))),
    numeric(1)
  )
  no_token <- fetch_get(hgd_url("state", host = base, omit_token = TRUE))
  plots_prefixed <- fetch_get(hgd_url("plots", host = base))
  plots <- fetch_get(hgd_url("plots"))
  svg_prefixed <- fetch_get(hgd_url(1, host = base, renderer = "json"))
  svg <- fetch_get(hgd_url(1, renderer = "json"))
  abs <- fetch_get(hgd_url(
    "state",
    host = sprintf("http://127.0.0.1:%d/absproxy/%d", port, port)
  ))
  one <- fetch_get(hgd_url(
    "live",
    host = sprintf("http://127.0.0.1:%d/httpgd", port)
  ))
  dev.off()
  expect_equal(unname(status), rep(200, length(eps)))
  expect_equal(httr::status_code(no_token), 401)
  expect_equal(
    httr::content(plots_prefixed, as = "text"),
    httr::content(plots, as = "text")
  )
  expect_equal(
    httr::content(svg_prefixed, as = "text"),
    httr::content(svg, as = "text")
  )
  expect_equal(httr::status_code(abs), 200)
  expect_equal(httr::status_code(one), 200)
})

test_that("Remove and clear work under a path prefix", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  plot(1)
  plot(2)
  plot(3)
  base <- sprintf("http://127.0.0.1:%d/proxy/absolute/1", hgd_details()$port)
  removed <- fetch_get(hgd_url("remove", host = base, index = 0))
  hsize_removed <- unigd::ugd_state()$hsize
  cleared <- fetch_get(hgd_url("clear", host = base))
  hsize_cleared <- unigd::ugd_state()$hsize
  dev.off()
  expect_equal(httr::status_code(removed), 200)
  expect_equal(hsize_removed, 2)
  expect_equal(httr::status_code(cleared), 200)
  expect_equal(hsize_cleared, 0)
})

test_that("Unknown paths under a prefix are 404", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  port <- hgd_details()$port
  paths <- c(
    "/x/y/nope", "/x/y/plotsx", "/x/y", "/x/live/extra", "/x/y/.hidden",
    "/x/y/a%20b", "/x/y/", "/live/", "/plots/x", "/x/live/plots",
    "/bundle.js/plots", "/a/index.html/state"
  )
  status <- vapply(
    paths,
    function(p) raw_http_get(port, p)$status, integer(1)
  )
  dev.off()
  expect_equal(unname(status), rep(404L, length(paths)))
})

test_that("A request line split across reads is routed as a whole", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = "abc123", silent = TRUE)
  port <- hgd_details()$port
  # Splits inside a %XX escape and right before the query.
  chunks <- c(
    "GET /x/a%7", "3/sta", "te", "?token=abc123",
    sprintf(
      " HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nConnection: close\r\n\r\n", port
    )
  )
  con <- raw_connect(port)
  for (chunk in chunks) {
    writeBin(charToRaw(chunk), con)
    flush(con)
    Sys.sleep(0.1)
  }
  lines <- readLines(con, warn = FALSE)
  close(con)
  dev.off()
  expect_match(lines[1], "^HTTP/1\\.1 200")
  expect_true(any(grepl("\"upid\"", lines, fixed = TRUE)))
})
