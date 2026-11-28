test_that("files_changed handles missing files", {
  t1 <- as.POSIXct("2026-01-01 10:00:00", tz = "UTC")
  t2 <- as.POSIXct("2026-01-01 10:00:05", tz = "UTC")
  snap <- function(mtime) {
    data.frame(file = c("a.R", "b.R"), mtime = mtime)
  }
  expect_equal(files_changed(snap(c(t1, NA)), snap(c(t1, NA))), character(0))
  expect_equal(files_changed(snap(c(t1, t1)), snap(c(t1, NA))), "b.R")
  expect_equal(files_changed(snap(c(t1, NA)), snap(c(t1, t1))), "b.R")
  expect_equal(files_changed(snap(c(t1, t1)), snap(c(t2, t1))), "a.R")
  expect_equal(files_changed(snap(c(NA, NA)), snap(c(NA, NA))), character(0))
})

test_that("files_snapshot of a missing file is stable", {
  missing <- file.path(tempdir(), "httpgd-no-such-file.R")
  expect_equal(
    files_changed(files_snapshot(missing), files_snapshot(missing)),
    character(0)
  )
})
