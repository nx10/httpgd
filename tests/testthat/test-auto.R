# renderer=auto: SVG or PNG per plot by what it draws and the device pixels
# (src/httpgd_auto.h). Plots of only points count one element per point.

points_plot <- function(n) {
  plot.new()
  points(runif(n), runif(n))
  unigd::ugd_id()$id
}

is_png <- function(body) {
  magic <- c(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
  identical(body[1:8], as.raw(magic))
}

has_png_renderer <- function() "png" %in% unigd::ugd_renderers()$id

test_that("auto serves small plots as SVG and large ones as PNG", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not(has_png_renderer())
  # 500 x 400 at zoom 1: PNG from 2000 + 2000 * 0.2 = 2400 elements
  hgd(token = FALSE, silent = TRUE, width = 500, height = 400)
  on.exit(dev.off())
  small <- points_plot(100)
  large <- points_plot(5000)
  res_small <- fetch_auto(id = small)
  res_large <- fetch_auto(id = large)
  # the stored size counts, as requested sizes do
  res_sized <- fetch_auto(id = large, width = 500, height = 400)
  expect_equal(res_small$status, 200)
  expect_equal(res_small$renderer, "svg")
  expect_match(res_small$type, "^image/svg\\+xml")
  expect_match(rawToChar(res_small$body), "<svg", fixed = TRUE)
  for (r in list(res_large, res_sized)) {
    expect_equal(r$status, 200)
    expect_equal(r$renderer, "png")
    expect_equal(r$type, "image/png")
    expect_true(is_png(r$body))
  }
})

test_that("auto serves portable SVG with inline=true", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not(has_png_renderer())
  hgd(token = FALSE, silent = TRUE, width = 500, height = 400)
  on.exit(dev.off())
  small <- points_plot(100)
  large <- points_plot(5000)
  res_small <- fetch_auto(id = small, inline = "true")
  res_large <- fetch_auto(id = large, inline = "true")
  expect_equal(res_small$renderer, "svgp")
  expect_match(res_small$type, "^image/svg\\+xml")
  expect_equal(res_large$renderer, "png")
})

test_that("the threshold grows with the device pixels", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not(has_png_renderer())
  hgd(token = FALSE, silent = TRUE, width = 500, height = 400)
  on.exit(dev.off())
  # 3000 elements: PNG below 0.5 Mpx (2000 + 2000 * 0.5 = 3000)
  a <- points_plot(3000)
  b <- points_plot(3000)
  # 1000 x 800 at zoom 2 (the stored size at a devicePixelRatio of 2) is
  # 0.8 Mpx: PNG from 3600 elements
  res_a <- fetch_auto(id = a, width = 1000, height = 800, zoom = 2)
  expect_equal(res_a$renderer, "svg")
  expect_equal(fetch_auto(id = b, width = 500, height = 400)$renderer, "png")
})

test_that("auto keeps the last choice per plot and size", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not(has_png_renderer())
  hgd(token = FALSE, silent = TRUE, width = 500, height = 400)
  on.exit(dev.off())
  # 1600 x 1200 = 1.92 Mpx: PNG from 5840 elements, SVG again below 2920.
  a <- points_plot(3000)
  b <- points_plot(3000)
  big <- list(width = 1600, height = 1200)
  # at the stored size, 500 x 400 for now
  expect_equal(fetch_auto(id = a)$renderer, "png")
  # other sizes do not change the choice at a size
  expect_equal(do.call(fetch_auto, c(list(id = a), big))$renderer, "svg")
  expect_equal(fetch_auto(id = a, width = 500, height = 400)$renderer, "png")
  expect_equal(do.call(fetch_auto, c(list(id = a), big))$renderer, "svg")
  # The stored size changes as the plot is rendered at other sizes; there a
  # plot that was PNG stays PNG in the hysteresis band, one that was not
  # stays SVG.
  for (id in c(a, b)) {
    fetch_get(do.call(hgd_url, c(list("plot", id = id, renderer = "svg"), big)))
  }
  expect_equal(fetch_auto(id = a)$renderer, "png")
  expect_equal(fetch_auto(id = b)$renderer, "svg")
})

test_that("a plot R draws on switches to PNG once it is large", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not(has_png_renderer())
  hgd(token = FALSE, silent = TRUE, width = 500, height = 400)
  on.exit(dev.off())
  plot.new()
  points(runif(1000), runif(1000))
  first <- fetch_auto()
  points(runif(2000), runif(2000))
  second <- fetch_auto()
  expect_equal(first$renderer, "svg")
  expect_equal(second$renderer, "png")
})

test_that("auto is not a renderer; explicit renderers are kept", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not_installed("jsonlite")
  hgd(token = FALSE, silent = TRUE, width = 500, height = 400)
  on.exit(dev.off())
  points_plot(5000)
  ids <- jsonlite::fromJSON(
    httr::content(fetch_get(hgd_url("renderers")), as = "text")
  )$renderers$id
  res <- fetch_get(hgd_url("plot", renderer = "svg"))
  expect_false("auto" %in% ids)
  expect_equal(httr::headers(res)[["x-httpgd-renderer"]], "svg")
  expect_match(httr::headers(res)[["content-type"]], "^image/svg\\+xml")
})

test_that("auto without plots is not found", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  on.exit(dev.off())
  expect_equal(fetch_auto()$status, 404)
})
