# On posix all requests must be done from an extra session
# otherwise the main session will deadlock.
fetch_get <- function(...) {
  if (.Platform$OS.type == "windows") {
    httr::GET(...)
  } else {
    (function() {
      with(future::plan("multisession"), local = TRUE)
      future::value(future::future({
        httr::GET(...)
      }))
    })()
  }
}

# Call before hgd() so a skip cannot leave a device open.
skip_if_no_server_deps <- function() {
  testthat::skip_if_not_installed("httr")
  if (.Platform$OS.type != "windows") {
    testthat::skip_if_not_installed("future", "1.40.0")
  }
}
