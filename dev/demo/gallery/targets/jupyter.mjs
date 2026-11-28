// JupyterLab with the R kernel (IRkernel). The first cell starts httpgd and
// shows its viewer as an iframe output, which JupyterLab's "Create New View
// for Output" puts in a panel beside the notebook.

import path from 'node:path';
import { PLOT, HEIGHT, log, until, writeFiles, freePort, expectViewer, sh } from '../common.mjs';
import { openPage, serve, reachable } from '../browser.mjs';

export const label = 'JupyterLab';
export const how = "hgd() and httpgd's viewer as an iframe output, opened beside the notebook (IRkernel).";

export function versions() {
  return {
    JupyterLab: sh('/opt/jupyter/bin/jupyter lab --version'),
    IRkernel: sh(`Rscript -e 'cat(format(packageVersion("IRkernel")))'`),
  };
}

const cell = (id, source) => ({ id, cell_type: 'code', execution_count: null, metadata: {}, outputs: [], source });
// One cell: IRkernel draws each cell on a fresh device of its own
// (evaluate's new_device), so plots in later cells would not reach httpgd.
// And R does not run its event loop between cells, so httpgd can not redraw
// at the viewer's size: the device and the viewer get the same fixed size.
const NOTEBOOK = {
  cells: [
    cell(
      'plot',
      [
        'library(httpgd)',
        'library(ggplot2)',
        'hgd(width = 560, height = 520)',
        'IRdisplay::display_html(sprintf(',
        `  '<iframe src="%s" width="560" height="520"></iframe>',`,
        '  hgd_url(sidebar = 0)))',
        '',
        PLOT,
      ].join('\n'),
    ),
  ],
  metadata: {
    kernelspec: { display_name: 'R', language: 'R', name: 'ir' },
    language_info: { name: 'R' },
  },
  nbformat: 4,
  nbformat_minor: 5,
};

export async function shoot(ctx) {
  const { work, png } = ctx;
  const ws = path.join(work, 'project');
  writeFiles(ws, { 'plot.ipynb': JSON.stringify(NOTEBOOK, null, 1) });
  const settings = path.join(work, 'settings');
  writeFiles(settings, {
    '@jupyterlab/apputils-extension/notification.jupyterlab-settings': JSON.stringify({ fetchNews: 'false', checkForUpdates: false }),
    '@jupyterlab/apputils-extension/themes.jupyterlab-settings': JSON.stringify({ theme: 'JupyterLab Light' }),
    '@jupyterlab/notebook-extension/tracker.jupyterlab-settings': JSON.stringify({ codeCellConfig: { fontFamily: 'JetBrains Mono', fontSize: 14 } }),
  });
  const port = await freePort();
  const server = serve(
    '/opt/jupyter/bin/jupyter',
    [
      'lab',
      '--no-browser',
      '--ip=127.0.0.1',
      `--port=${port}`,
      '--IdentityProvider.token=',
      '--ServerApp.password=',
      '--ServerApp.disable_check_xsrf=True',
      `--notebook-dir=${ws}`,
      '--LabApp.news_url=',
      // window.jupyterapp, to place the output view
      '--LabApp.expose_app_in_browser=True',
    ],
    { log: path.join(work, 'jupyter.log'), cwd: ws, env: { JUPYTERLAB_SETTINGS_DIR: settings, JUPYTERLAB_WORKSPACES_DIR: path.join(work, 'workspaces'), JUPYTER_CONFIG_DIR: path.join(work, 'config'), JUPYTER_RUNTIME_DIR: path.join(work, 'runtime') } },
  );
  ctx.close = () => server.stop();
  await reachable(`http://127.0.0.1:${port}/api`);
  const page = await openPage(ctx, `http://127.0.0.1:${port}/lab/tree/plot.ipynb?reset`);
  await page.locator('.jp-Notebook .jp-Cell').first().waitFor({ timeout: 60000 });
  const kernelIdle = async () => (await page.locator('.jp-Notebook-ExecutionIndicator[data-status="idle"]').count()) && !(await page.locator('.jp-Dialog').count());
  // idle for a while: the kernel can restart once while the session settles
  let idleSince = 0;
  await until('kernel idle', async () => {
    if (!(await kernelIdle())) return (idleSince = 0);
    idleSince ||= Date.now();
    return Date.now() - idleSince > 2000;
  }, 60000);
  log('notebook open, kernel idle');
  await page.locator('.jp-Notebook .jp-Cell .jp-InputPrompt').first().click();
  await page.keyboard.press('Control+Enter');
  await until('cell run', () => page.locator('.jp-InputPrompt', { hasText: '[1]' }).count(), 60000);
  await until('kernel idle', kernelIdle, 60000);
  log('cells run');
  const first = page.locator('.jp-Notebook .jp-Cell').first();
  await first.locator('.jp-OutputArea-child').last().locator('.jp-OutputArea-prompt').click({ button: 'right', force: true });
  await page.locator('.lm-Menu-itemLabel', { hasText: 'Create New View for Cell Output' }).click();
  const view = page.locator('.jp-LinkedOutputView');
  await view.waitFor();
  // The view opens below the notebook; it goes beside it instead, and the
  // file browser closes to make room.
  await page.evaluate(() => {
    const app = window.jupyterapp;
    const widgets = [...app.shell.widgets('main')];
    const has = (cls) => (w) => w.node.classList.contains(cls) || !!w.node.querySelector(`.${cls}`);
    const view = widgets.find(has('jp-LinkedOutputView'));
    const nb = widgets.find(has('jp-NotebookPanel-notebook'));
    if (!view || !nb) throw new Error(`main area: ${widgets.map((w) => w.node.className).join(' | ')}`);
    app.shell.add(view, 'main', { mode: 'split-right', ref: nb.id });
    app.shell.collapseLeft();
  });
  // the cell's own copy of the output folds away
  await first.locator('.jp-Cell-outputCollapser').click();
  await first.locator('.jp-OutputArea').waitFor({ state: 'hidden' });
  // the notebook scrolled to keep the folded output in view
  await page.evaluate(() => document.querySelectorAll('.jp-NotebookPanel .jp-WindowedPanel-outer').forEach((e) => (e.scrollTop = 0)));
  await page.mouse.move(5, HEIGHT - 5);
  const frame = await view.locator('iframe').elementHandle().then((e) => e.contentFrame());
  await expectViewer('JupyterLab', () => [frame], { storedSize: true });
  await page.screenshot({ path: png });
  return {};
}
