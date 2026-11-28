# README demo recorder

Records the demo GIF in the httpgd README: a real R session drives the real viewer in headless Chromium, on a stage page with a terminal pane and a minimal browser frame. Nothing is edited by hand, so the GIF can be re-recorded after every UI change.

## Re-record

From the repository root, with Docker running:

```sh
dev/demo/record-docker.sh
```

This builds the image (R 4.6, Chromium from Playwright, ffmpeg, Inter and JetBrains Mono), installs unigd and httpgd from source and writes `dev/demo/out/demo.gif`. unigd comes from `$UNIGD` if set, else from `../unigd` next to this repository if it exists, else from GitHub. The Docker run is the canonical one: fonts and rendering are the same on every machine.

For quick iteration, run it locally with an R library that has httpgd, unigd and ggplot2 installed (fonts then differ):

```sh
cd dev/demo
npm ci && npx playwright install chromium
R_LIBS=<library> node record.mjs
```

On Windows, set `R_HOME` or pass `--r <path to R.exe>`. Each run replaces `out/`.

## Publish

The GIF is not committed. Drag `out/demo.gif` into a GitHub comment box, copy the `user-images` / `user-attachments` URL it creates and put it in `README.md` under `## Demo`.

## Options

`record.mjs` takes `--width 960 --height 540 --dpr 1.125` (stage size in CSS pixels and device pixel ratio; the GIF is width x dpr pixels wide), `--port` (the port shown in place of the random one), `--headed`, `--no-encode` and the options of `encode.mjs`. To try other GIF settings without recording again:

```sh
node encode.mjs --out out --fps 20 --dither none --stats full
```

`--dither` is `none`, `bayer:<1-5>`, `sierra2_4a` or `floyd_steinberg`; `--gif-width` scales the GIF (0 keeps the recorded size).

## How it works

- `record.mjs` starts R and Chromium, plays `storyboard.mjs` and records with the CDP screencast. Chrome sends a frame only when the page changes; `encode.mjs` turns the timestamped frames into a constant frame rate and one palette with ffmpeg.
- R runs as an interactive session over stdin (`r.mjs`), so the server can re-render plots while R waits for input, as in a terminal. `setup.R` runs first and is not shown; `hgd()` uses a random port.
- The stage (`stage/`) draws the terminal, the typing, the pointer and the browser frame. The viewer in it is the real one, in an iframe, and the drag only resizes that iframe.
- Every step waits for what it causes (the plot loaded at the new size, the page counter, the dialog, the download) and fails the run with a message if that does not happen. If the viewer changes, the locators in `storyboard.mjs` and `record.mjs` are the places to update.

`out/` holds the GIF, the frames, `frames.json` and R's `session.log`.

## Editor gallery

`gallery/` builds on this image to take screenshots of httpgd in VS Code, Positron, RStudio and JupyterLab; see `gallery/README.md`.
