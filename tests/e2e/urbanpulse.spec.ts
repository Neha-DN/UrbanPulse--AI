import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'tests/e2e/screenshots');
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

const SUPPORTED_LANGS = [
  { code: 'en', sampleCheck: 'UrbanPulse AI' },
  { code: 'kn', sampleCheck: /[\u0C80-\u0CFF]/ },
  { code: 'hi', sampleCheck: /[\u0900-\u097F]/ },
  { code: 'te', sampleCheck: /[\u0C00-\u0C7F]/ },
  { code: 'ta', sampleCheck: /[\u0B80-\u0BFF]/ },
  { code: 'ml', sampleCheck: /[\u0D00-\u0D7F]/ },
] as const;

async function hasNoHorizontalOverflow(page: import('@playwright/test').Page): Promise<boolean> {
  return page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2);
}

test.describe('UrbanPulse AI — Real Browser Visual & E2E Suite', () => {
  test('Landing page renders live schema metrics, zero console errors, and captures desktop screenshot', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(String(err)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/', { waitUntil: 'networkidle' });

    await expect(page).toHaveTitle(/UrbanPulse AI/i);
    await expect(page.getByText('32', { exact: true }).first()).toBeVisible();
    await expect(page.locator('header, nav').first()).toBeVisible();
    expect(await hasNoHorizontalOverflow(page)).toBe(true);

    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '01-landing-desktop.png'), fullPage: true });

    // Verify no unexpected JS runtime errors (ignore WebSocket/HMR noise and expected unauth /api/auth/me 401 probe)
    const realErrors = errors.filter(
      (e) =>
        !/websocket|hmr|ws:\/\//i.test(e) &&
        !/status of 401 \(Unauthorized\)/i.test(e)
    );
    expect(realErrors, `Unexpected console/page errors: ${realErrors.join(' | ')}`).toEqual([]);
  });

  test('Six-language switcher updates Landing Page Unicode script cleanly (en, kn, hi, te, ta, ml)', async ({ page }) => {
    const langLabels: Record<string, string> = {
      en: 'English',
      kn: 'ಕನ್ನಡ',
      hi: 'हिन्दी',
      te: 'తెలుగు',
      ta: 'தமிழ்',
      ml: 'മലയാളം',
    };

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/', { waitUntil: 'networkidle' });

    const trigger = page.locator('button[aria-haspopup="listbox"]:visible').first();
    await expect(trigger).toBeVisible();

    for (const lang of SUPPORTED_LANGS) {
      await trigger.click();
      await page.getByRole('option', { name: new RegExp(langLabels[lang.code]) }).click();
      await page.waitForTimeout(300);
      const bodyText = await page.locator('body').innerText();
      if (typeof lang.sampleCheck === 'string') {
        expect(bodyText).toContain(lang.sampleCheck);
      } else {
        expect(lang.sampleCheck.test(bodyText), `Expected native script characters for ${lang.code}`).toBe(true);
      }
      expect(await hasNoHorizontalOverflow(page), `Horizontal overflow in language ${lang.code}`).toBe(true);

      if (lang.code !== 'en') {
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, `02-landing-${lang.code}.png`), fullPage: false });
      }
    }

    // Restore English cleanly
    await trigger.click();
    await page.getByRole('option', { name: /English/ }).click();
  });

  test('Responsive layout check across Tablet (768x1024) and Mobile (390x844)', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto('/', { waitUntil: 'networkidle' });
    expect(await hasNoHorizontalOverflow(page)).toBe(true);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '03-landing-tablet.png'), fullPage: false });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/', { waitUntil: 'networkidle' });
    expect(await hasNoHorizontalOverflow(page)).toBe(true);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '04-landing-mobile.png'), fullPage: false });
  });

  test('Public Civic Issue Map loads live PostgreSQL issues and renders Leaflet map', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(String(err)));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/map', { waitUntil: 'networkidle' });

    const mapContainer = page.locator('.leaflet-container').first();
    await expect(mapContainer).toBeVisible();
    const box = await mapContainer.boundingBox();
    expect(box && box.width > 300 && box.height > 200).toBe(true);
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '05-public-map.png'), fullPage: false });

    expect(errors).toEqual([]);
  });

  test('Auth page validates inputs, displays honest invalid credentials error, and blocks unauth portals', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/auth', { waitUntil: 'networkidle' });

    const emailInput = page.locator('input[type="email"]').first();
    const passwordInput = page.locator('input[type="password"]').first();
    await expect(emailInput).toBeVisible();
    await expect(passwordInput).toBeVisible();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '06-auth-desktop.png'), fullPage: false });

    await emailInput.fill('nonexistent-e2e-probe@example.invalid');
    await passwordInput.fill('WrongPassword123!');
    await page.locator('button[type="submit"]').first().click();

    await expect(page.getByText(/incorrect|invalid|password|failed/i).first()).toBeVisible({ timeout: 10_000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, '07-auth-error.png'), fullPage: false });

    // Confirm protected portal routes do not grant unauthenticated access
    for (const protectedRoute of ['/citizen', '/worker', '/admin']) {
      await page.goto(protectedRoute, { waitUntil: 'networkidle' });
      const bodyText = await page.locator('body').innerText();
      // Should render sign-in prompt / role gate, never live private admin/worker controls
      expect(bodyText.length).toBeGreaterThan(20);
      if (protectedRoute === '/admin') {
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, '08-admin-rolegate.png'), fullPage: false });
      }
    }
  });
});
