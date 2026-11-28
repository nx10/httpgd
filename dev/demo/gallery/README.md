# Editor screenshot gallery

Screenshots of httpgd in different editors, each showing the same ggplot2 plot, and a grid of them for a "Works in your editor" page. Everything runs in Docker: the editors at pinned versions, an X server, and Playwright to drive them. Nothing is arranged by hand, so the gallery can be retaken after a UI change.

## Take the screenshots

From the repository root, with Docker running:

```sh
dev/demo/gallery/shoot-docker.sh
```

This builds the demo image (`dev/demo`) and the gallery image on top of it, installs unigd and httpgd from source, and writes to `dev/demo/gallery/out` (or `$OUT`):

- `vscode.png`, `positron.png`, `rstudio.png`, `jupyter.png`: one window each, 1280x800 at device scale 2, without OS chrome;
- `grid.png` (scale 2) and `grid-small.png` (scale 1): the tiles with labels on the logo's navy;
- `manifest.json`: how each editor shows httpgd and the versions of everything involved.

unigd comes from `$UNIGD` if set, else from `../unigd` next to this repository, else from GitHub. httpgd needs a recent unigd, so an outdated checkout fails the build. `--targets vscode,rstudio` takes only some screenshots. The container uses no host ports: every server listens on a free port inside it.

The images and the container are `linux/amd64`, because the editors are x64 builds. On arm64 hosts (Apple silicon, Arm Linux) Docker runs them emulated, which is slower. The gallery builds the demo image for amd64 under its own tag, `httpgd-demo:amd64`, so an arm64 host keeps its native `httpgd-demo`.

The images are not committed. Upload them where they are used, as with the demo GIF.

## Editors

| Target | How it shows httpgd |
| --- | --- |
| VS Code | The R extension (vscode-R) with `r.plot.backend` set to `"httpgd"`. The extension starts `hgd()` in its R terminal and shows plots in its own viewer, fed by httpgd. Desktop VS Code, driven with Playwright's Electron support. |
| Positron | `hgd()` and `hgd_view()` in the console. `hgd()` makes httpgd the active device instead of Positron's Plots pane, and `hgd_view()` opens the viewer through `options(viewer)` in Positron's Viewer pane. |
| RStudio | `hgd()` and `hgd_view()`: the viewer in RStudio Server's Viewer pane (through its port proxy). |
| JupyterLab | One notebook cell with `hgd()` and the viewer as an iframe output, opened beside the notebook with "Create New View for Cell Output". |

JupyterLab with IRkernel has two limits that the notebook works around: each cell draws on a fresh device of its own (`evaluate(new_device = TRUE)`), so plots must be in the cell that calls `hgd()`, and R does not run its event loop between cells, so httpgd cannot redraw at the viewer's size and serves the stored size. The device and the iframe get the same fixed size.

Pinned versions are the `ARG`s in `Dockerfile`; R packages come from the CRAN snapshot of the base image.

## How it works

- `install/<editor>.sh` installs and configures one editor in the image.
- `targets/<editor>.mjs` starts the editor with fresh settings, opens a project with the plot code, runs it the way a user would (Ctrl+Enter, or a notebook cell), lays out the panes, checks that httpgd's plot is shown at the size of its area (and that the viewer's toolbar has faded), and takes the screenshot. Any failed check fails that target with a message and a `<target>-failure.png`.
- `shoot.mjs` runs the targets, writes the manifest and calls `grid.mjs`, which renders the grid in Chromium.

If an editor changes, the selectors in its target are the place to update.
