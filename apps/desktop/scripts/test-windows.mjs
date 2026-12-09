import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

// Run after npm run build. An optional exe argument selects a packaged build.
const desktop = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const packaged = process.argv[2];
const profile = await mkdtemp(path.join(tmpdir(), 'organizer-desktop-test-'));
const source = path.join(profile, 'source');
let app;
try {
  await mkdir(source);
  await copyFile(path.join(desktop, 'build/icon.png'), path.join(source, 'sample.png'));
  app = await electron.launch({
    executablePath: packaged || path.join(desktop, 'node_modules/electron/dist/electron.exe'),
    args: ['--disable-backgrounding-occluded-windows', `--user-data-dir=${path.join(profile, 'chromium')}`, ...(packaged ? [] : [desktop])],
    env: { ...process.env, ORGANIZER_DATA_DIR: path.join(profile, 'data'), HF_HUB_OFFLINE: '1' },
    timeout: 90000,
  });
  const page = await app.firstWindow();
  await page.bringToFront();
  page.setDefaultTimeout(20000);
  const exceptions = [];
  page.on('pageerror', error => exceptions.push(error.name + ': ' + error.message));
  const connection = () => page.evaluate(() => window.organizerBridge.getConnectionInfo());
  const { baseUrl, token } = await connection();
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const sidebar = page.locator('#main-sidebar');
  const content = page.locator('.content-body');
  const card = content.locator('.photo-card');
  await content.getByText('添加你的照片和视频目录').waitFor();
  const stream = await fetch(baseUrl + '/api/events/stream', { headers, signal: AbortSignal.timeout(8000) });
  assert.ok(stream.ok && stream.headers.get('content-type').includes('text/event-stream'));
  const reader = stream.body.getReader();
  try {
    assert.match(new TextDecoder().decode((await reader.read()).value), /system.connected/);
  } finally {
    await reader.cancel();
  }
  assert.ok((await fetch(baseUrl + '/api/sources', {
    method: 'POST', headers, body: JSON.stringify({ paths: [source] }),
  })).ok);
  assert.equal((await fetch(baseUrl + '/api/sources/scan', { method: 'POST', headers })).status, 202);
  await card.waitFor();
  assert.ok((await fetch(baseUrl + '/api/system/preferences', {
    method: 'PUT', headers, body: JSON.stringify({ grid_thumb_size: 180, density: 'compact', accent_color: '#7c3aed' }),
  })).ok);
  // A slow sidebar must not delay the authenticated gallery's first thumbnail.
  let releaseFacets;
  const sidebarReady = new Promise(resolve => { releaseFacets = resolve; });
  const facetsRoute = '**/api/gallery/facets';
  await page.route(facetsRoute, async route => {
    await sidebarReady;
    await route.continue();
  });
  const startupRequests = [];
  const recordTimeline = request => {
    if (new URL(request.url()).pathname === '/api/timeline') startupRequests.push(request);
  };
  page.on('request', recordTimeline);
  try {
    await Promise.all([page.waitForRequest(facetsRoute), page.reload()]);
    await card.locator('img').evaluate(img => img.decode());
    assert.equal(await page.locator('.library-zoom input').inputValue(), '180');
    assert.equal(await content.locator('.virtual-photo-row').first().evaluate(el => getComputedStyle(el).gap), '8px');
    assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--accent')), '#7c3aed');
    assert.equal(startupRequests.length, 1);
    assert.ok(await startupRequests[0].headerValue('authorization') === headers.Authorization);
  } finally {
    releaseFacets();
    await page.unrouteAll({ behavior: 'wait' });
    page.off('request', recordTimeline);
  }
  const search = page.locator('.search-input');
  const queries = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/timeline' && url.searchParams.has('q')) queries.push(url.searchParams);
  });
  const cdp = await page.context().newCDPSession(page);
  await search.focus();
  await cdp.send('Input.imeSetComposition', { text: 'lin', selectionStart: 3, selectionEnd: 3 });
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.ok(!queries.some(params => params.get('q') === 'lin'));
  await cdp.send('Input.insertText', { text: '林' });
  await content.locator('.library-empty').waitFor();
  assert.ok(queries.some(params => params.get('q') === '林' && params.get('search_mode') === 'auto'));
  const mode = page.getByRole('combobox', { name: '搜索方式' });
  await mode.selectOption('name');
  await search.fill('sample.png');
  await card.waitFor();
  assert.ok(queries.some(params => params.get('q') === 'sample.png' && params.get('search_mode') === 'name'));
  await mode.selectOption('text');
  await search.fill('unmatched');
  await content.locator('.library-empty').waitFor();
  await search.fill('');
  await card.waitFor();
  const paths = await page.evaluate(() => performance.getEntriesByType('resource').map(e => new URL(e.name).pathname));
  assert.ok(!paths.some(p => p.endsWith('/api/search') || p.includes('/MindMapView-')));
  for (const [label, marker] of [
    ['相册', '我的相册'], ['人物', '暂无已聚类人物'], ['地点足迹', '照片地图'],
    ['分类脑图', '.mindmap-stage'], ['标签', '照片标签 ·'], ['去重中心', '去重中心'],
    ['整理工作台', '整理工作台'], ['概览', '资料库概览'], ['设置', '系统设置'], ['图库', '.library-scroll'],
  ]) {
    await sidebar.locator('.nav-btn').filter({ has: page.getByText(label, { exact: true }) }).click();
    await (marker.startsWith('.') ? content.locator(marker) : content.getByText(marker).first()).waitFor();
  }
  for (const width of [1120, 1440]) {
    await app.evaluate(({ BrowserWindow }, width) => {
      BrowserWindow.getAllWindows()[0].setContentSize(width, 780);
    }, width);
    await page.waitForFunction(width => innerWidth === width, width);
    const media = await content.locator('.library-media-categories').boundingBox();
    const tools = await content.locator('.library-toolbar-tools').boundingBox();
    assert.ok(media && tools && tools.x + tools.width <= width + 1);
    assert.ok(media.x + media.width <= tools.x + 1 || media.y + media.height <= tools.y + 1);
  }
  for (const view of ['albums', 'library', 'tags', 'library']) {
    await sidebar.locator(`[data-page="${view}"]`).click();
  }
  await card.waitFor();
  const previousPage = page.getByRole('button', { name: '上一页面' });
  const nextPage = page.getByRole('button', { name: '下一页面' });
  assert.ok(await nextPage.isDisabled());
  await previousPage.click();
  await content.getByRole('heading', { name: /照片标签/ }).waitFor();
  await sidebar.getByText('设置', { exact: true }).click();
  await sidebar.locator('[data-page="library"]').click();
  await previousPage.click();
  await content.getByRole('heading', { name: '系统设置' }).waitFor();
  const settingsSearch = content.getByRole('searchbox', { name: '搜索设置' });
  await settingsSearch.fill('无匹配项-xyz');
  await content.getByText('没有匹配的设置项').waitFor();
  await content.getByRole('button', { name: '显示全部设置' }).click();
  await content.getByRole('button', { name: '整理与命名', exact: true }).click();
  assert.equal(await content.locator('.settings-card').count(), 1);
  assert.equal(await content.getAttribute('data-backward'), 'true');
  await nextPage.click();
  await card.waitFor();
  await previousPage.click();
  await sidebar.locator('[data-page="library"]').click();
  assert.ok(await nextPage.isDisabled());
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await content.evaluate(el => getComputedStyle(el).animationName), 'none');
  await page.emulateMedia({ reducedMotion: null });
  for (const command of ['按规则命名', '按范围整理', '模型配置', '检查更新']) {
    await page.getByRole('button', { name: '更多功能' }).click();
    await page.locator('.command-menu button').filter({ hasText: command }).click();
    await page.locator('.modal-dialog').waitFor();
    await page.locator('.modal-backdrop').click({ position: { x: 2, y: 2 } });
    await page.locator('.modal-dialog').waitFor({ state: 'hidden' });
  }

  // Restart only this test's authenticated sidecar. A new token must be used
  // by both normal requests and the event subscription after it comes back.
  assert.ok((await fetch(baseUrl + '/internal/shutdown', { method: 'POST', headers })).ok);
  await page.waitForFunction(async previous =>
    (await window.organizerBridge.getConnectionInfo()).token !== previous,
    token, { timeout: 60000 });
  await page.locator('.sidecar-banner').waitFor({ state: 'hidden', timeout: 60000 });
  await search.fill('unmatched');
  await content.locator('.library-empty').waitFor();
  await search.fill('');
  await card.waitFor();
  const next = await connection();
  await copyFile(path.join(source, 'sample.png'), path.join(source, 'second.png'));
  assert.equal((await fetch(next.baseUrl + '/api/sources/scan', {
    method: 'POST', headers: { Authorization: 'Bearer ' + next.token },
  })).status, 202);
  await card.nth(1).waitFor();
  for (const [failThumb, failPreview] of [[false, true], [true, false], [true, true]]) {
    const media = /\/api\/media\/[^/]+\/(thumb|preview)(\?|$)/;
    await page.route(media, route => {
      const isThumb = new URL(route.request().url()).pathname.endsWith('/thumb');
      return (isThumb ? failThumb : failPreview) ? route.fulfill({ status: 404 }) : route.continue();
    });
    // Reload to evict the renderer's in-memory decoded image from the previous case.
    await page.reload();
    await card.first().focus();
    await page.keyboard.press('Space');
    const preview = page.locator('.quicklook-card');
    if (failPreview) {
      await preview.getByText(failThumb ? '暂无法加载该图片预览' : '正在显示缩略图').waitFor();
    } else {
      await preview.locator('img[src*="/preview"][data-ready="true"]').waitFor();
    }
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'hidden' });
    assert.ok(await card.first().evaluate(el => el === document.activeElement));
    await page.unroute(media);
  }
  await copyFile(path.join(source, 'sample.png'), path.join(source, 'Screenshot_01.png'));
  assert.equal((await fetch(next.baseUrl + '/api/sources/scan', {
    method: 'POST', headers: { Authorization: 'Bearer ' + next.token },
  })).status, 202);
  await content.getByAltText('Screenshot_01.png').waitFor();
  await sidebar.locator('[data-page="albums"]').click();
  await content.getByRole('button', { name: /截图.*1 张照片.*自动收集/ }).click();
  await content.getByRole('heading', { name: '截图', exact: true }).waitFor();
  await content.getByAltText('Screenshot_01.png').waitFor();
  assert.equal(await card.count(), 1);
  await sidebar.locator('[data-page="tags"]').click();
  await search.fill('截图');
  await content.getByText('截图', { exact: true }).click();
  await content.getByAltText('Screenshot_01.png').waitFor();
  assert.equal(await card.count(), 1);
  console.log('Passed automatic screenshot album and tag navigation.');
  await sidebar.locator('[data-page="albums"]').click();
  await content.getByRole('button', { name: /截图.*自动收集/ }).click();
  await content.locator('.library-media-categories').getByRole('button', { name: '全部', exact: true }).click();
  // Optional camera fixture with a matching Apple identifier in Still.HEIC and Motion.MOV.
  if (process.argv[3]) {
    for (const name of ['Still.HEIC', 'Motion.MOV', 'regular.mp4']) {
      await copyFile(path.join(process.argv[3], name), path.join(source, name));
    }
    assert.equal((await fetch(next.baseUrl + '/api/sources/scan', {
      method: 'POST', headers: { Authorization: 'Bearer ' + next.token },
    })).status, 202);
    const selectKind = name => page.locator('.library-media-categories').getByRole('button', { name, exact: true }).click();
    await selectKind('实况');
    const preview = page.locator('.quicklook-card');
    await card.filter({ has: page.getByAltText('Still.HEIC') }).focus();
    await page.keyboard.press('Space');
    await preview.locator('img[src*="/preview"][data-ready="true"]').waitFor();
    assert.equal(await preview.locator('video').count(), 0);
    await preview.getByRole('button', { name: '播放实况视频' }).click();
    await page.waitForFunction(() => document.querySelector('.quicklook-card video')?.currentTime > 0);
    await preview.locator('video').evaluate(video => video.pause());
    await preview.getByRole('button', { name: '返回实况原图' }).click();
    await preview.locator('video').waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'hidden' });
    await selectKind('视频');
    await card.filter({ has: page.getByAltText('regular.mp4') }).focus();
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('.quicklook-card video')?.readyState >= 2);
    console.log('Passed HEIC preview, Live Photo motion playback and standalone video decoding.');
  }
  assert.deepEqual(exceptions, []);
  console.log('Passed desktop navigation, dialogs, gallery search, preview fallbacks, SSE refresh and sidecar recovery.');
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
