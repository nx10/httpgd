# Compute the desired state of the CRAN check tracking issue.
#
# Usage: Rscript cran-status.R <out_dir> [previous_body_file]
#
# previous_body_file is the body of the currently open tracking issue, if any.
# Writes to <out_dir>:
#   action      skip | none | create | update | comment | close
#   title       issue title
#   body.md     issue body (when action is create, update, comment or close)
#   comment.md  comment to post (when action is comment or close)
#
# skip means CRAN data could not be fetched; nothing should be touched.

args <- commandArgs(trailingOnly = TRUE)
if (length(args) < 1) stop("usage: cran-status.R <out_dir> [previous_body_file]")
out_dir <- args[[1]]
prev_file <- if (length(args) >= 2 && nzchar(args[[2]])) args[[2]] else NA
dir.create(out_dir, showWarnings = FALSE, recursive = TRUE)

pkg <- unname(read.dcf("DESCRIPTION", fields = "Package")[1, 1])
title <- sprintf("CRAN check status: %s", pkg)
writeLines(title, file.path(out_dir, "title"))

# Fetch from the CRAN master so results are fresh.
if (!nzchar(Sys.getenv("R_CRAN_WEB"))) Sys.setenv(R_CRAN_WEB = "https://cran.r-project.org")
options(timeout = max(300, getOption("timeout")))

write_out <- function(name, text) writeLines(text, file.path(out_dir, name), useBytes = TRUE)

finish <- function(action) {
  write_out("action", action)
  message("action: ", action)
  quit(save = "no", status = 0)
}

# Retry, then give up quietly: an unreachable CRAN must never open an issue.
fetch <- function(what, f, min_rows) {
  waits <- c(15, 60, 0)
  for (i in seq_along(waits)) {
    res <- tryCatch(f(), error = function(e) e)
    if (!inherits(res, "error") && NROW(res) >= min_rows) return(res)
    msg <- if (inherits(res, "error")) conditionMessage(res) else sprintf("only %d rows", NROW(res))
    message(sprintf("fetching %s failed (attempt %d): %s", what, i, msg))
    if (waits[[i]] > 0) Sys.sleep(waits[[i]])
  }
  message(sprintf("CRAN unreachable (%s), skipping this run", what))
  finish("skip")
}

results <- fetch("check results", tools::CRAN_check_results, 1000)
details <- fetch("check details", tools::CRAN_check_details, 1000)
issues <- fetch("check issues", tools::CRAN_check_issues, 1)
db <- fetch("package db", tools::CRAN_package_db, 1000)

results <- results[results$Package == pkg, , drop = FALSE]
details <- details[details$Package == pkg, , drop = FALSE]
issues <- issues[issues$Package == pkg, , drop = FALSE]
db <- db[db$Package == pkg, , drop = FALSE]

check_url <- sprintf("https://cran.r-project.org/web/checks/check_results_%s.html", pkg)
log_url <- function(flavor) {
  sprintf("https://www.R-project.org/nosvn/R.check/%s/%s-00check.html", flavor, pkg)
}

# Check date: Last-Modified of the per-flavor log, best effort.
check_date <- function(flavor) {
  h <- tryCatch(curlGetHeaders(log_url(flavor), timeout = 20L), error = function(e) character())
  lm <- grep("^last-modified:", h, ignore.case = TRUE, value = TRUE)
  if (length(lm) == 0) return("n/a")
  t <- as.POSIXct(trimws(sub("^[^:]*:", "", lm[[1]])), format = "%a, %d %b %Y %H:%M:%S", tz = "UTC")
  if (is.na(t)) "n/a" else format(t, "%Y-%m-%d")
}

archived <- nrow(db) == 0
deadline <- if (!archived && "Deadline" %in% names(db)) db$Deadline[[1]] else NA
if (!is.na(deadline) && !nzchar(deadline)) deadline <- NA

# Problems ------------------------------------------------------------------

bad <- details[details$Status != "OK", , drop = FALSE]
bad <- data.frame(
  Flavor = bad$Flavor, Version = bad$Version, Check = bad$Check,
  Status = as.character(bad$Status), Output = bad$Output, stringsAsFactors = FALSE
)

# Flavors flagged in the summary without matching detail rows.
res_bad <- results[results$Status != "OK", , drop = FALSE]
missing <- setdiff(res_bad$Flavor, bad$Flavor)
if (length(missing) > 0) {
  m <- res_bad[match(missing, res_bad$Flavor), ]
  bad <- rbind(bad, data.frame(
    Flavor = m$Flavor, Version = m$Version, Check = "(see log)",
    Status = as.character(m$Status), Output = "", stringsAsFactors = FALSE
  ))
}

keys <- c(
  if (archived) "archived",
  if (!is.na(deadline)) paste0("deadline:", deadline),
  if (nrow(bad) > 0) sprintf("check:%s|%s|%s", bad$Flavor, bad$Check, bad$Status),
  if (nrow(issues) > 0) paste0("issue:", issues$kind)
)
keys <- sort(unique(keys))

md5 <- function(x) {
  f <- tempfile()
  on.exit(unlink(f))
  writeBin(charToRaw(paste(x, collapse = "
")), f)
  unname(substr(tools::md5sum(f), 1, 12))
}
fingerprint <- if (length(keys) > 0) md5(keys) else "ok"

# Previous state, from hidden markers in the open issue.
prev_open <- !is.na(prev_file) && file.exists(prev_file)
prev_body <- if (prev_open) paste(readLines(prev_file, warn = FALSE), collapse = "\n") else ""
marker <- function(name, text) {
  m <- regmatches(text, regexec(sprintf("<!-- %s: (.*?) -->", name), text, perl = TRUE))[[1]]
  if (length(m) == 2) m[[2]] else ""
}
prev_fp <- marker("cran-status-fingerprint", prev_body)
prev_keys <- strsplit(marker("cran-status-problems", prev_body), " ;; ", fixed = TRUE)[[1]]

# Body ----------------------------------------------------------------------

now <- format(Sys.time(), "%Y-%m-%d %H:%M UTC", tz = "UTC")

fence <- function(text) {
  runs <- gregexpr("`+", text)[[1]]
  n <- if (runs[[1]] > 0) max(attr(runs, "match.length")) + 1 else 3
  strrep("`", max(3, n))
}

excerpt <- function(text, max_lines = 20, max_chars = 2000) {
  lines <- strsplit(trimws(text, "right"), "\n", fixed = TRUE)[[1]]
  cut <- length(lines) > max_lines
  out <- paste(head(lines, max_lines), collapse = "\n")
  if (nchar(out) > max_chars) {
    out <- substr(out, 1, max_chars)
    cut <- TRUE
  }
  if (cut) out <- paste0(out, "\n[...]")
  out
}

body <- c(
  sprintf("<!-- cran-status-fingerprint: %s -->", fingerprint),
  sprintf("<!-- cran-status-problems: %s -->", gsub("--", "- -", paste(keys, collapse = " ;; "), fixed = TRUE)),
  ""
)

if (archived) {
  body <- c(body, "> [!CAUTION]",
    sprintf("> **%s is not in the CRAN package database** (archived or removed). See <https://cran.r-project.org/package=%s>.", pkg, pkg),
    "")
}
if (!is.na(deadline)) {
  days <- as.integer(as.Date(deadline) - Sys.Date())
  body <- c(body, "> [!CAUTION]",
    sprintf("> **CRAN deadline: %s** (%d days left). Problems must be fixed by then or %s will be archived.", deadline, days, pkg),
    "")
}

if (archived) {
  body <- c(body, sprintf("Package: **%s**", pkg))
} else {
  body <- c(body, sprintf("Package: **%s** %s, published %s", pkg, db$Version[[1]], sub(" .*", "", db$Published[[1]])))
}
body <- c(body, "", sprintf("CRAN check page: <%s>", check_url), "")

if (nrow(results) > 0) {
  dates <- vapply(results$Flavor, check_date, "")
  status <- as.character(results$Status)
  mark <- ifelse(status == "OK", status, sprintf("**%s**", status))
  body <- c(body, "## Results per flavor", "",
    "| Flavor | Version | Status | Checked | Log |",
    "|---|---|---|---|---|",
    sprintf("| %s | %s | %s | %s | [log](%s) |", results$Flavor, results$Version, mark, dates, log_url(results$Flavor)),
    "")
} else {
  body <- c(body, "No check results on CRAN.", "")
}

if (nrow(bad) > 0) {
  body <- c(body, "## Problems", "")
  # One block per distinct message, listing all flavors that share it.
  groups <- split(bad, paste(bad$Version, bad$Check, bad$Status, bad$Output, sep = "\r"))
  groups <- groups[order(vapply(groups, function(g) g$Flavor[[1]], ""))]
  for (g in groups) {
    links <- paste(sprintf("[%s](%s)", g$Flavor, log_url(g$Flavor)), collapse = ", ")
    text <- excerpt(g$Output[[1]])
    body <- c(body, "<details>",
      sprintf("<summary><b>%s</b>: %s (%d flavor%s)</summary>", g$Status[[1]], g$Check[[1]], nrow(g), if (nrow(g) > 1) "s" else ""),
      "", sprintf("Version %s on %s", g$Version[[1]], links), "")
    if (nzchar(text)) {
      f <- fence(text)
      body <- c(body, paste0(f, "text"), text, f, "")
    }
    body <- c(body, "</details>", "")
  }
}

if (nrow(issues) > 0) {
  body <- c(body, "## Additional issues", "",
    sprintf("- [%s](%s) (version %s)", issues$kind, issues$href, issues$Version), "")
}

if (length(keys) == 0) body <- c(body, "All CRAN checks OK.", "")

body <- c(body, "---",
  sprintf("Last updated: %s by the `cran-status` workflow.", now))
body_text <- paste(body, collapse = "\n")
if (nchar(body_text) > 60000) {
  body_text <- paste0(substr(body_text, 1, 60000), "\n\n[body truncated, see the CRAN check page]")
}

# Action --------------------------------------------------------------------

describe <- function(k) {
  k <- sub("^check:", "", k)
  k <- sub("^issue:", "additional issue: ", k)
  k <- sub("^deadline:", "deadline ", k)
  gsub("|", ", ", k, fixed = TRUE)
}
change_list <- function() {
  added <- setdiff(keys, prev_keys)
  removed <- setdiff(prev_keys[nzchar(prev_keys)], keys)
  c(if (length(added)) c("New:", sprintf("- %s", describe(added))),
    if (length(removed)) c("Resolved:", sprintf("- %s", describe(removed))))
}

has_problems <- length(keys) > 0
action <- if (has_problems && !prev_open) {
  "create"
} else if (has_problems && prev_fp == fingerprint) {
  "update"
} else if (has_problems) {
  "comment"
} else if (prev_open) {
  "close"
} else {
  "none"
}

message(sprintf("package: %s, problems: %d, fingerprint: %s, previous: %s",
  pkg, length(keys), fingerprint, if (prev_open) prev_fp else "(no open issue)"))
for (k in keys) message("  ", k)

write_out("body.md", body_text)
if (action == "comment") {
  write_out("comment.md", c("CRAN check status changed.", "", change_list(), "", sprintf("Details: %s", check_url)))
} else if (action == "close") {
  write_out("comment.md", c("All CRAN checks OK", "", change_list()))
}
finish(action)
