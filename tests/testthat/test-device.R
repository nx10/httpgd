test_that("Invalid title errors before opening a device", {
  before <- dev.list()
  for (title in list(NULL, NA, NA_character_, c("a", "b"), 1, character(0))) {
    expect_error(hgd(title = title, silent = TRUE), "title")
    expect_identical(dev.list(), before)
    # hgd_title() checks the title before the device
    expect_error(hgd_title(title), "title")
  }
})

test_that("Invalid title from option errors before opening a device", {
  before <- dev.list()
  old <- options(httpgd.title = NA_character_)
  on.exit(options(old))
  expect_error(hgd(silent = TRUE), "title")
  expect_identical(dev.list(), before)
})

test_that("Errors while attaching close the device", {
  before <- dev.list()
  expect_error(hgd(port = "abc", silent = TRUE))
  expect_identical(dev.list(), before)
  expect_error(hgd(host = NA, silent = TRUE))
  expect_identical(dev.list(), before)
})

test_that("hgd_title() gets and sets the title", {
  # CRAN machines must not open ports.
  skip_on_cran()
  hgd(token = FALSE, silent = TRUE, title = "first")
  on.exit(dev.off())
  expect_identical(hgd_title(), "first")
  hgd_title("second")
  expect_identical(hgd_title(), "second")
  expect_identical(hgd_details()$title, "second")
  expect_error(hgd_title(NA), "title")
  expect_identical(hgd_title(), "second")
})

test_that("Non-httpgd devices error instead of crashing", {
  grDevices::pdf(NULL)
  dev <- dev.cur()
  on.exit(dev.off(dev))
  expect_error(hgd_details(), "not a httpgd device")
  expect_error(hgd_title(), "not a httpgd device")
  expect_error(hgd_title("x"), "not a httpgd device")
  expect_error(hgd_url(), "not a httpgd device")
  expect_error(hgd_details(which = as.integer(dev)), "not a httpgd device")
  expect_error(hgd_details(which = 99), "not a httpgd device")
  expect_error(hgd_details(which = NA), "device number")
  expect_no_warning(
    expect_error(hgd_details(which = Inf), "Device Inf is not")
  )
  expect_error(hgd_details(which = 1e12), "Device 1000000000000 is not")
})

test_that("unigd device without httpgd server errors", {
  unigd::ugd()
  dev <- dev.cur()
  on.exit(dev.off(dev))
  expect_error(hgd_details(), "httpgd client")
  expect_error(hgd_title("x"), "httpgd client")
})
