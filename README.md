# `httpgd` <img src="man/figures/httpgd_logo.svg" align="right" width="25%" alt="httpgd logo"/>

<!-- badges: start -->
[![R-CMD-check](https://github.com/nx10/httpgd/actions/workflows/R-CMD-check.yaml/badge.svg)](https://github.com/nx10/httpgd/actions/workflows/R-CMD-check.yaml)
[![CRAN](https://www.r-pkg.org/badges/version/httpgd)](https://CRAN.R-project.org/package=httpgd)
![downloads](https://cranlogs.r-pkg.org/badges/grand-total/httpgd)
[![Codecov test coverage](https://codecov.io/gh/nx10/httpgd/branch/master/graph/badge.svg)](https://app.codecov.io/gh/nx10/httpgd?branch=master)
<!-- badges: end -->

An HTTP/WebSocket graphics device for R. Serves plots asynchronously and includes an interactive web-based plot viewer. Built to embed live R graphics in IDEs and other applications.

Powered by [`unigd`](https://github.com/nx10/unigd).

## Features

* Fast, asynchronous plot rendering
* Interactive plot viewer with history and resizing
* Multiple concurrent clients
* Export to SVG, PNG, PDF, EPS, and more
* Stateless HTTP/WebSocket API

## Demo

![httpgd demo showing interactive plot viewer](https://user-images.githubusercontent.com/33600480/113182768-92eeda80-9253-11eb-9505-79de107024f7.gif)

## Installation

Install from CRAN:

```R
install.packages("httpgd")
```

Or install the development version from GitHub:

```R
remotes::install_github("nx10/httpgd")
```

See [system requirements](https://nx10.dev/httpgd/articles/a00_installation.html#system-requirements) for details.

### Documentation

- [Getting started](https://nx10.dev/httpgd/articles/a01_how-to-get-started.html)
- [Plotting in `unigd`](https://nx10.dev/unigd/articles/b00_guide.html)
- [Function reference](https://nx10.dev/httpgd/reference/index.html)
- [VS Code](https://nx10.dev/httpgd/articles/b01_vscode.html) / [RStudio](https://nx10.dev/httpgd/articles/b02_rstudio.html) / [Docker](https://nx10.dev/httpgd/articles/b03_docker.html)
- [HTTP/WebSocket API](https://nx10.dev/httpgd/articles/c01_httpgd-api.html)

### Remote access and proxies

The plot viewer connects to the server relative to the address it was loaded from, including any path prefix. It therefore works behind reverse proxies that forward a path prefix to the httpgd port and strip it, such as code-server and VS Code (`/proxy/<port>/`), JupyterHub with `jupyter-server-proxy` (`/user/<name>/proxy/<port>/`) and the RStudio Server or Posit Workbench viewer. Proxies that keep the prefix when forwarding (for example code-server `/absproxy/<port>/`) are not supported.

- `hgd_url(host = "https://example.com/proxy/8888")` builds a link for such a proxy.
- The `hgd` query parameter (`?hgd=host:port`, or a full `http(s)://` or `ws(s)://` URL) names the server for pages that are not loaded from it, such as an editor serving the viewer itself. The viewer tries the page address first and uses `hgd` only if no httpgd server answers there. `hgd_url(explicit = TRUE)` adds it.
- Live updates use a WebSocket. If the proxy does not forward WebSockets, the viewer falls back to polling; add `ws=0` to the URL to poll from the start.
- Over SSH, forward the port (`ssh -L 8888:localhost:8888 host`) and start the device with `hgd(port = 8888)`. To listen on all interfaces use `hgd(host = "0.0.0.0")`, but only in trusted networks and with a token.


## Contributing

`httpgd` is written in C++, R, and TypeScript. Contributions of any kind are welcome.

## Links

- [Using httpgd in VSCode: A web-based SVG graphics device](https://renkun.me/2020/06/16/using-httpgd-in-vscode-a-web-based-svg-graphics-device/)

## License

Licensed under GPL v2.0. Webserver based on [`CrowCpp/Crow`](https://github.com/CrowCpp/Crow). Vendored license copies are in [`./inst/licenses`](https://github.com/nx10/httpgd/tree/master/inst/licenses).
