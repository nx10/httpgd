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
  # 100 and 5000 points are far below and far above the threshold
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

test_that("a plot shown as PNG stays PNG a bit below the threshold", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not(has_png_renderer())
  hgd(token = FALSE, silent = TRUE, width = 400, height = 300)
  on.exit(dev.off())
  a <- points_plot(4000)
  b <- points_plot(4000)
  # far above the threshold at the stored size
  expect_equal(fetch_auto(id = a)$renderer, "png")
  # Rendering at a size with about 16 times the pixels makes that the stored
  # size. There the threshold is above 4000, so b is SVG, but a stays PNG.
  big <- list(width = 1600, height = 1200)
  for (id in c(a, b)) {
    fetch_get(do.call(hgd_url, c(list("plot", id = id, renderer = "svg"), big)))
  }
  expect_equal(fetch_auto(id = b)$renderer, "svg")
  expect_equal(fetch_auto(id = a)$renderer, "png")
})

test_that("auto counts device pixels and keeps a choice per size", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not(has_png_renderer())
  # Requests at the stored size need no replay.
  hgd(token = FALSE, silent = TRUE, width = 1600, height = 1200)
  on.exit(dev.off())
  # Same CSS size: zoom 2 has four times the device pixels, which puts 9500
  # points from far above the threshold to far below it.
  p <- points_plot(9500)
  expect_equal(fetch_auto(id = p, width = 1600, height = 1200)$renderer, "png")
  zoomed <- fetch_auto(id = p, width = 3200, height = 2400, zoom = 2)
  expect_equal(zoomed$renderer, "svg")
  # 4000 points are PNG as a 200 x 150 thumbnail and SVG at 1600 x 1200 (in
  # the hysteresis band): the thumbnail's choice must not carry over.
  q <- points_plot(4000)
  expect_equal(fetch_auto(id = q, width = 200, height = 150)$renderer, "png")
  expect_equal(fetch_auto(id = q, width = 1600, height = 1200)$renderer, "svg")
})

test_that("a plot R draws on switches to PNG once it is large", {
  skip_on_cran()
  skip_if_no_server_deps()
  skip_if_not(has_png_renderer())
  hgd(token = FALSE, silent = TRUE, width = 500, height = 400)
  on.exit(dev.off())
  plot.new()
  points(runif(100), runif(100))
  first <- fetch_auto()
  points(runif(4900), runif(4900))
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
