// RStudio Server. hgd_view() hands the viewer URL to options(viewer), which
// RStudio shows in its Viewer pane (through its port proxy).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PLOT, log, sleep, writeFiles, freePort, expectViewer, sh } from '../common.mjs';
import { openPage, serve, reachable } from '../browser.mjs';

export const label = 'RStudio';
export const how = "hgd() and hgd_view(): httpgd's viewer in the Viewer pane.";

export function versions() {
  return { 'RStudio Server': sh('/usr/lib/rstudio-server/bin/rstudio-server version').split(' ')[0] };
}

const CODE = `library(httpgd)\nlibrary(ggplot2)\n\nhgd()\nhgd_view()\n\n${PLOT}\n`;

export async function shoot(ctx) {
  const { work } = ctx;
  const ws = path.join(work, 'project');
  const data = path.join(work, 'server');
  writeFiles(ws, {
    'plot.R': CODE,
    // opens plot.R in the editor once the IDE is up
    '.Rprofile': 'setHook("rstudio.sessionInit", function(newSession) rstudioapi::navigateToFile("plot.R"), action = "append")\n',
  });
  writeFiles(data, {
    'db.conf': `provider=sqlite\ndirectory=${data}/db\n`,
    'rsession.conf': `session-default-working-dir=${ws}\nsession-timeout-minutes=0\nsession-save-action-default=no\n`,
  });
  fs.mkdirSync(path.join(data, 'db'), { recursive: true });
  // RStudio's user config and state live in the work dir, not in the home.
  const home = {
    RSTUDIO_CONFIG_HOME: path.join(work, 'config', 'rstudio'),
    XDG_CONFIG_HOME: path.join(work, 'config'),
    XDG_DATA_HOME: path.join(work, 'data'),
    XDG_CACHE_HOME: path.join(work, 'cache'),
    // rserver keeps its session RPC key under $HOME/.cache regardless
    HOME: path.join(work, 'home'),
  };
  fs.mkdirSync(home.HOME, { recursive: true });
  writeFiles(home.RSTUDIO_CONFIG_HOME, {
    'rstudio-prefs.json': JSON.stringify(
      {
        editor_theme: 'Textmate (default)',
        font_size_points: 10,
        server_editor_font_enabled: true,
        server_editor_font: 'JetBrains Mono',
        show_panel_focus_rectangle: false,
        restore_last_project: false,
        load_workspace: false,
        save_workspace: 'never',
        always_save_history: false,
        check_for_updates: false,
        show_help_tooltip_on_idle: false,
      },
      null,
      2,
    ),
  });

  const port = await freePort();
  const server = serve(
    ctx,
    '/usr/lib/rstudio-server/bin/rserver',
    [
      `--server-user=${os.userInfo().username}`,
      '--auth-none=1',
      '--www-address=127.0.0.1',
      `--www-port=${port}`,
      '--server-daemonize=0',
      `--server-data-dir=${data}/run`,
      `--server-pid-file=${data}/rserver.pid`,
      `--database-config-file=${data}/db.conf`,
      `--secure-cookie-key-file=${data}/cookie`,
      `--rsession-config-file=${data}/rsession.conf`,
    ],
    // with auth-none, RStudio signs in $USER
    { log: path.join(work, 'rserver.log'), cwd: ws, env: { USER: os.userInfo().username, ...home } },
  );
  const url = `http://127.0.0.1:${port}/`;
  await reachable(server, url);
  const page = await openPage(ctx, url);
  const editor = page.locator('.ace_editor .ace_line', { hasText: 'geom_point' });
  await editor.waitFor({ timeout: 120000 });
  log('editor shows plot.R');
  await sleep(2000);
  // the Environment pane gives its height to the Viewer
  await page.getByRole('button', { name: 'Minimize TabSet1' }).click();
  await editor.click({ force: true });
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Control+Enter');
  await page.keyboard.press('Control+End');
  await expectViewer('RStudio', () => page.frames());
  await ctx.screenshot(page);
  return {};
}
