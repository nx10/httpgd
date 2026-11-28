// The README demo, beat by beat. Each beat waits for what it causes and
// checks it, then holds briefly. Holds are the only fixed times.

const GGPLOT = 'ggplot(mpg, aes(displ, hwy)) +\n  geom_point(aes(colour = class))';
const BASE = 'hist(faithful$waiting, col = "steelblue")';

export const storyboard = [
  {
    name: 'start httpgd',
    async run(d) {
      await d.sleep(600);
      await d.run('library(httpgd)', { seed: 1 });
      await d.run('hgd()', { seed: 2 });
      await d.sleep(250);
      await d.openViewer(await d.hgdUrl());
      await d.sleep(500);
    },
  },
  {
    name: 'ggplot2 plot',
    async run(d) {
      await d.run(GGPLOT, { seed: 3 });
      await d.expectPlot('1/1');
      await d.sleep(800);
    },
  },
  {
    name: 'resize: R redraws at the new size',
    async run(d) {
      const settle = async () => {
        await d.expectPlot('1/1');
        await d.sleep(500);
      };
      // terminal widths: wider (narrow viewer), narrow, back to the start
      const home = await d.stage('split');
      await d.drag([
        { to: d.width * 0.5, ms: 700, then: settle },
        { to: d.width * 0.25, ms: 900, then: settle },
        { to: home, ms: 500, then: settle },
      ]);
      await d.park();
    },
  },
  {
    name: 'base graphics plot',
    async run(d) {
      await d.run(BASE, { seed: 4 });
      await d.expectPlot('2/2');
      await d.sleep(800);
    },
  },
  {
    name: 'history',
    async run(d) {
      const first = d.viewer.getByRole('button').filter({ has: d.viewer.getByAltText('Plot thumbnail') }).first();
      await d.click(first);
      await d.expectPlot('1/2');
      await d.sleep(700);
    },
  },
  {
    name: 'export',
    async run(d) {
      const v = d.viewer;
      const bar = await d.toolbar();
      await d.click(bar.getByRole('button', { name: 'More actions' }));
      const item = v.getByRole('menuitem', { name: /^Export/ });
      await item.waitFor();
      await d.sleep(250);
      await d.click(item, { before: 200 });
      const dialog = v.getByRole('dialog', { name: 'Export Plot' });
      await dialog.waitFor();
      await d.until('export preview', () =>
        dialog.getByAltText('Export preview').evaluate((img) => img.complete && img.naturalWidth > 0),
      );
      await d.sleep(400);
      const [download] = await Promise.all([
        d.page.waitForEvent('download', { timeout: 10000 }),
        d.click(dialog.getByRole('button', { name: 'Download', exact: true })),
      ]);
      const file = download.suggestedFilename();
      if (!/^plot_.+\.svg$/.test(file)) d.fail(`unexpected download ${file}`);
      await d.stage('download', file);
      await d.sleep(800);
      await d.click(dialog.getByRole('button', { name: 'Close' }));
      await dialog.waitFor({ state: 'hidden' });
      await d.sleep(200);
    },
  },
  {
    name: 'back to the start',
    async run(d) {
      await d.park();
      await d.sleep(500);
      await d.stage('reset');
      await d.sleep(200);
    },
  },
];
