/**
 * Captures portfolio screenshots of the main flow:
 * designer -> order summary -> Stripe Checkout (test mode) -> confirmation.
 *
 *   pnpm dev                    # in another terminal
 *   pnpm screenshots --login    # once: log in by hand, the session is saved
 *   pnpm screenshots
 *
 * BASE_URL overrides the target (default http://localhost:3000).
 * Without a saved login only the first two screens are captured.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright';
import sharp from 'sharp';

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:3000';
const AUTH_FILE = '.auth/state.json';
const OUT_DIR = 'screenshots';
const VIEWPORT = { width: 1440, height: 900 };

// Dev-only indicators, toasts and motion have no place in a portfolio shot
const CLEAN_CSS = `
  nextjs-portal, #__next-build-watcher, [data-nextjs-toast],
  [data-sonner-toaster] { display: none !important; }
  *, *::before, *::after {
    transition: none !important;
    animation: none !important;
    caret-color: transparent !important;
  }
`;

/** Original artwork drawn in code, so no personal or licensed photo is needed */
async function createSampleImage() {
  const width = 1200;
  const height = 2400;

  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  const stars = Array.from({ length: 140 }, () => {
    const radius = (random() * 3 + 1).toFixed(1);
    return `<circle cx="${random() * width}" cy="${random() * 1000}" r="${radius}" fill="#fff" opacity="${(random() * 0.6 + 0.3).toFixed(2)}"/>`;
  }).join('');

  const ridge = (baseline: number, amplitude: number, fill: string) => {
    let path = `M0 ${height} L0 ${baseline}`;
    for (let x = 0; x <= width; x += 150) {
      path += ` L${x} ${baseline - random() * amplitude}`;
    }
    return `<path d="${path} L${width} ${height} Z" fill="${fill}"/>`;
  };

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#1b1145"/>
        <stop offset="0.3" stop-color="#5b2a86"/>
        <stop offset="0.52" stop-color="#d9467a"/>
        <stop offset="0.7" stop-color="#ffb457"/>
      </linearGradient>
      <linearGradient id="sun" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#fff3b0"/>
        <stop offset="1" stop-color="#ff7a59"/>
      </linearGradient>
    </defs>
    <rect width="100%" height="100%" fill="url(#sky)"/>
    ${stars}
    <circle cx="600" cy="1280" r="270" fill="url(#sun)"/>
    ${ridge(1560, 320, '#8b3a7c')}
    ${ridge(1780, 260, '#5a2668')}
    ${ridge(2000, 210, '#341850')}
    ${ridge(2220, 150, '#170c2e')}
  </svg>`;

  const path = join(tmpdir(), 'pixie-cases-sample.png');
  await sharp(Buffer.from(svg)).png().toFile(path);
  return path;
}

async function settle(page: Page) {
  // Stripe Checkout never stops polling, so don't wait for idle forever
  await page
    .waitForLoadState('networkidle', { timeout: 15_000 })
    .catch(() => {});
  // Only our own pages: overriding motion stops Stripe's iframe from resizing
  if (page.url().startsWith(BASE_URL)) {
    await page.addStyleTag({ content: CLEAN_CSS });
  }
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      Array.from(document.images, (img) => img.decode().catch(() => {}))
    );
  });
}

async function capture(page: Page, index: number, label: string) {
  await page.mouse.move(0, 0); // no hover states in the shot
  await settle(page);
  const path = `${OUT_DIR}/pixie-cases-${index}.png`;
  await page.screenshot({ path, animations: 'disabled' });
  console.log(`saved ${path} (${label})`);
}

async function login() {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ viewport: null });
  const page = await context.newPage();

  await page.goto(`${BASE_URL}/api/auth/login`);
  console.log('Log in in the browser window (waiting up to 10 minutes)...');

  await page
    .getByRole('link', { name: 'Sign out' })
    .waitFor({ timeout: 10 * 60_000 });

  mkdirSync('.auth', { recursive: true });
  await context.storageState({ path: AUTH_FILE });
  console.log(`Logged in. Session saved to ${AUTH_FILE}`);
  await browser.close();
}

async function designCase(page: Page) {
  const image = await createSampleImage();

  // A file chosen before the page is interactive is silently ignored, which
  // can happen on the dev server's first compile, so try again if needed
  for (let attempt = 1; ; attempt++) {
    await page.goto(`${BASE_URL}/configure/upload`);
    await page.waitForLoadState('networkidle');
    await page.locator('input[type=file]').setInputFiles(image);

    try {
      await page.waitForURL(/\/configure\/design\?id=/, { timeout: 45_000 });
      break;
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }

  // Pick non-default options so the price and selections are visible
  await page.getByRole('combobox').click();
  await page.getByRole('menuitem', { name: 'iPhone 15' }).click();
  await page.getByRole('radio', { name: /Soft Polycarbonate/ }).click();
  await page.getByRole('button', { name: 'Continue' }).scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
  await page.getByAltText('your image').waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
}

async function summary(page: Page) {
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/configure\/preview\?id=/, { timeout: 90_000 });
  await page.getByRole('button', { name: /Check out/ }).waitFor();
  await settle(page);
  // Confetti is driven by JavaScript, so wait for it to finish falling
  await page.waitForTimeout(5_000);
  // Bring the whole order, including the checkout button, into view
  await page
    .getByRole('button', { name: /Check out/ })
    .evaluate((button) => button.scrollIntoView({ block: 'end' }));
}

/** Stripe renders the whole checkout form inside one of its own iframes */
async function findStripeForm(page: Page) {
  for (let attempt = 0; attempt < 60; attempt++) {
    for (const frame of page.frames()) {
      const found = await frame
        .locator('#linkAuthentication-emailInput')
        .count()
        .catch(() => 0);
      if (found) return frame;
    }
    await page.waitForTimeout(500);
  }
  throw new Error('Stripe checkout form did not appear');
}

async function fillStripeCheckout(page: Page) {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.getByRole('button', { name: /Check out/ }).click();
  await page.waitForURL(/checkout\.stripe\.com/, { timeout: 90_000 });

  // Refuse to type anything unless this is a test-mode session
  if (!page.url().includes('/cs_test_')) {
    throw new Error('Checkout session is not in Stripe test mode, aborting');
  }

  const form = await findStripeForm(page);
  const shipping = (field: string) =>
    form.locator(`#shippingAddress-${field}Input`);

  await form
    .locator('#linkAuthentication-emailInput')
    .fill('test.customer@example.com');
  await shipping('name').fill('Alex Morgan');
  await shipping('country').selectOption('MA');
  await shipping('addressLine1').fill('12 Example Street');
  await shipping('postalCode').fill('20000');
  await shipping('locality').fill('Casablanca');

  // Stripe's public test card, never a real one
  await form.locator('#payment-numberInput').fill('4242 4242 4242 4242');
  await form.locator('#payment-expiryInput').fill('12 / 34');
  await form.locator('#payment-cvcInput').fill('123');

  const saveInfo = form.locator('#payment-linkOptInInput');
  if (await saveInfo.isChecked().catch(() => false)) {
    await saveInfo.uncheck({ force: true });
  }

  // The "Sandbox" badge is a test-mode banner, not part of the design
  await page
    .getByText('Sandbox', { exact: true })
    .evaluate((badge) => (badge.style.visibility = 'hidden'))
    .catch(() => {});

  const payButton = form.getByTestId('payment-form-submit-button');
  await form
    .locator('#payment-cvcInput')
    .evaluate((input) => (input as HTMLElement).blur());

  // Scroll only as far as needed to show the whole Pay button
  await page.evaluate(() => window.scrollTo(0, 0));
  const box = (await payButton.boundingBox())!;
  await page.evaluate(
    (distance) => window.scrollTo(0, Math.max(0, distance)),
    box.y + box.height + 24 - VIEWPORT.height
  );

  return payButton;
}

async function main() {
  if (process.argv.includes('--login')) return login();

  mkdirSync(OUT_DIR, { recursive: true });
  const loggedIn = existsSync(AUTH_FILE);

  // Without the forced scale factor, headless Chromium only paints part of
  // Stripe's cross-origin iframe at deviceScaleFactor 2
  const browser = await chromium.launch({
    channel: 'chromium',
    args: ['--force-device-scale-factor=2'],
  });
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
    locale: 'en-US',
    storageState: loggedIn ? AUTH_FILE : undefined,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60_000);

  try {
    await designCase(page);
    await capture(page, 1, 'case designer');

    await summary(page);
    await capture(page, 2, 'order summary');

    if (!loggedIn) {
      console.log('No saved login: run with --login to capture checkout.');
      return;
    }

    const payButton = await fillStripeCheckout(page);
    await capture(page, 3, 'Stripe Checkout, test mode');

    await payButton.click();
    await page.waitForURL(/\/thank-you/, { timeout: 90_000 });
    await page
      .getByText('Your case is on the way!')
      .waitFor({ timeout: 60_000 });
    await settle(page);
    // Make sure the case mockup is not cut off at the bottom
    await page
      .getByAltText('phone', { exact: true })
      .evaluate((mockup) =>
        window.scrollBy(
          0,
          Math.max(0, mockup.getBoundingClientRect().bottom + 16 - innerHeight)
        )
      );
    await capture(page, 4, 'order confirmation');
  } catch (error) {
    await page.screenshot({ path: join(tmpdir(), 'pixie-cases-failure.png') });
    console.error(`Failed at ${new URL(page.url()).pathname.slice(0, 40)}`);
    throw error;
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
