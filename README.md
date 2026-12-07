# `httpgd` <img src="man/figures/httpgd_logo.svg" align="right" width="25%" alt="httpgd logo"/>

<!-- badges: start -->
[![R-CMD-check](https://github.com/nx10/httpgd/actions/workflows/R-CMD-check.yaml/badge.svg)](https://github.com/nx10/httpgd/actions/workflows/R-CMD-check.yaml)
[![CRAN](https://www.r-pkg.org/badges/version/httpgd)](https://CRAN.R-project.org/package=httpgd)
![downloads](https://cranlogs.r-pkg.org/badges/grand-total/httpgd)
<!-- badges: end -->

An R graphics device that serves plots over HTTP and WebSocket, with a live browser viewer. Built to embed live R graphics in editors, IDEs and other applications.

Powered by [`unigd`](https://github.com/nx10/unigd).

## Features

* Live viewer with plot history, resizing and export
* Sends each plot as SVG or PNG, whichever is faster
* Sharp on high-DPI screens
* Works locally, over SSH and behind reverse proxies
* Token authentication, multiple clients
* HTTP/WebSocket API for editors and other tools

## Demo

![httpgd demo: plots typed in R appear in the browser viewer, are re-rendered on resize, browsed in the history sidebar and exported](https://github.com/user-attachments/assets/6d32e05f-c02c-4e36-a708-b91cf7afb1de)

## Installation

Install from CRAN:

```R
install.packages("httpgd")
```

With conda: `conda install -c conda-forge r-httpgd`.

Or install the development version from R-universe (binaries for Windows and macOS):

```R
install.packages("httpgd", repos = c("https://nx10.r-universe.dev", "https://cloud.r-project.org"))
```

or build it from GitHub:

```R
remotes::install_github("nx10/httpgd")
```

### System requirements

- R >= 4.3.0.
- Installing from source needs a C++20 compiler. httpgd links no system libraries of its own; see the [`unigd` system requirements](https://nx10.dev/unigd/articles/a00_installation.html#system-requirements) for the ones `unigd` needs.

## Usage

```R
library(httpgd)
hgd()        # start the device and print the viewer URL
hgd_browse() # or open the viewer in a browser

plot(1:10)

dev.off()
```

## Documentation

Everything else is on the [documentation site](https://nx10.dev/httpgd/):

- [Getting started](https://nx10.dev/httpgd/articles/a01_how-to-get-started.html)
- [Plotting in `unigd`](https://nx10.dev/unigd/articles/b00_guide.html)
- [Function reference](https://nx10.dev/httpgd/reference/index.html)
- [Editors and containers](https://nx10.dev/httpgd/articles/b01_editors.html) (VS Code, Positron, RStudio, Jupyter, Docker, AI agents)
- [Remote access](https://nx10.dev/httpgd/articles/b04_remote-access.html) (SSH, reverse proxies)
- [HTTP/WebSocket API](https://nx10.dev/httpgd/articles/c01_httpgd-api.html)

## Contributing

`httpgd` is written in C++, R, and TypeScript. Contributions of any kind are welcome.

## Links

- [Using httpgd in VSCode: A web-based SVG graphics device](https://renkun.me/2020/06/16/using-httpgd-in-vscode-a-web-based-svg-graphics-device/)

## License

GPL (>= 2). Webserver based on [`CrowCpp/Crow`](https://github.com/CrowCpp/Crow). Vendored license copies are in [`./inst/licenses`](https://github.com/nx10/httpgd/tree/master/inst/licenses).
