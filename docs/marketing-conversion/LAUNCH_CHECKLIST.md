# Launch checklist

Nothing here has been done: no production setting, deployment or live data was touched.

## Read and confirm (owner)

- [ ] The three new pages' words, in Hungarian, English and Dutch (*Website texts*, group *Shop: solutions*, and `cta.*` / `home.build.open` in the website's own texts). They are starting copy written from what the shop already says; a native reader has not checked the Hungarian or Dutch.
- [ ] That each situation is one you take on: interactive, motion-rich and 3D work (digital experiences); online shops, portals and internal tools (business platforms); looking after and developing existing sites (maintenance).
- [ ] The business platforms page says that no online shop is in the portfolio yet. Change it when one is.
- [ ] Which Lab experiences and projects each page shows (`src/content/solutions.ts`).
- [ ] The four facts under "Good to know up front". "Prices come in a quote" disappears by itself once a price is published; check the others still describe how you work.

## Before deploying

- [ ] Build with `VITE_SITE_URL` set (the new pages are indexable only then, like every page) and confirm `npm run check:seo` lists them in the sitemap with their language alternates.
- [ ] Regenerate the texts list if words were changed in the code: `npm run catalog:seed-export` (a test fails when it is stale).
- [ ] This branch is based on `feature/analytics-growth`, not on the deployment branch: the PROMPT 39 checklist (migration 0020, backup) applies too.

## After deploying

- [ ] Open the five starting points from `/services` in each language, on a phone and a computer.
- [ ] On a phone, scroll a starting point's page, a package page and FULL EXPERIENCE: the bar appears after the first screen and steps aside at the closing band.
- [ ] With measurement on and accepted, use a button on a starting point's page and see it under *Business analytics → Landing pages → Buttons by page* ("today").
- [ ] With booking open, "Rather talk first?" offers the consultation; with booking closed, only the contact page.

## Later, with real traffic

- [ ] Read the *Landing pages* and *Visitor funnels* sections only once a starting point has a meaningful number of visits; the *Observations* section's minimum samples are a guide.
- [ ] Only then consider experiments (see [ARCHITECTURE.md](ARCHITECTURE.md#experiments-not-built)).
