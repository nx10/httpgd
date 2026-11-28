test_that("Plot endpoints resolve to the plot route", {
  expect_equal(resolve_endpoint("live"), list(path = "live", query = list()))
  expect_equal(resolve_endpoint(0), list(path = "plot", query = list()))
  expect_equal(
    resolve_endpoint(3),
    list(path = "plot", query = list(index = "2"))
  )
  expect_equal(
    resolve_endpoint(1e6),
    list(path = "plot", query = list(index = "999999"))
  )
  pid <- structure(list(id = 7L), class = "unigd_pid")
  expect_equal(
    resolve_endpoint(pid),
    list(path = "plot", query = list(id = "7"))
  )
  expect_error(resolve_endpoint(-1))
  expect_error(resolve_endpoint(1.5))
  expect_error(resolve_endpoint(c(1, 2)))
  expect_error(resolve_endpoint(NA_real_))
  expect_error(resolve_endpoint(Inf))
  expect_error(resolve_endpoint(2^32 + 1))
  expect_error(resolve_endpoint(NA_character_))
  expect_error(resolve_endpoint(c("live", "plot")))
  expect_error(resolve_endpoint(TRUE))
  expect_error(resolve_endpoint(list()))
  expect_error(resolve_endpoint(list(pid, pid)))
})

test_that("hgd_url builds plot URLs", {
  skip_on_cran()
  hgd(token = "tok123", silent = TRUE)
  plot(1)
  pid <- unigd::ugd_id()
  url_index <- hgd_url(2, width = 800)
  url_last <- hgd_url(0)
  url_id <- hgd_url(pid, height = 600, omit_token = TRUE)
  url_override <- hgd_url(2, index = 0)
  dev.off()
  expect_true(endsWith(url_index, "/plot?index=1&width=800&token=tok123"))
  expect_true(endsWith(url_last, "/plot?token=tok123"))
  expect_true(endsWith(url_id, paste0("/plot?id=", pid$id, "&height=600")))
  expect_true(endsWith(url_override, "/plot?index=0&token=tok123"))
})

test_that("Plot index and ID URLs serve the plot", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  plot(0, main = "plot_1")
  plot(0, main = "plot_2")
  first_json <- unigd::ugd_render(page = 1, as = "json")
  last_json <- unigd::ugd_render(as = "json")
  res_index <- fetch_get(hgd_url(1, renderer = "json"))
  res_id <- fetch_get(hgd_url(unigd::ugd_id(1), renderer = "json"))
  res_last <- fetch_get(hgd_url(0, renderer = "json"))
  res_svg <- fetch_get(hgd_url(2))
  dev.off()
  expect_equal(httr::content(res_index, as = "text"), first_json)
  expect_equal(httr::content(res_id, as = "text"), first_json)
  expect_equal(httr::content(res_last, as = "text"), last_json)
  expect_equal(httr::status_code(res_svg), 200)
  expect_match(httr::headers(res_svg)[["content-type"]], "svg", fixed = TRUE)
})

test_that("Unmatched plot index or ID is not found", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  plot(0, main = "plot_1")
  plot(0, main = "plot_2")
  status <- function(...) httr::status_code(fetch_get(hgd_url(...)))
  st_last <- status("plot")
  st_index <- status(5)
  st_id <- status("plot", id = 99999)
  st_bad <- status("plot", index = "abc")
  st_remove <- status("remove", index = 4)
  st_remove_id <- status("remove", id = 99999)
  n_plots <- unigd::ugd_state()$hsize
  dev.off()
  expect_equal(st_last, 200)
  expect_equal(st_index, 404)
  expect_equal(st_id, 404)
  expect_equal(st_bad, 404)
  expect_equal(st_remove, 404)
  expect_equal(st_remove_id, 404)
  expect_equal(n_plots, 2)
})

test_that("hgd_url explicit adds the hgd parameter (#253)", {
  skip_on_cran()
  hgd(token = "tok123", silent = TRUE)
  port <- hgd_details()$port
  url_explicit <- hgd_url(explicit = TRUE)
  url_host <- hgd_url(explicit = TRUE, host = "example.com", port = 99)
  url_plain <- hgd_url()
  dev.off()
  expect_equal(
    url_explicit,
    sprintf(
      "http://127.0.0.1:%s/live?hgd=127.0.0.1%%3A%s&token=tok123",
      port,
      port
    )
  )
  expect_equal(
    url_host,
    "http://example.com:99/live?hgd=example.com%3A99&token=tok123"
  )
  expect_false(grepl("hgd=", url_plain, fixed = TRUE))
})

test_that("hgd_url accepts a base URL as host", {
  skip_on_cran()
  hgd(token = "tok123", silent = TRUE)
  url_proxy <- hgd_url(host = "https://example.com/proxy/8888/")
  url_proxy_explicit <- hgd_url(
    host = "https://example.com/proxy/8888",
    explicit = TRUE,
    omit_token = TRUE
  )
  url_plot <- hgd_url(0, host = "http://example.com/p/abc")
  dev.off()
  expect_equal(url_proxy, "https://example.com/proxy/8888/live?token=tok123")
  expect_equal(
    url_proxy_explicit,
    paste0(
      "https://example.com/proxy/8888/live?hgd=",
      utils::URLencode("https://example.com/proxy/8888", reserved = TRUE)
    )
  )
  expect_equal(url_plot, "http://example.com/p/abc/plot?token=tok123")
})

test_that("hgd_url explicit keeps a user-supplied hgd parameter", {
  skip_on_cran()
  hgd(token = FALSE, silent = TRUE)
  url <- hgd_url(explicit = TRUE, hgd = "example.com:1")
  dev.off()
  expect_true(endsWith(url, "/live?hgd=example.com%3A1"))
})
