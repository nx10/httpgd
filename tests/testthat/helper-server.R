# On posix all requests must be done from an extra session
# otherwise the main session will deadlock.
fetch_get <- function(...) {
  testthat::skip_if_not_installed("httr")
  if (.Platform$OS.type == "windows") {
    httr::GET(...)
  } else {
    testthat::skip_if_not_installed("future", "1.40.0")
    (function() {
      with(future::plan("multisession"), local = TRUE)
      future::value(future::future({
        httr::GET(...)
      }))
    })()
  }
}
