# Compute the desired state of the CRAN check tracking issue.
#
# Usage: Rscript cran-status.R <out_dir> [<previous_body_file> <open|closed>]
#
# The previous body is that of the open tracking issue, or of the most recent
# tracking issue closed by hand (closed). Writes to <out_dir>:
#   action      skip | none | create | update | comment | reopen | close
#   title       issue title
#   body.md     issue body
#   comment.md  comment to post (comment, reopen and close)
#
# skip means CRAN data was unavailable or incomplete; nothing is touched.

args <- commandArgs(trailingOnly = TRUE)
if (!length(args) %in% c(1, 3)) {
  stop("usage: cran-status.R <out_dir> [<previous_body_file> <open|closed>]")
}
out_dir <- args[[1]]
prev_file <- if (length(args) == 3) args[[2]] else NA
prev_state <- if (length(args) == 3) match.arg(args[[3]], c("open", "closed")) else "none"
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

all_flavors <- unique(results$Flavor)
results <- results[results$Package == pkg, , drop = FALSE]
details <- details[details$Package == pkg, , drop = FALSE]
issues <- issues[issues$Package == pkg, , drop = FALSE]
db <- db[db$Package == pkg, , drop = FALSE]

archived <- nrow(db) == 0
if (nrow(results) == 0 && !archived) {
  message(sprintf("no check results for %s on CRAN, skipping this run", pkg))
  finish("skip")
}

deadline <- if (!archived && "Deadline" %in% names(db)) db$Deadline[[1]] else NA
if (!is.na(deadline) && !nzchar(deadline)) deadline <- NA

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

# Previous state ------------------------------------------------------------

prev_body <- if (!is.na(prev_file)) paste(readLines(prev_file, warn = FALSE), collapse = "\n") else ""
marker <- function(name, text) {
  m <- regmatches(text, regexec(sprintf("<!-- %s: (.*?) -->", name), text, perl = TRUE))[[1]]
  if (length(m) == 2) m[[2]] else ""
}
prev_fp <- marker("cran-status-fingerprint", prev_body)
prev_keys <- strsplit(marker("cran-status-problems", prev_body), " ;; ", fixed = TRUE)[[1]]
prev_keys <- gsub("- -", "--", prev_keys[nzchar(prev_keys)], fixed = TRUE)
# A manually closed issue without markers is not ours to reason about.
if (prev_state == "closed" && !nzchar(prev_fp)) prev_state <- "none"

# Problems ------------------------------------------------------------------

levels_status <- c("OK", "NOTE", "WARNING", "ERROR", "FAILURE")
norm_status <- function(s) {
  s <- toupper(trimws(as.character(s)))
  alias <- c(WARN = "WARNING", FAIL = "FAILURE", ERR = "ERROR")
  ifelse(s %in% names(alias), alias[s], s)
}
severity <- function(s) match(s, levels_status, nomatch = length(levels_status) + 1)
worst <- function(s) s[which.max(severity(s))]

results$Status <- norm_status(results$Status)
details$Status <- norm_status(details$Status)

# Check keys look like "check:<flavor>|<check>|<status>"; "*" as check marks a
# flavor whose details are missing or lag behind the summary.
key_flavor <- function(k) sub("^check:([^|]*)\\|.*$", "\\1", k)
key_status <- function(k) sub("^.*\\|", "", k)
is_fallback <- function(k) grepl("|*|", k, fixed = TRUE)
prev_check <- prev_keys[startsWith(prev_keys, "check:")]

# The summary is authoritative per flavor; details only explain it.
bad <- data.frame(Flavor = character(), Version = character(), Check = character(),
  Status = character(), Output = character(), stringsAsFactors = FALSE)
check_keys <- character()
for (i in which(results$Status != "OK")) {
  fl <- results$Flavor[[i]]
  s <- results$Status[[i]]
  d <- details[details$Flavor == fl & details$Status != "OK", , drop = FALSE]
  if (nrow(d) > 0 && worst(d$Status) == s) {
    rows <- data.frame(Flavor = fl, Version = d$Version, Check = d$Check,
      Status = d$Status, Output = d$Output, stringsAsFactors = FALSE)
    cur <- sprintf("check:%s|%s|%s", fl, d$Check, d$Status)
  } else {
    rows <- data.frame(Flavor = fl, Version = results$Version[[i]],
      Check = "(details not available yet, see log)", Status = s, Output = "",
      stringsAsFactors = FALSE)
    cur <- sprintf("check:%s|*|%s", fl, s)
  }
  # Details lagging or arriving for an unchanged flavor status is not a change:
  # a fallback keeps the previous keys, detailed keys replace a fallback.
  prev <- prev_check[key_flavor(prev_check) == fl]
  same_status <- length(prev) > 0 && worst(key_status(prev)) == s
  if (same_status && any(is_fallback(cur))) {
    cur <- prev
  } else if (same_status && all(is_fallback(prev))) {
    # Compare against the detailed keys as if the previous run had them.
    prev_keys <- c(setdiff(prev_keys, prev), cur)
  }
  bad <- rbind(bad, rows)
  check_keys <- c(check_keys, cur)
}

# A flavor missing for this package only is unknown, not resolved: keep its
# keys. A flavor CRAN dropped altogether counts as resolved.
carried <- prev_check[!key_flavor(prev_check) %in% results$Flavor &
  key_flavor(prev_check) %in% all_flavors]

keys <- c(
  if (archived) "archived",
  if (!is.na(deadline)) paste0("deadline:", deadline),
  check_keys,
  carried,
  if (nrow(issues) > 0) paste0("issue:", issues$kind)
)
keys <- sort(unique(keys))

md5 <- function(x) {
  f <- tempfile()
  on.exit(unlink(f))
  writeBin(charToRaw(paste(x, collapse = "\n")), f)
  unname(substr(tools::md5sum(f), 1, 12))
}
fingerprint <- if (length(keys) > 0) md5(keys) else "ok"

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

describe <- function(k) {
  k <- sub("^check:", "", k)
  k <- sub("|*|", "|", k, fixed = TRUE)
  k <- sub("^issue:", "additional issue: ", k)
  k <- sub("^deadline:", "deadline ", k)
  gsub("|", ", ", k, fixed = TRUE)
}

head_lines <- c(
  sprintf("<!-- cran-status-fingerprint: %s -->", fingerprint),
  sprintf("<!-- cran-status-problems: %s -->", gsub("--", "- -", paste(keys, collapse = " ;; "), fixed = TRUE)),
  ""
)

if (archived) {
  head_lines <- c(head_lines, "> [!CAUTION]",
    sprintf("> **%s is not in the CRAN package database** (archived or removed). See <https://cran.r-project.org/package=%s>.", pkg, pkg),
    "")
}
if (!is.na(deadline)) {
  days <- as.integer(as.Date(deadline) - Sys.Date())
  when <- if (days > 0) {
    sprintf("%d day%s left", days, if (days == 1) "" else "s")
  } else if (days == 0) {
    "today"
  } else {
    sprintf("passed %d day%s ago", -days, if (days == -1) "" else "s")
  }
  consequence <- if (days >= 0) {
    sprintf("Problems must be fixed by then or %s will be archived.", pkg)
  } else {
    sprintf("%s may be archived at any time.", pkg)
  }
  head_lines <- c(head_lines, "> [!CAUTION]",
    sprintf("> **CRAN deadline: %s** (%s). %s", deadline, when, consequence), "")
}

if (archived) {
  head_lines <- c(head_lines, sprintf("Package: **%s**", pkg))
} else {
  head_lines <- c(head_lines, sprintf("Package: **%s** %s, published %s", pkg, db$Version[[1]], sub(" .*", "", db$Published[[1]])))
}
head_lines <- c(head_lines, "", sprintf("CRAN check page: <%s>", check_url), "")

if (nrow(results) > 0) {
  dates <- vapply(results$Flavor, check_date, "")
  mark <- ifelse(results$Status == "OK", results$Status, sprintf("**%s**", results$Status))
  head_lines <- c(head_lines, "## Results per flavor", "",
    "| Flavor | Version | Status | Checked | Log |",
    "|---|---|---|---|---|",
    sprintf("| %s | %s | %s | %s | [log](%s) |", results$Flavor, results$Version, mark, dates, log_url(results$Flavor)),
    "")
} else {
  head_lines <- c(head_lines, "No check results on CRAN.", "")
}

# One block per distinct message, listing all flavors that share it.
blocks <- list()
if (nrow(bad) > 0) {
  groups <- split(bad, paste(bad$Version, bad$Check, bad$Status, bad$Output, sep = "\r"))
  groups <- groups[order(vapply(groups, function(g) g$Flavor[[1]], ""))]
  for (g in groups) {
    links <- paste(sprintf("[%s](%s)", g$Flavor, log_url(g$Flavor)), collapse = ", ")
    text <- excerpt(g$Output[[1]])
    b <- c("<details>",
      sprintf("<summary><b>%s</b>: %s (%d flavor%s)</summary>", g$Status[[1]], g$Check[[1]], nrow(g), if (nrow(g) > 1) "s" else ""),
      "", sprintf("Version %s on %s", g$Version[[1]], links), "")
    if (nzchar(text)) {
      f <- fence(text)
      b <- c(b, paste0(f, "text"), text, f, "")
    }
    blocks[[length(blocks) + 1]] <- c(b, "</details>", "")
  }
}

tail_lines <- character()
if (length(carried) > 0) {
  tail_lines <- c(tail_lines, "## Not in this run's results", "",
    "Previously reported, kept until the flavor reports again:", "",
    sprintf("- %s", describe(carried)), "")
}
if (nrow(issues) > 0) {
  tail_lines <- c(tail_lines, "## Additional issues", "",
    sprintf("- [%s](%s) (version %s)", issues$kind, issues$href, issues$Version), "")
}
if (length(keys) == 0) tail_lines <- c(tail_lines, "All CRAN checks OK.", "")
tail_lines <- c(tail_lines, "---", sprintf("Last updated: %s by the `cran-status` workflow.", now))

# Stay well below the issue body limit (and the env var limit downstream) by
# dropping whole problem blocks.
limit <- 60000
size <- function(x) sum(nchar(x, type = "bytes") + 1)
used <- size(head_lines) + size(tail_lines) + 200
kept <- list()
for (b in blocks) {
  if (used + size(b) > limit) break
  kept[[length(kept) + 1]] <- b
  used <- used + size(b)
}
problem_lines <- if (length(blocks) > 0) c("## Problems", "", unlist(kept)) else character()
omitted <- length(blocks) - length(kept)
if (omitted > 0) {
  problem_lines <- c(problem_lines,
    sprintf("%d more problem%s omitted, see the CRAN check page.", omitted, if (omitted == 1) "" else "s"), "")
}
body_text <- paste(c(head_lines, problem_lines, tail_lines), collapse = "\n")

# Action --------------------------------------------------------------------

change_list <- function() {
  added <- setdiff(keys, prev_keys)
  removed <- setdiff(prev_keys, keys)
  c(if (length(added)) c("New:", sprintf("- %s", describe(added))),
    if (length(removed)) c("Resolved:", sprintf("- %s", describe(removed))))
}

has_problems <- length(keys) > 0
# Key sets, not fingerprints, decide: an edited body may keep the same keys.
changed <- !setequal(keys, prev_keys)
if (prev_state == "open" && !nzchar(prev_fp)) {
  message("open issue has no markers, refreshing it without a comment")
  changed <- FALSE
}

action <- switch(prev_state,
  none = if (has_problems) "create" else "none",
  open = if (!has_problems) "close" else if (changed) "comment" else "update",
  closed = if (has_problems && changed) {
    "reopen"
  } else if (!has_problems && length(prev_keys) > 0) {
    # Clearing the markers lets a recurrence of the same problems reopen it.
    "update"
  } else {
    "none"
  }
)
if (prev_state == "closed" && action == "none") {
  message("tracking issue was closed by hand and the problem set is unchanged")
} else if (prev_state == "closed" && action == "update") {
  message("tracking issue was closed by hand and all checks are OK, clearing its markers")
}

message(sprintf("package: %s, problems: %d, fingerprint: %s, previous (%s): %s",
  pkg, length(keys), fingerprint, prev_state, if (nzchar(prev_fp)) prev_fp else "-"))
for (k in keys) message("  ", k)

write_out("body.md", body_text)
if (action == "comment") {
  write_out("comment.md", c("CRAN check status changed.", "", change_list(), "", sprintf("Details: %s", check_url)))
} else if (action == "reopen") {
  write_out("comment.md", c("Reopening: the CRAN check status changed since this issue was closed.", "",
    change_list(), "", sprintf("Details: %s", check_url)))
} else if (action == "close") {
  write_out("comment.md", c("All CRAN checks OK", "", change_list()))
}
finish(action)
