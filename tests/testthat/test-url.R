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
})

test_that("hgd_url builds plot URLs", {
  skip_on_cran()
  hgd(token = "tok123", silent = TRUE)
  plot(1)
  pid <- unigd::ugd_id()
  url_index <- hgd_url(2, width = 800)
  url_last <- hgd_url(0)
  url_id <- hgd_url(pid, height = 600, omit_token = TRUE)
  dev.off()
  expect_true(endsWith(url_index, "/plot?index=1&width=800&token=tok123"))
  expect_true(endsWith(url_last, "/plot?token=tok123"))
  expect_true(endsWith(url_id, paste0("/plot?id=", pid$id, "&height=600")))
})

test_that("Plot index and ID URLs serve the plot", {
  skip_on_cran()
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
