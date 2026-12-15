/**
 * P0 end-to-end smoke test in real Chrome with a 390x844 touch viewport.
 * Requires the API + Web dev servers to be running and a fresh demo game.
 * Usage: node scripts/e2e-p0.mjs <gameId> [fenceLat,fenceLng]
 */
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const gameId = process.argv[2];
if (!gameId) {
  console.error('Usage: node scripts/e2e-p0.mjs <gameId> [fenceLat,fenceLng]');
  process.exit(1);
}
const [fenceLat, fenceLng] = (process.argv[3] ?? '31.231929,121.473700')
  .split(',')
  .map(Number);
const baseUrl = process.env.WEB_BASE_URL ?? 'http://localhost:5173';
const gameUrl = `${baseUrl}/?game=${gameId}`;
const shotDir =
  process.env.SHOT_DIR ?? 'C:\\Users\\xuyin\\AppData\\Local\\Temp\\opencode\\p0-shots';
mkdirSync(shotDir, { recursive: true });

const chromePath =
  process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const browser = await chromium.launch({
  executablePath: chromePath,
  headless: true,
});

const consoleErrors = [];
const pageErrors = [];

async function newMobileContext(name) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    geolocation: { latitude: fenceLat, longitude: fenceLng, accuracy: 12 },
    permissions: ['geolocation'],
  });
  const page = await context.newPage();
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(`[${name}] ${message.text()}`);
  });
  page.on('pageerror', (error) => pageErrors.push(`[${name}] ${error.message}`));
  page.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText ?? 'failed';
    if (request.url().includes('cartocdn') || request.url().includes('openstreetmap')) {
      console.log(`[${name}] map request failed: ${failure} ${request.url().slice(0, 90)}`);
    }
  });
  return { context, page, name };
}

async function shot(page, filename) {
  await page.screenshot({ path: `${shotDir}\\${filename}`, fullPage: false });
  console.log(`screenshot: ${filename}`);
}

try {
  // Primary browser --------------------------------------------------------
  const A = await newMobileContext('A');
  await A.page.goto(gameUrl, { waitUntil: 'domcontentloaded' });
  await A.page.locator('.claim-candidate').first().waitFor({ timeout: 15000 });
  await A.page.getByRole('button', { name: '认领「曹操」' }).click();
  await A.page.waitForSelector('.bottom-drawer', { timeout: 15000 });
  await A.page.waitForSelector('.maplibregl-canvas', { timeout: 15000 });
  await A.page.getByText('初平元年 · 春').first().waitFor({ timeout: 10000 });
  console.log('A: claimed via GPS and entered map');
  await A.page.waitForTimeout(1500); // let map style / tiles paint
  await shot(A.page, '01-map-shell.png');
  if (process.env.DEBUG_MARKERS) {
    const markers = await A.page.evaluate(() =>
      Array.from(document.querySelectorAll('.map-marker')).map((el) => ({
        label: el.getAttribute('aria-label'),
        rect: el.getBoundingClientRect().toJSON(),
        glyph: el.firstElementChild?.getBoundingClientRect().toJSON(),
        transform: el.style.transform,
      })),
    );
    console.log(JSON.stringify(markers, null, 2));
  }

  // Select a city marker -> bottom drawer detail
  await A.page.locator('.city-marker[aria-label^="许昌"]').click();
  await A.page.waitForSelector('.entity-detail');
  await A.page.getByRole('heading', { name: '许昌' }).waitFor();
  await shot(A.page, '02-city-drawer.png');

  // Select own unit -> "下达指令" only appears for own unit
  await A.page.locator('.bottom-drawer .entity-row', { hasText: '夏侯惇部' }).click();
  await A.page.getByRole('button', { name: '下达指令' }).waitFor();
  await shot(A.page, '03-unit-drawer.png');
  await A.page.getByRole('button', { name: '下达指令' }).click();
  await A.page.locator('.orders-panel').waitFor();
  await A.page.getByRole('button', { name: '确认全部指令' }).waitFor();

  // Back to overview
  await A.page.getByRole('tab', { name: '世界' }).click();
  await A.page.getByRole('heading', { name: '天下大势' }).waitFor();

  // Open device sheet and generate a pairing code
  await A.page.getByRole('button', { name: '可信设备' }).click();
  await A.page.getByRole('dialog', { name: '可信设备' }).waitFor();
  await A.page.getByRole('button', { name: '生成配对码' }).click();
  const codeLocator = A.page.locator('.pairing-code-value');
  await codeLocator.waitFor({ timeout: 10000 });
  const pairingCode = (await codeLocator.textContent())?.trim();
  if (!pairingCode) throw new Error('no pairing code');
  console.log('A: pairing code issued', pairingCode);
  await shot(A.page, '04-device-sheet-pairing.png');

  // Second browser: fresh IndexedDB, same location -> claim must fail, then redeem code
  const B = await newMobileContext('B');
  await B.page.goto(gameUrl, { waitUntil: 'domcontentloaded' });
  await B.page.getByText('当前位置没有命中任何可认领的').waitFor({ timeout: 15000 });
  console.log('B: claim correctly unavailable for consumed fence');
  await shot(B.page, '05-second-browser-claim-failed.png');

  await B.page.locator('#pairing-code').fill(pairingCode);
  await B.page.getByRole('button', { name: '绑定此浏览器' }).click();
  await B.page.waitForSelector('.bottom-drawer', { timeout: 15000 });
  await B.page.waitForSelector('.maplibregl-canvas', { timeout: 15000 });
  await B.page.getByText('初平元年 · 春').first().waitFor();
  console.log('B: paired into the same player via one-time code');
  await B.page.waitForTimeout(800);
  await shot(B.page, '06-second-browser-bound.png');

  // A should learn about the new trusted device over SSE (live invalidation)
  await A.page.waitForFunction(
    () => document.querySelectorAll('.device-row').length === 2,
    undefined,
    { timeout: 10000 },
  );
  console.log('A: device list refreshed via SSE to 2 devices');
  await shot(A.page, '07-first-browser-two-devices.png');

  // Revoke the second device from A
  const secondRow = A.page.locator('.device-row').filter({ hasNotText: '当前设备' });
  await secondRow.getByRole('button', { name: '撤销' }).click();
  await A.page.getByRole('dialog', { name: '撤销这台设备？' }).getByRole('button', { name: '确认撤销' }).click();
  await A.page.waitForFunction(
    () => document.querySelectorAll('.device-row').length === 1,
    undefined,
    { timeout: 10000 },
  );
  console.log('A: second device revoked');

  // B is kicked back to onboarding with the revocation notice
  await B.page.getByText('此设备已被撤销').waitFor({ timeout: 10000 });
  await B.page.locator('#pairing-code').waitFor();
  console.log('B: returned to onboarding after revocation');
  await shot(B.page, '08-revoked-device-back-to-onboarding.png');

  // Close the sheet, reload A: the bound device is still recognized outside its fence
  await A.page.getByRole('button', { name: '关闭设备面板' }).click();
  await A.page.reload({ waitUntil: 'domcontentloaded' });
  await A.page.waitForSelector('.bottom-drawer', { timeout: 15000 });
  await A.page.getByText('初平元年 · 春').first().waitFor({ timeout: 10000 });
  console.log('A: still recognized after reload');
  await shot(A.page, '09-primary-reloaded-still-bound.png');

  // Gate copy screenshot: simulate denied permission in a fresh context
  const C = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
  });
  await C.addInitScript(() => {
    const originalQuery = navigator.permissions?.query?.bind(navigator.permissions);
    if (originalQuery) {
      navigator.permissions.query = (descriptor) =>
        descriptor && descriptor.name === 'geolocation'
          ? Promise.resolve({ state: 'denied', onchange: null, addEventListener() {}, removeEventListener() {} })
          : originalQuery(descriptor);
    }
    navigator.geolocation.getCurrentPosition = (_ok, error) => {
      error?.({ code: 1, message: 'User denied Geolocation' });
    };
  });
  const denied = await C.newPage();
  await denied.goto(gameUrl, { waitUntil: 'domcontentloaded' });
  await denied.getByText('定位权限被拒绝').waitFor({ timeout: 10000 });
  console.log('C: denied gate shown without map');
  await shot(denied, '10-location-denied-gate.png');
  await C.close();

  console.log(JSON.stringify({ ok: true, consoleErrors, pageErrors }, null, 2));
  // 409/401 resource logs are expected for the consumed-fence claim and the
  // revoked-device reconnect; anything else in console errors is unexpected.
  const unexpectedConsole = consoleErrors.filter(
    (line) => !/status of (409|401)/.test(line),
  );
  if (unexpectedConsole.length > 0 || pageErrors.length > 0) {
    console.error('Unexpected console/page errors were recorded (see above).');
    process.exitCode = 1;
  }
} finally {
  await browser.close();
}
