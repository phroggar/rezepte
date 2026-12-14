import { defineConfig, devices } from '@playwright/test';

// An iPhone at one device pixel per CSS pixel. Linux WebKit paints on the
// CPU, and at the iPhone's 3x every repaint blurs nine times the pixels of
// each card's shadow: on CI's four shared cores a frame took a second, and
// every click waited two frames for its target to hold still. No test here
// measures device pixels (the share image picks its own scale).
const iPhone = { ...devices['iPhone 15'], deviceScaleFactor: 1 };

// The verification run (mise run e2e-ci) proves a test at the local budget on
// one CPU; GitHub gets twice that. A green run pays nothing for the margin.
// Only the `motion` project runs this file; every other one ignores it.
const MOTION = /\/motion\.test\.ts$/;

const TEST_BUDGET = 30_000;
const EXPECT_BUDGET = process.env.CI ? 10_000 : 5_000;

// E2E tests run against the production binary (mise run e2e), which serves
// the SPA and the API on one origin. Override with E2E_BASE_URL for a dev server.
export default defineConfig({
	testDir: 'e2e',
	fullyParallel: true,
	forbidOnly: !!process.env.CI,
	// One retry tells a flake from a broken test in the report; either fails the run.
	retries: process.env.CI ? 1 : 0,
	failOnFlakyTests: !!process.env.CI,
	// Two browsers beside the service binary on a hosted runner's four cores.
	workers: process.env.CI ? 2 : undefined,
	timeout: TEST_BUDGET,
	// toPass has no budget of its own by default: it would retry until the test times out.
	expect: { timeout: EXPECT_BUDGET, toPass: { timeout: EXPECT_BUDGET } },
	// On CI the JSON report feeds scripts/flaky-summary.ts, which lists the
	// tests the retry saved in the job summary.
	reporter: process.env.CI
		? [['github'], ['json', { outputFile: 'playwright-results.json' }]]
		: 'list',
	use: {
		baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${process.env.RZP_BACKEND_PORT ?? 8060}`,
		// Recording every test cost a quarter more time under CI load; on CI only
		// the retry records, and mise run e2e-ci keeps a failing attempt's trace.
		trace: process.env.CI ? 'on-first-retry' : 'retain-on-failure',
		screenshot: 'only-on-failure',
		// One zone for the browser, the Playwright process and the binary
		// (mise/tasks/e2e.sh exports TZ=UTC): a laptop renders dates as CI does.
		timezoneId: 'UTC',
		// Motion off: a test checks where things land, not how they get there.
		// The `motion` project below runs the motion the product promises.
		reducedMotion: 'reduce',
		// A stub must see every request: no worker may answer first (WebKit
		// cannot route through one).
		serviceWorkers: 'block'
	},
	projects: [
		// A test tagged @mobile-only (a phone gesture or layout) skips here.
		{
			name: 'desktop',
			use: { ...devices['Desktop Chrome'] },
			grepInvert: /@mobile-only/,
			testIgnore: MOTION
		},
		// Only the files with a phone path of their own: the rest would run the
		// same steps again at 412px. cook-timers and source size their own
		// viewport; the others never ask isMobile. public-shares, link-preview,
		// mail and oidc change instance-wide settings or share test accounts,
		// so only one project runs them. A test tagged @desktop-only skips here.
		{
			name: 'mobile',
			use: { ...devices['Pixel 7'] },
			grepInvert: /@desktop-only/,
			testIgnore: [
				MOTION,
				/(cook-timers|notifications|tokens|source|locale|required-fields|transfer|sign-in-settings|smoke|titles|icons|lightbox-window|top-bar|public-shares|link-preview|ai-settings|mail|oidc|avatars|setup-links)\.test\.ts/
			]
		},
		// Safari draws the recipe card differently enough (fonts, pictures,
		// canvas size) to deserve its own run, and focuses no button on click,
		// which the step-time popover has to survive; only those tests pay for it.
		// share-pdf: Safari's refused share and its Share now. A test joins by
		// its tag @webkit-phone; the file list keeps out the overview's, which
		// the masonry projects run.
		{
			name: 'webkit',
			use: iPhone,
			testMatch: /(share-image|share-pdf|step-times|scan|scan-capsule)\.test\.ts/,
			grep: /@webkit-phone/,
			testIgnore: MOTION
		},
		// Safari 26.4 lays the overview out with native `grid-lanes`, the path
		// the Chromium projects (the JS fallback) never exercise, and scrolls
		// on its own terms while a focused card is held and let go of. A bare
		// card's marks run here too: WebKit once broke a title's two layers
		// differently. The 10 000px list guards the fallback's row cap, so it
		// stays off this native path. The held and let-go card tests sample
		// motion frame by frame and time out on a loaded Linux WebKit, so they
		// run on Chromium only until they check the settled page instead.
		// A test joins by its tag, so a rename never moves it.
		{
			name: 'webkit-masonry',
			use: iPhone,
			testMatch: /(recipes-overview|ingredient-search|overview-cost)\.test\.ts/,
			grep: /@webkit-phone/,
			testIgnore: MOTION
		},
		// The desktop card sizes on the same native path, and the narrow
		// row's focus scroll, which WebKit's own scroll to a focus cut short.
		// One device pixel per CSS pixel, like the iPhone above: at Desktop
		// Safari's 2x a loaded Linux WebKit took seconds per frame, and a
		// reload had not drawn the card size control after five.
		{
			name: 'webkit-desktop-masonry',
			use: { ...devices['Desktop Safari'], deviceScaleFactor: 1 },
			testMatch: /(recipes-overview|ingredient-search)\.test\.ts/,
			grep: /@webkit-desktop/,
			testIgnore: MOTION
		},
		// Motion on, the code paths most users run: the motion the product
		// promises, asserted as the animation the page declares and where it
		// settles, never as painted frames.
		{
			name: 'motion',
			use: { ...devices['Desktop Chrome'], reducedMotion: 'no-preference' },
			testMatch: MOTION
		},
		// The field gallery photographs every validated field for minutes; its
		// file is no *.test.ts, so only this project, which GALLERY=1 adds, runs it.
		...(process.env.GALLERY === '1'
			? [
					{
						name: 'gallery',
						use: { ...devices['Desktop Chrome'] },
						testMatch: /field-gallery\.ts$/
					}
				]
			: [])
	]
});
