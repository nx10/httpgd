# Hidden setup, run before the recording starts. Nothing here is shown.
set.seed(42)
options(
  httpgd.port = 0, # never a fixed port
  httpgd.host = "127.0.0.1",
  httpgd.token = Sys.getenv("DEMO_TOKEN", "h7Fq2xKp"),
  warn = 1,
  # Prompts become lines the recorder ignores, and any error fails the run.
  prompt = "@@p\n",
  continue = "@@p\n",
  error = quote({
    cat("@@error\n")
    flush(stdout())
  })
)
suppressPackageStartupMessages(suppressWarnings({
  library(ggplot2)
  # Loaded now so that library(httpgd) on camera returns at once.
  loadNamespace("httpgd")
}))
# A first ggplot takes a while to draw; done here, the one on camera appears
# at once instead of in stages.
local({
  pdf(NULL)
  print(ggplot(mpg, aes(displ, hwy)) + geom_point(aes(colour = class)))
  dev.off()
})
cat("@@ready", format(packageVersion("httpgd")), "\n")
