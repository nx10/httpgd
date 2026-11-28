test_that("Invalid title errors before opening a device", {
  before <- dev.list()
  for (title in list(NULL, NA, NA_character_, c("a", "b"), 1, character(0))) {
    expect_error(hgd(title = title, silent = TRUE), "title")
    expect_identical(dev.list(), before)
  }
})

test_that("Invalid title from option errors before opening a device", {
  before <- dev.list()
  old <- options(httpgd.title = NA_character_)
  on.exit(options(old))
  expect_error(hgd(silent = TRUE), "title")
  expect_identical(dev.list(), before)
})

test_that("hgd_title() gets, sets and validates", {
  hgd(token = FALSE, silent = TRUE, title = "first")
  on.exit(dev.off())
  expect_identical(hgd_title(), "first")
  hgd_title("second")
  expect_identical(hgd_title(), "second")
  expect_identical(hgd_details()$title, "second")
  for (title in list(NULL, NA, NA_character_, c("a", "b"), 1, character(0))) {
    expect_error(hgd_title(title), "title")
  }
  expect_identical(hgd_title(), "second")
})
