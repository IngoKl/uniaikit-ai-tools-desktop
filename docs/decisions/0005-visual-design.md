# 0005 · Look like the web app, behave like Windows

Status: Accepted (2026-12-06)

## Context

People use UniAiKit in the browser first. The desktop app should feel like
the same product, not like a generic Windows tool. The web app is built on
Pico CSS with its own design tokens (`uniaikitutilities/static/uniaikitutilities/tokens.css`
in the platform repo). The desktop app uses Fluent UI v9 (decision 0002) for
native keyboard, focus and Narrator behaviour, and that stays.

## Decision

Keep Fluent's controls and behaviour; take the web app's visual language
through Fluent's theme tokens and a few shared components. Resemble the web
app, do not copy it.

Taken from the web app:

- **Colour.** Warm paper page (`#F6F3EE`, dark `#1F1A15`) under card
  surfaces (`#FFFFFF`, dark `#2B2520`), warm hairline borders, text and muted
  colours with the web's contrast ratios. The primary is the deployment's
  colour (see below), default Pico azure `#0172AD`; the Fluent brand ramp is
  built around it (step 80, `app/brand.ts`).
- **Type.** Hanken Grotesk for text, Instrument Serif for page titles
  (`PageHeader`), Fraunces for the wordmark. The font files and their OFL
  licences are bundled in `src/assets/fonts/` (copied from the platform repo),
  so nothing loads from the network and the CSP stays `'self'`.
- **Shape.** Radii 6 / 8 / 12 px; soft warm shadows; "border is structure,
  shadow is elevation".
- **Layout.** The view sits on a raised card (`Surface`) on the page, as the
  web's `page-surface`; nested panels (the run result) are inset, not raised.
  Tool tiles are centred cards with an icon disc; category filters are pills.

Kept from Windows/Fluent: the navigation rail, control shapes and states,
focus rings, the system light/dark switch.

Surface values are copied into `src/app/theme.ts`, not loaded at runtime.

**The primary follows the deployment.** A deployment can pick another Pico
variant or an operator colour. Agreed with the platform team (2026-12-06):
`GET /api/v1/client/config/` carries an optional `theme: {primary: "#RRGGBB" |
null}`, the light-theme primary as the web pages resolve it, `null` for the
stock azure. `createThemes(primary)` builds both themes from it. Because an
operator can pick any colour, the client checks contrast instead of trusting
it: text on a filled control is white or black (whichever reads better),
brand-coloured text keeps 4.5:1 and control edges 3:1 against their surfaces,
shifting the shade (same hue) where needed. Malformed values fall back to azure.

## Consequences

- The field lands in the platform's contract (`rest_api/openapi/v1.yaml`,
  synced with `npm run contract:sync`) with the `/client/config/` route. Until
  then `primaryFromConfig` in `app/brand.ts` returns `null`; after it, that
  function reads `config.theme.primary`. Each instance brings its own colour.
- Brand accents are computed. Where a deployment's colour misses the
  contrast floors, the desktop shows a shifted shade of it, so it can look a
  little different from the web.
- When the web app's tokens change, `theme.ts` must be updated by hand. The
  file names its source so the drift is easy to find.
- High-contrast: Windows contrast themes switch WebView2 to forced colours,
  which overrides these colours, as intended.
