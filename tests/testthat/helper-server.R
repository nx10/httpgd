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
