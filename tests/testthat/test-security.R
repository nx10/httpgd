test_that("User defined token", {
  skip_on_cran()
  testtok <- "123abc"
  hgd(token = testtok, silent = TRUE)
  hs <- hgd_details()
  dev.off()
  expect_equal(hs$token, testtok)
})

test_that("Token R seed independence", {
  set.seed(1234)
  a <- hgd_generate_token(8)
  set.seed(1234)
  b <- hgd_generate_token(8)
  expect_false(isTRUE(all.equal(a, b)))
})

test_that("WebSocket requires the token", {
  skip_on_cran()
  skip_if_no_server_deps()
  tok <- "abc123"
  hgd(token = tok, silent = TRUE)
  port <- hgd_details()$port
  no_token <- ws_open(port)
  wrong_token <- ws_open(port, "?token=xyz321")
  query_token <- ws_open(port, paste0("?token=", tok))
  header_token <- ws_open(port, headers = paste0("X-HTTPGD-TOKEN: ", tok))
  dev.off()
  expect_null(no_token)
  expect_null(wrong_token)
  expect_false(is.null(query_token))
  expect_false(is.null(header_token))
  close(query_token)
  close(header_token)
})

test_that("WebSocket without token when the token is off", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  con <- ws_open(hgd_details()$port)
  dev.off()
  expect_false(is.null(con))
  close(con)
})

test_that("WebSocket messages are not relayed to other clients", {
  skip_on_cran()
  skip_if_no_server_deps()
  hgd(token = FALSE, silent = TRUE)
  port <- hgd_details()$port
  sender <- ws_open(port)
  receiver <- ws_open(port, timeout = 2)
  ws_send_text(sender, "{\"upid\": 1, \"title\": \"forged\"}")
  Sys.sleep(0.5)
  plot(1:10)
  first <- ws_read_text(receiver)
  dev.off()
  close(sender)
  close(receiver)
  expect_false(is.null(first))
  expect_false(grepl("forged", first, fixed = TRUE))
  expect_true(grepl("\"upid\"", first, fixed = TRUE))
})
