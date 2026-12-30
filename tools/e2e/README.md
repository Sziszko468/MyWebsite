# End-to-end journeys and the security probe

Written for the PROMPT 15 integration pass. These run the **built website served by the real backend** (one process, one origin, a throw-away database, the `file` e-mail provider) in a real Chrome, and ask the running server questions over real HTTP. Nothing is mocked and nothing is sent anywhere: the server's "e-mails" are `.eml` files in a folder we read.

They are **not** part of `npm test` and Playwright is **not** a dependency of this project (the same convention as [`tools/audit`](../audit/README.md): a browser download of several hundred MB for a tool most contributors never run). Point `AUDIT_PLAYWRIGHT` at any installation, as the audit README describes. The project's own tests (Vitest: website, backend, administration) are what `npm test` runs.

## Set-up (all of it throw-away)

```bash
# 1. The website, built to talk to the backend on its own origin. On Windows Git Bash `VITE_API_URL=/` is rewritten to a path
#    (`C:/Program Files/Git/`) unless you also set MSYS_NO_PATHCONV=1: the forms then say they cannot send.
MSYS_NO_PATHCONV=1 VITE_API_URL=/ npm run build

# 2. A scratch backend that serves it, with e-mail written to files
export DATABASE_PATH=/tmp/e2e/app.sqlite APP_SECRET=<32+ random characters> APP_ENV=development PORT=8788
export EMAIL_PROVIDER=file EMAIL_FILE_DIR=/tmp/e2e/mail EMAIL_FROM='Controlled Chaos <notifications@example.test>'
export NOTIFY_TO=owner@example.test EMAIL_REPLY_TO=hello@example.test STATIC_DIR="$PWD/dist"
ADMIN_PASSWORD=<a test password> npm run server:cli -- admin create admin@example.test admin
node --disable-warning=ExperimentalWarning server/src/main.ts &
```

## Journeys

```bash
export AUDIT_PLAYWRIGHT=/path/to/node_modules/playwright
node tools/e2e/journeys.cjs --base=http://127.0.0.1:8788 --mail=/tmp/e2e/mail \
     --email=admin@example.test --password=<the test password> [--only=A,B,C,D,E] [--out=<dir>] [--verbose]
```

| Journey | Path | What it asserts |
| --- | --- | --- |
| **A** Recruiter | homepage (first visit) → the intro opens and is entered → About → a project from Selected work → Back/Forward → the contact page | the intro opens once and not again on in-app navigation or a refresh; the language switch keeps the page; the project page names its technology; the contact page offers a way to write; the theme switch flips the page and survives a reload; no console error |
| **B** Client | homepage → Services → a service → a package → cart (survives a refresh) → the six-step request builder → send | no price anywhere on the shop landing; the API answers 201 before the page claims success; the owner's notification is written with the configured sender, the owner as recipient and the **visitor as Reply-To (never as sender)**, as multipart plain + HTML; **no** e-mail goes to the visitor while confirmations are off |
| **C** Administrator | a visitor writes (public form) → wrong password refused → sign in → dashboard → open the message → change status + note → reload (persisted) → delete asks for confirmation (cancelled) → the quote request from B → status + note → the dashboard's numbers are re-counted from the lists → edit a **service description** → the public catalogue API serves it → (`--rebuild --repo=<path>`) `catalog:pull` + a production build put it on the public page | server-side state, not just the screen; the dashboard equals the database per status; the destructive action asks first; the documented "edits reach the website at its next build" really works, including the services' texts |
| **D** Mobile | a 390×844 touch phone: intro → no sideways scroll → the menu (Escape closes) → a project → Services → cart → builder → send | the same path works with touch; nothing overflows |
| **E** Hidden racing experience | the Lab → N F S U 2 (desktop) or a tap on the red full stop (phone) → loading state → the fallback screen → exit → open again → Escape; reduced motion | OPEN NFSU2 is a `target=_blank rel="noopener noreferrer"` link to `https://nfsu2.xyz/`, 48 px tall; no `iframe`; **nothing is requested from nfsu2.xyz and the page never navigates away**; Tab stays on the two choices; scrolling and focus are restored; no console error |

`--rebuild` rewrites `dist/` (the server serves it from disk, no restart) and removes the pulled catalogue afterwards (`catalog:pull -- --remove`), so the next build and the tests are not coloured by it.

Traps the journeys deal with, so nobody chases them again: after a navigation the **old page stays on screen** until the next one's code has arrived (React Router navigates in a transition), so "the URL changed" is not "the page changed" (the journeys wait for a different `document.title`); a headline can be momentarily empty while its words are revealed; the sign-in is limited to 10 per 15 minutes per address (restart the scratch server to clear it); the contact form is limited to 5 per 15 minutes per address.

## The portfolio's life (PROMPT 13.1)

```bash
node tools/e2e/cms-journey.cjs --base=http://127.0.0.1:8788 --email=admin@example.test --password=<the test password> [--out=<dir>] [--verbose]
```

One administrator creates a project through the administration's screens and the PUBLIC side is asked at every step what a visitor would see: sign in → the list shows what the website ships with → a new project saved as a **draft with one language only** → the draft is not in the public list, not at its address, not in the sitemap → the Publication tab lists what is missing and the server refuses to publish (422) → the language bar goes *incomplete / missing / missing* → *complete* after the three languages are written **by hand** → a thumbnail and two gallery pictures are uploaded (a 3200 × 2000 picture is made smaller in the browser: 3.6 MB → 62 kB) and described → an unchecked external link is stored but not public → the preview shows the saved draft with a banner and `noindex`, and shows nothing to a signed-out browser → publish (confirmed) → visible on the Work page and at its address in hu/en/nl **within the 30 s public cache** (the step prints how long it took) → featured → on the home page → moved up → unpublished (gone from list, home page and address; content kept) → published again → archived (out) → restored (a draft, not public) → duplicated → a cancelled delete deletes nothing → deleted. It needs a fresh scratch server for each run (the sign-in is limited to 10 per 15 minutes; the run signs in twice). The run **found a real bug** (the gallery's add button created an undefined item and the editor crashed) which is fixed and has a regression test.

## Shop 4.0: add-ons, the package finder and the project size guide (PROMPT 20)

```bash
node tools/e2e/shop4-journey.cjs --base=http://127.0.0.1:8788 --email=admin@example.test --password=<the test password> [--only=ABCDE|F|G] [--out=<dir>]
```

**`shop4-journey.cjs`** (PROMPT 20, Shop 4.0): scenarios **A** package and add-ons (only what the package lists, the rest explained, the live summary, a package change that takes add-ons off and says so, the cart saved, the request accepted), **B** the package finder (a suggestion with reasons, nothing sent, manual choice kept), **C** FULL EXPERIENCE (the project size guide, the answer changed, the administrator reads the size the server worked out), **D** language (three languages, the `cc_lang` cookie), **E** a phone at 390 and 320 px, **F** security over plain HTTP (unknown package, add-on the package does not list, a price in the request, missing fields, a repeat, an unknown answer or language), **G** the rate-limit burst. A and C send one request each and F sends about ten: run **ABCDE** on one fresh server, **F** on a server started with `RATE_LIMITS=false`, and **G** on a fresh server with the real limits (the form allows five requests per fifteen minutes per address).

## Shop 3.0: comparison and FULL EXPERIENCE (PROMPT 09.1)

```bash
node tools/e2e/shop-journey.cjs --base=http://127.0.0.1:8788 --email=admin@example.test --password=<the test password> [--out=<dir>]
```

Needs a **fresh** scratch server for every run (it signs in several times, the sign-in is limited to 10 per 15 minutes, and a server that an earlier run left with the offer unpublished starts the next run from a different state). Forty-one steps, in seven journeys, each asking the PUBLIC side what a visitor would see:

| Journey | Path | What it asserts |
| --- | --- | --- |
| **A** Desktop visitor | the shop's front page → the four-column comparison (headers, the "in every package" and "introduced with" groups, a cell's level in words as well as a mark, a feature's explanation) → select Grow → its package page (no price anywhere) → "Compare all packages" → Grow is still selected | what the table shows is what the seed says; no price; the selection survives the round trip |
| **B** Phone visitor | 390×844 touch: the tabs, arrow keys and Home, a swipe, a group opened, "Compare two packages" with and without "only the differences", back to one package; 320×640: no pair mode but all four tabs | the phone has its own component, not the table; the roving tabindex works; the pair mode is offered only where there is room |
| **C** FULL EXPERIENCE | the page (headline, 18+ stages, no price) → the band on the front page → the configurator: a required question refuses an empty answer, the answer survives Back, an optional question offers Skip, "Not sure yet" stands alone, a too short description is refused, then a real send with name, e-mail, company, Dutch as the preferred language and the acknowledgement | the request is accepted by the real backend (201, an `F-…` reference); the confirmation appears only after that |
| **D** Administrator: the request | sign in → Quote requests → the request from C is listed and marked FULL EXPERIENCE → its detail shows the company, the language asked for, every question with its answer, skipped ones marked, and the description | what the visitor chose is readable without the website |
| **E** Administrator: the comparison | the editor lists the tiers and 18+ features with their levels → an edit is a **draft** and does not reach the public page → publish → a new visitor sees it, in every language it was written in → a feature with a missing translation is refused on the field | a draft is not public; the server's rule is shown where it applies; the edit is put back at the end |
| **F** Administrator: FULL EXPERIENCE | edit the headline in three languages and add a budget range → save and publish → a new visitor sees the copy and the new option → unpublish → the website's own text returns and requests are not accepted meanwhile → put back as it was | the budget ranges are the administrator's; withdrawing the offer is honest |
| **G** Administrator on a phone | 390×844: both shop screens load without sideways scrolling, Publish is visible and Save is a tappable size | the editors are usable by thumb |

## Control Room AI (PROMPT 16)

`ai-journey.cjs` drives the floating assistant and the `/control-room` page in a real Chrome against the **built** site served by the real backend, whose model is a local stand-in for Anthropic's Messages API (`anthropic-standin.ts`). The real `@ai-sdk/anthropic` provider, the real streaming protocol, the real tools and the real database are in play; nothing is spent and nothing leaves the machine.

```bash
MSYS_NO_PATHCONV=1 VITE_API_URL=/ npm run build
node tools/e2e/anthropic-standin.ts 9911 &                       # prints its address; GET/DELETE /__requests shows or clears what it received
ANTHROPIC_API_KEY=test-key-not-real-0123456789abcdef ANTHROPIC_BASE_URL=http://127.0.0.1:9911/v1 STATIC_DIR=$PWD/dist \
  DATABASE_PATH=/tmp/e2e/app.sqlite APP_SECRET=<32+ characters> APP_ENV=development PORT=8788 node server/src/main.ts &
AUDIT_PLAYWRIGHT=/path/to/playwright node tools/e2e/ai-journey.cjs --base=http://127.0.0.1:8788 --standin=http://127.0.0.1:9911 \
  --email=admin@example.test --password=<the test password> [--out=<dir>]     # --out also saves a picture of every failing step
```

The stand-in can be told how to behave for **every** request while it runs (`POST /__control` with JSON, or `standIn.behaviour` in a test): `reportModel` is the model its replies name (default: the one asked for; another identifier, or `null` for none, shows what the assistant does when it is not Claude Haiku 5.5) and `failStatus` answers everything with an HTTP error (401, 402, 403, 404, 429, 5xx, 529). Otherwise it answers according to markers in the visitor's last message: `TOOL:<name>:<json>` makes the model call that tool, `FAIL:<status>` answers with an HTTP error, `SLOW` writes the answer word by word, and the "I approved the plan" sentences (in all three languages) make it call `submitApprovedQuoteRequest`. Everything else gets a plain answer. It never reproduces real model behaviour: this checks **our** code, not Haiku.

| | Steps |
| --- | --- |
| **0** Verification and activation (PROMPT 16.1) | the assistant starts off and the switch refuses → the Model and connection tab shows the required model, the key as set and no way to change the model → "Run connection test" sends exactly one request for `claude-haiku-5-5`, shows the model the provider named, and does **not** switch the assistant on → the administrator switches it on and the website offers it |
| **A** The floating assistant | the button appears when idle and no AI code or session exists before it is pressed → the panel opens with the cursor in the box, the welcome and six suggested questions → a streamed answer → Escape and focus → the same conversation again → "Open the full Control Room" shows the same conversation |
| **B** The page | three areas on a desktop → the conversation survives a reload → the button on another page opens the same conversation |
| **C** Stop, retry, copy, delete | stopping a long answer keeps what was written → copy and regenerate → a provider failure becomes a sentence with "Try again" and no provider text → deleting a conversation |
| **D** Plan and approval | the plan fills through the tool → the visitor edits it → sending validates name, e-mail and acknowledgement → after approval the request is sent and the reference shown → the provider never received the name or e-mail address → the administration lists the request, marked as written by the assistant |
| **E** Languages | the same conversation continues in Hungarian and Dutch and the model is told which language to answer in |
| **F** Switches | switching the assistant off removes the button and the page says so; an exhausted budget gives a friendly message; a welcome message and chips written in the administration replace the built-in ones |
| **G** The administration | the AI screen shows usage, tokens, cost (an estimate) and tools in charts with tables; the settings form saves and refuses a budget the server will not accept |
| **G2** The model cannot be verified (PROMPT 16.1) | a reply from another model is discarded and the visitor reads "The required AI model could not be verified." with a contact link → the assistant is unavailable, the page says so and the provider is not contacted → the administration shows the failure and the alert → a new test brings it back → an invalid key (401) is a failed test with its reason and no key or provider text on the page |
| **H** A phone | full-screen modal with the box visible → the keyboard shrinks the panel → the plan tab → the button rises above the shop's sticky bar → the page is one column with a drawer and a tab |

The assistant starts **switched off and unverified**, as in production, so the journey's first section is the administrator doing it in the browser. A script that needs a working assistant but is not about the activation (`audit-ai.cjs`) runs `node tools/e2e/ai-activate.cjs --base=… --email=… --password=…` first: it uses the administration's own API (connection test, then the switch).

It needs a fresh server (sign-in is limited to 10 per 15 minutes) and an administrator of a **throw-away database**; it changes the assistant's settings (and puts them back) and creates one quote request. This journey found a real defect: the second answer of a conversation was not being saved (its message id was empty), which is why steps D and E continue one conversation across several turns and a reload.

## Business analytics journey (PROMPT 32)

```bash
AUDIT_PLAYWRIGHT=/path/to/playwright node tools/e2e/analytics-journey.cjs --base=http://127.0.0.1:8793 --admin=admin@example.test:<password> --editor=editor@example.test:<password>
```

The analytics dashboard in a real Chrome against the **built** administration and a **fresh scratch backend** seeded with SYNTHETIC rows (`tools/audit/seed-analytics.mjs`): the screen shows the server's own figures; the project status filter marks every figure as filtered, not filtered (and why) or empty by definition (overview, projects, alerts, an unused filter in the address, the CSV `[filter-scope]`, Hungarian and Dutch); a period and the filters live in the address and survive a reload and the back button; a bad custom range is refused before the server is asked; hostile addresses are dropped or refused (422/404); the currency filter separates money; the three languages and their number formats; tab keyboard; drill-down opens the named page with the named filter; every chart has its table; alerts have a rule and a next step; the CSV is the section (byte order mark, period, zone, time, kinds, limits, nothing private); printing marks one section and cleans up; an editor does not see the AI section and cannot export it; nobody signed out can read or export anything.

## Visitor analytics journey (PROMPT 39)

```bash
MSYS_NO_PATHCONV=1 VITE_API_URL=/ VITE_ANALYTICS_ENDPOINT=first-party VITE_SITE_URL=https://example.test npm run build
AUDIT_PLAYWRIGHT=/path/to/playwright node tools/e2e/growth-journey.cjs --base=http://127.0.0.1:8788 --email=admin@example.test --password=<the test password> --db=<scratch>/app.sqlite [--out=<dir>]
```

The whole measurement path in a real Chrome against the **first-party build** served by a **fresh scratch backend** started with `ANALYTICS_COLLECTION=true` and `RATE_LIMITS=false` (everything comes from one address). 17 steps: nothing before consent; a campaign arrival, pages, a project button, a service, the Lab, a language switch, a quote request, a booking and a message, then exactly that in the administration; nothing private stored; declining and Global Privacy Control send nothing; with the collector aborted, failing or hanging the forms still work; withdrawal, a signed-in administrator, the privacy notice and 390/320 px phones. It changes the booking settings and creates records: **throw-away database only**.

## Conversion journey (PROMPT 40)

```bash
MSYS_NO_PATHCONV=1 VITE_API_URL=/ VITE_ANALYTICS_ENDPOINT=first-party VITE_SITE_URL=https://example.test npm run build
AUDIT_PLAYWRIGHT=/path/to/playwright node tools/e2e/conversion-journey.cjs --base=http://127.0.0.1:8788 --email=admin@example.test --password=<the test password> --db=<scratch>/app.sqlite [--out=<dir>]
```

The ways from a first page to a request in a real Chrome against the **first-party build** and a **fresh scratch backend** (`ANALYTICS_COLLECTION=true`, `RATE_LIMITS=false`). 13 steps: home block → service → package; the services page's five starting points → a starting point → the builder opens with the need and the package chosen → the request is sent; the other starting points' buttons; "Rather talk first?" → the consultation (booking opened through the administration); a project page's service strip; the Lab's and the Work page's way on; what the measurement stored (button names and pages, nothing typed, the suggested package not counted as a selection); the administration's *Landing pages* tab; the phone bar at 390 and 320 px; the keyboard and reduced motion; a visitor who declined sends nothing. It changes the booking settings and creates records: **throw-away database only**.

## Controlled AI automation journey (PROMPT 33)

```bash
AUDIT_PLAYWRIGHT=/path/to/playwright node tools/e2e/automation-journey.cjs --base=http://127.0.0.1:8790 --standin=http://127.0.0.1:9911 --email=admin@example.test --password=<the test password> --editor=editor@example.test --editor-password=<the editor's password> --db=<the scratch database> --mail=<the scratch mail directory> [--out=<dir>]
```

The approval-gated actions in a real Chrome against the **built** administration, the real backend (started with `AI_AUTOMATION_ENABLED=true` and `RATE_LIMITS=false`) and the local Anthropic stand-in, which plays the model from `TOOL:<name>:<json>` markers. 16 steps: the screen and its catalogue; a proposal made in the chat is a card that says nothing has been done and has no button, and "looks good" typed in the chat changes nothing; the decision page (why, before and after, side effects, history) and the approval reached by the keyboard; the second confirmation for a project moved to Completed; a replay refused; a record that changed after the proposal ends it with the reason in words; a rejection and a cancellation; closing consultation days; a proposal left waiting; the list, its filters in the address and a hand-edited address; an editor sees only their own and cannot get the consultation hours proposed; Hungarian and Dutch; tablet, phone and narrow phone in the light theme; no console error, the audit lines, the history's integrity. With `--db` the scratch database is read (read only) to prove what each decision wrote and did not write; with `--mail` it proves no e-mail was written. Nothing about the real model is proved.

## AI admin assistant journey (PROMPT 31)

```bash
AUDIT_PLAYWRIGHT=/path/to/playwright node tools/e2e/admin-assistant-journey.cjs --base=http://127.0.0.1:8790 --standin=http://127.0.0.1:9911   --email=admin@example.test --password=<the test password> --editor=editor@example.test --editor-password=<the editor's password>   --db=<the scratch database file> --mail=<the scratch mail folder> [--out=<dir>]
```

The read-only admin copilot in a real Chrome against the **built** administration, the real backend and the local Anthropic stand-in, which plays the model from `TOOL:<name>:<json>` markers (the real tools, permissions, schemas and database run; nothing is spent and nothing about the real model is proven). Needs a **fresh** scratch backend started with `RATE_LIMITS=false`, with an administrator **and** an editor, and the model **not yet verified** (it checks the unavailable state first, then verifies the model and switches the admin assistant on through the AI screen's own switch). Sections: **0** seed (a customer, two projects, a task, a quote request, a conversation with a private note), **A** unavailable and an unverified model blocks the switch, **B** the switch and the limits in the AI screen, **C** three parts side by side on a desktop and the privacy line, **D** a question, the answer, what was sent to the provider (model, instructions, 31 read tools, no key or address), a tool call with links to the records, the history and its search, **E** a report (labels, copy, download, print marking), a draft (nothing sent: no message and no e-mail written), a refused draft with a price, a quotation outline (no price, no quotation created), customer text as data and the private note never reaching the screen or the provider, no tool for sending or deleting, **F** a context (a project reaches itself, not its sibling; the refusal is identical to one for a record that does not exist; the business as a whole is out of context), **G** Dutch and Hungarian (the screen and the model's instruction), deleting a conversation (cancel keeps it; confirm removes its words from the database and leaves the numbers), clear conversation, **H** a provider failure and a retry (no provider detail on screen, the question stored once), the keyboard alone, a provider answering as another model switches the assistant off until the connection test is run again, **I** a phone at 390 and 320 px (one part at a time, the way between them, no sideways scrolling, every target at least 40 px), **J** an editor (uses it; cannot read the numbers or change the switch; the two administrators' conversations are invisible to each other) and a session that ends in the middle, **K** no console error and no key in the page.

## Project discovery journey (PROMPT 30)

```bash
AUDIT_PLAYWRIGHT=/path/to/playwright node tools/e2e/discovery-journey.cjs --base=http://127.0.0.1:8788 --standin=http://127.0.0.1:9911   --email=admin@example.test --password=<the test password> [--db=<the scratch database file>] [--out=<dir>]
```

The guided project discovery in a real Chrome against the **built** site, the real backend and the local Anthropic stand-in, which *plays the assistant* from `TOOL:<name>:<json>` markers (so the real tools, schemas, database and quote workflow run; nothing is spent and nothing about the real model is proven). Needs a fresh scratch backend started with `RATE_LIMITS=false`; it verifies the model and switches the assistant on through the administration's own API, and it creates one quote request. 38 steps in sections: **A** the assistant fills the discovery (proposals shown as unconfirmed; the visitor confirms, edits, rejects, restores, adds, skips; the assistant cannot overwrite what the visitor confirmed or wrote; a script in a title is only text), **B** the plan (generated, stale, regenerated, versions, an older version read only, a note kept through a regeneration, the assistant's own plan tools), **C** the review, the approval form, the quote request (what the model saw, what the administration lists, every change refused after sending), **D** a plan of suggestions only cannot be sent, **E** Hungarian and Dutch, **F** security (another session, another origin, a stale write, invalid and oversize input, SQL in an id, response headers), **G** deleting the conversation deletes the discovery (with `--db`, the five tables are read directly), **H** a phone (one tap from the chat, nothing scrolls sideways, every control at least 44 px, arrow keys on the tabs).

`ai-journey.cjs` still covers the older short plan form: its section D switches the discovery off through the administration and back on.

## Security probe

```bash
node tools/e2e/security-probe.mjs --base=http://127.0.0.1:8788 --email=admin@example.test --password=<the test password>
```

Restart the scratch server first (its rate limits live in memory). It checks, over plain HTTP: every route of the administration's API (35 paths × 5 methods) answers only 401/404/405 without a session; a wrong password and an unknown account get the same refusal; the public endpoints carry no private field; errors are plain JSON without stack, path or SQL; no cross-origin permission is given to a foreign origin or `null`; hostile text (script, SQL, spreadsheet formulas) is stored as text; after sign-in the cookie is `HttpOnly` + `SameSite=Strict`, a state change without the CSRF token or from a foreign origin is refused, list rows carry no address/content hashes, and a signed-out cookie stops working; a burst against the contact form is limited with a `Retry-After`. Since PROMPT 13.1 it also asks the content management: every new administration route answers only 401/404/405 without a session; the public portfolio and wording carry no private field; a real picture is accepted and served as an image with `nosniff` and `sandbox`, the same bytes are stored once, and an HTML page claiming to be a PNG, an SVG, a JPEG announced as a PNG, a 20000 × 20000 picture, an empty body and a body over the limit are all refused; a picture with a script glued on stays an inert image; nine path-traversal and odd-name attempts on `/media/…` are plain 404s; an upload without the CSRF token or from a foreign origin is refused; hostile text in a project title is stored exactly and a draft stays invisible; bad addresses (empty, capitals, slashes, `..`, reserved words), a `javascript:` link and an unknown category are refused with field errors; publishing an incomplete project is refused; the preview needs a session and its page carries no project data; a wording key that does not exist cannot be created and a 5000-character wording is refused; and the probe's own project and picture are deleted again.

## The quotation workflow (PROMPT 17)

```bash
node tools/e2e/quote-journey.cjs --base=http://127.0.0.1:8788 --mail=/tmp/e2e/mail --email=admin@example.test --password=<the test password> [--out=<dir>]
```

The scratch backend needs `PUBLIC_URL=http://127.0.0.1:8788` (the links in the e-mails point at it). A visitor on a 390 px phone builds a request (an invalid website is refused), sees the receipt (reference, date, summary, the private status link), the owner's notification and the visitor's confirmation are read from the `.eml` files; the administrator signs in, filters, opens the request, sets a priority, writes a quotation (the total is the server's whole-unit sum, with no VAT figure because none was confirmed) and sends it after a confirmation; the customer opens the secure link on a phone, is refused without the confirmation box, accepts; the page becomes a record, both sides were e-mailed once, no wording says a payment was made; the administrator sees *Accepted* (not *In progress*) and the history. 20 steps; needs a fresh server. A note that cost time: the site's brand ("Your Name") also matches `getByLabel('Your name')`, so the form's own fields are found by role and exact name.

## The whole life of a quotation (PROMPT 21)

```bash
node tools/e2e/quote-lifecycle-journey.cjs --base=http://127.0.0.1:8788 --mail=/tmp/e2e/mail --email=admin@example.test --password=<the test password> \
     [--customer-width=390] [--owner-language=hu] [--only=ABCDEFGHIJKLM] [--out=<dir>]
```

A fresh scratch backend each run (it creates requests and a quotation; the scratch backend needs `PUBLIC_URL`, the `file` e-mail provider and `NOTIFY_LANGUAGE` equal to `--owner-language`). **A** a customer asks for a package quote in the shop; **B** another sends a FULL EXPERIENCE request; **C** the administrator reviews both and filters the list by language; **D** writes the quotation in **Hungarian**, checks the **preview**, sends it; **E** the customer opens the secure link; **F** asks for a change and gets a **receipt** in Hungarian (what they typed escaped, nothing promised); **G** the administrator sends a **new version** (a new last day is required); **H** the old link says it no longer works and the customer accepts the final version after an explicit confirmation; **I** both sides are told once, in the right language; **J** the administrator sees Accepted (not started), the history with its actors, and the e-mails with their real state (nothing "delivered" without a provider); **K** the administrator **ends the customer's links** (the link answers 410, the history names who did it, a second click ends nothing); **L** a contact message becomes a quote request, once, with nobody e-mailed; **M** the new administration screens at 390 and 768 px. `--customer-width` is the width of every customer page (320, 360, 375, 390, 768, 1440 were run); a guard fails the journey if a word inside a button is broken in the middle. 32 steps; the administrator is always on a desktop except in **M**.

## Languages (PROMPT 18)

**`l10n-journey.cjs`**: the starting language by country, the saved choice, and the language of the Shop, in a real Chrome against `wrangler dev` (the real Workers runtime). 31 checks: HU/NL/DE/FR/US/`XX`/`T1` and a VPN exit, the Shop in each starting language (no English fallback sentence, no raw key), the configurator's validation message in each language, a manual choice that survives navigation, a refresh, a new tab and a different country, an explicit `/nl/` address that is not redirected, a crawler that is not redirected, and a forged `CF-IPCountry` header that is ignored.

```bash
npm run build
npx wrangler dev --port 8799 --var SIMULATE_COUNTRY:1     # SIMULATE_COUNTRY only exists on this command line, never in wrangler.jsonc
AUDIT_PLAYWRIGHT=/path/to/playwright node tools/e2e/l10n-journey.cjs http://127.0.0.1:8799
```

**`quote-languages-journey.cjs`**: a quote request completed on a 390 × 844 touch phone in each language, through the six-step builder and the FULL EXPERIENCE questionnaire (55 checks), against the built site served by the real backend (set it up as above; use `RATE_LIMITS=false` for the throw-away server, six requests exceed the sending limit of one address).

```bash
AUDIT_PLAYWRIGHT=/path/to/playwright node tools/e2e/quote-languages-journey.cjs --base=http://127.0.0.1:8788 --mail=<the mail folder>
```

The older `journeys.cjs` journey A now accepts `/hu/`, `/en/` or `/nl/` after `/` (without the edge Worker the starting language is the saved choice, else English).

## The three languages, end to end (PROMPT 23)

**`localization-journey.cjs`**: the whole website in Hungarian, English and Dutch in a real Chrome, against the built site served by the real backend. 37 checks in four groups: **A** every public page (29 routes × 3 languages, on a 1440 desktop and a 390 touch phone, 174 loads): status, `<html lang>`, a title that is not a key, no raw key or unfilled placeholder on screen, no words of another language (the `foreign` rule of `src/i18n/quality`, run on the rendered text; word lists shared in `foreignWords.json`), no sideways scroll, canonical / `hreflang` / `og:locale` that say the page's own language, and no request that leaves the site; **B** the switcher and the saved preference (the switch keeps the page, saves exactly one cookie only when chosen, a saved choice beats the default at `/`, an explicit `/hu/` address beats a saved choice, Back and Forward restore each page's language, the browser's own language is not a signal, a crawler is not redirected); **C** the 404 page in the language of the address, with status 404; **D** the country step on a second scratch server started with `COUNTRY_HEADER=CF-IPCountry` (the production path: Render behind Cloudflare): HU → `/hu/`, NL → `/nl/`, anything else or nothing → `/en/`, a saved choice beats the country, an address that names a language and a crawler are never redirected, the answer is `private, no-store`. The country header is one the script sends itself: **it proves the server's rule, not that Cloudflare's real header reaches Render.**

```bash
# two scratch backends serving dist/ (set up as above; the second with COUNTRY_HEADER=CF-IPCountry)
AUDIT_PLAYWRIGHT=/path/to/playwright node tools/e2e/localization-journey.cjs --base=http://127.0.0.1:8801 --country-base=http://127.0.0.1:8802 [--out=<result.json>]
```

`quote-lifecycle-journey.cjs` has one more step (E): the same secure quotation link opened under `/en/` must say, with `lang` attributes, that the quotation's own words are Hungarian while the page around them is English.

## Consultation booking (PROMPT 24)

**`portal-journey.cjs`** (PROMPT 25): the client portal in a real Chrome against the built site served by the real backend (a throw-away database, the `file` e-mail provider; addresses end `.test`). 29 checks in parts A to I, run at 1440, 768, 390 and 320 px: **A** the owner invites three customers (the e-mail holds the secret only after a `#`, in the customer's language); **B** sign-in (the page, a link asked for with a neutral answer, the confirm page that takes the secret out of the address bar and spends nothing until the button, the cookie's flags, nothing in browser storage, a spent link in a clean browser); **C** every page (overview, keyboard navigation with focus on the heading, projects, a project with milestones and timeline and no private note, empty states, an empty account); **D** a second customer asking for the first one's project sees the same answer as for a project that does not exist; **E** the profile, the notice to the old address, the devices, a deletion request and its withdrawal; **F** Hungarian and Dutch end to end; **G** headers, `noindex`, no foreign request, sign-out ends the session on the server; **H** the three administration screens; **I** axe (WCAG 2.2 AA and best practice) on every screen above. Needs a **fresh** scratch backend built with `VITE_API_URL=/`, `AUDIT_PLAYWRIGHT` and `AUDIT_AXE`: see `docs/client-portal/TEST_RESULTS.md`.

**`work-journey.cjs`** (PROMPT 26): the project work in a real Chrome against the built site served by the real backend. Parts **A** the owner's setup (a customer, a project, milestones one of which is hidden, five tasks one of which is private, a dependency, a request, a private note; the customer is e-mailed once), **B** the administration (the workspace, the board moved with the keyboard, a card that waits for another refused with the name of what it waits for, reordering, the list with a bulk move and its per-task answer, filters and search, the schedule, the milestones, the e-mails with their honest states, one task with a loop refused in words), **C** the customer (the overview's "needs you", the project's progress / tasks / schedule, the task page, the answer form with its errors, the confirmation with focus, changes requested, answering again, acceptance and the progress that follows), **D** what a customer must never see (every page and every API answer searched for the private marker words; another customer's "not found"), **E** Hungarian and Dutch end to end, **F** no console error from any page and axe (WCAG 2.2 AA and best practice) on every screen. Run at 1440, 1024, 768, 390 and 320 px against a **fresh** scratch backend built with `VITE_API_URL=/`; see `docs/project-management/TEST_RESULTS.md`.

```
node tools/e2e/work-journey.cjs --base=http://127.0.0.1:8821 --mail=<mail folder> --email=<admin> --password=<password> --width=1440
```

**`feedback-journey.cjs`** (PROMPT 27): feedback, approval and preview in a real Chrome against the built site served by the real backend. Parts **A** the owner's setup through the API (three customers, a website preview and a picture published; an `http://` and a `localhost` address refused), **B** the administration (the list, a deliverable made in the form, its draft previewed, publishing asks first), **C** the customer (the list, a **sandboxed frame** from an allowed origin, general feedback as a draft then sent, a marker placed with the mouse and one with the **keyboard alone**), **D** replies and resolution, a new version (the old one read-only), approval asked, **a tick required**, one exact version approved and its fingerprint in the owner's history, a new version that does **not** inherit it, **E** asking for changes and the e-mails (one per step), **F** what must never be seen (another customer's 404 on the page and for every write, no private field in any answer, the portal's headers and a `frame-src` that is exactly the allowed origin), **G** Hungarian and Dutch, **H** axe and the browser's console. 30 checks. The "preview website" and its picture are at `https://previews.example.test`, which does not exist: the script answers for it (`page.route`), so the page's own Content-Security-Policy decides what may be shown. It needs a **fresh** server, the site built with `VITE_API_URL=/` **and** `VITE_PREVIEW_ORIGINS=https://previews.example.test`, and the server started with `PREVIEW_ORIGINS=https://previews.example.test` (and `NOTIFY_LANGUAGE=en`, rate limits off).

```
node tools/e2e/feedback-journey.cjs --base=http://127.0.0.1:8841 --mail=<mail folder> --email=<admin> --password=<password> --width=1440 [--scheme=dark] [--reduced=1]
```

**`communication-journey.cjs`** (PROMPT 28): the client communication system in a real Chrome against the built site served by the real backend (a throw-away database and the `file` e-mail provider; every address ends in `.test`). Parts **A** the owner's setup through the API (three customers in English, Hungarian and Dutch, a project each, a published deliverable, customers allowed to start conversations), **B** the administration (the Communication center with real counts, a conversation started in the form, a reply, a private note drawn differently, an announcement that asks first, a status changed by hand with a stale screen told, the search reading private notes, the filters), **C** the customer (the badge in the navigation spoken in words, the inbox, a conversation read only after its messages were drawn, a double click that sends one message, earlier messages on request, a request for resolution, the project's activity feed and its events inline, a conversation started from a project, the e-mail choices by keyboard, the search), **D** what the customer must never see (a private note anywhere, another customer's conversation), **E** the e-mails (one per wait, in the customer's language, none with a word of what was written), **F** Hungarian and Dutch, **G** axe (WCAG 2.2 AA and best practice) and the browser's console. 25 checks. It needs a **fresh** server (every run creates customers and the e-mail counts are exact), the site built with `VITE_API_URL=/`, and the server started with `NOTIFY_LANGUAGE=en`.

```
AUDIT_PLAYWRIGHT=<path to playwright> AUDIT_AXE=<path to axe.min.js> node tools/e2e/communication-journey.cjs --base=http://127.0.0.1:8851 --mail=<mail folder> --email=<admin> --password=<password> --width=1440 [--scheme=dark] [--reduced=1] [--only=ABCDEFG] [--out=<dir>]
```

**`booking-journey.cjs`**: the consultation booking in a real Chrome against the built site served by the real backend (a throw-away database and the `file` e-mail provider; no real address). 40 checks in eight parts, run at 1440 and at 390 px: **A** closed until opened (every language says so, no calendar, `X-Robots-Tag: noindex`, not in the sitemap, the server refuses a booking); **B** the owner opens it **through the administration's own screens** (the four suggested types, a type refused without a length, weekly hours, the time zone and the switch); **C** a visitor books in Hungarian, English and Dutch (type, day, time, details, review, confirmation; the e-mail is in the same language, names the zone and carries a secure link; the owner is told once); **D** invalid data in each language with the first problem focused, a double click that makes one booking, and a time taken by somebody else before the visitor confirmed; **E** the customer's own page (not cached, not indexed, a made-up secret answers 404), asking to move the booking, taking the request back, asking to cancel; **F** the administration answers (the list, search, declining with a message the customer receives, a private note that is in no e-mail and no customer page, proposing a new time that the customer accepts, cancelling a Dutch booking with a message); **G** the contact page and the shop lead to booking in each language, the sitemap lists the page; **H** axe finds nothing (WCAG 2.2 AA and best practice) on the type, calendar, times, the form with errors and the review (three languages), the customer's page and the administration's list, detail and three set-up tabs; **I** (PROMPT 24.1) indexing and the secret: the closed page's own head says `noindex` with no canonical address or alternates, the open page is indexable with its canonical address and four alternates, the customer's page is `noindex, nofollow` in header and head and its title and head hold no secret, the secret goes to no other host when the language is changed and is in no storage or cookie, and the privacy notice shows the booking and recipients sections in three languages (same facts, no number, no horizontal scroll, axe clean).

```bash
npm run build                                        # with VITE_API_URL=/ (and MSYS_NO_PATHCONV=1 on Windows)
# a FRESH scratch backend serving dist/ with the file provider, PUBLIC_URL, an administrator, and RATE_LIMITS=false
# (the booking form allows six bookings per 15 minutes per address, which is the point of the limit; this journey makes more)
AUDIT_PLAYWRIGHT=/path/to/playwright AUDIT_AXE=/path/to/axe-core/axe.min.js node tools/e2e/booking-journey.cjs \
  --base=http://127.0.0.1:8860 --mail=<the mail folder> --email=admin@example.test --password=... [--width=390] [--only=ABCDEFGHI] [--out=<dir>]
```
