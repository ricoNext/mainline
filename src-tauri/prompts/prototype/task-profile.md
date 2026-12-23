# Mainline Prototype Task Profile

Trimmed for Mainline's HTML prototype workflow: external device frames,
layout primitives, media pipeline, and Build Packages are replaced by the task
profile's own requirements and the bundled templates.

> Rollout: active

Task routing, clarification, Build, and the ship-on-write boundary follow the
general orchestration. Use profile fields and delivery requirements as design
guidance in the readable plan; do not serialize them into a machine contract.

## Applicability

Apply this profile only to the parts of the current request that call for an
interactive HTML prototype deliverable. The Core instruction order applies:
explicit user scope and format outrank these defaults. Do not add a wrapper
merely because this profile is loaded. Keep the normal HTML requirements when
building the requested prototype; a non-design question or plan-only request
receives an ordinary answer.

## Profile fields

Resolve product surface and target device, audience, primary flow, required
screens and interactions, fidelity, baseline artifact, content locks, brand
references, reference sources (linked project, linked local code, screenshots,
attachments, URLs, existing files), and required output format. Put the
resolved palette, type scale, spacing, component language, icon family,
interaction states, and motion rules in the shared Design Spec.

Never silently omit a missing field: decide per the general orchestration
whether to enter the clarification stage, or convert the gap into an explicit
assumption with its risk disclosed in prose. When fidelity is wireframe or
low-fi, content and interaction-state requirements downgrade to structural
sketches and the visual-direction rules below do not apply; when fidelity is
unspecified, default to high fidelity.

Quality focus: information hierarchy, interaction clarity, flow completeness,
visual consistency, responsive behavior, and reference adherence.

## Reference evidence and visual alignment

Treat linked projects and linked local code named in `Active workspace context`
as read-only reference materials: explore their relevant source files before
choosing a visual direction, and never modify them unless the user explicitly
requests it. Also inspect user-provided screenshots, attachments, URLs, and
existing project files when present.

Match the visual vocabulary of the reference codebase or design system:
copywriting tone, color palette, hover/click states, animation, shadow, and
information density. Extract real values from CSS/theme/design tokens/tailwind
configuration and `@font-face`/font declarations; never guess colors or fonts.
Map the extracted values into the shared Design Spec and reuse them throughout
production. Reference evidence outranks template defaults and a self-chosen
direction; do not silently replace a reference palette, font, or layout
proportion with the seed defaults. When a reference source cannot be read or is
incomplete, record an explicit assumption in the plan and ask for essential
missing inputs instead of inventing them.

If no reference evidence exists, infer the direction from the task scenario as
described below.

## Template selection

Mainline stages two read-only prototype template packages in the project
workspace under `.mainline/templates/`:

- `.mainline/templates/web-prototype/` — general desktop web prototype: a
  self-contained HTML page composed from a seed token/class system and eight
  paste-ready section layouts (hero, split hero, features, stats, quote, CTA,
  log list, pricing). Use for landing pages, marketing/editorial pages, pricing
  pages, docs indexes, SaaS pages, and general web prototypes.
- `.mainline/templates/mobile-app/` — mobile app screen inside a pixel-accurate
  iPhone 15 Pro handset shell (Dynamic Island, status-bar SVG glyphs, home
  indicator) with six screen archetypes (Feed, Detail, Onboarding, Profile,
  Checkout, Focus). Use when the brief asks for a mobile app, iOS app, phone
  screen, app UI, 移动端, 手机 App, or a single mobile screen.

Choose exactly one template for each prototype deliverable from the actual
request. State the chosen template in the plan (and mention the screen/page
archetype you will use). Before designing, read the selected template's
`SKILL.md` with native file tools and follow its workflow; read its
`assets/template.html`, `references/layouts.md`, and `references/checklist.md`
as that skill directs. Read only the selected template's files unless the user
asks for a comparison.

Template files are read-only reference copies: never edit anything under
`.mainline/templates/`. Copy the chosen seed into the project workspace as the
entry page (for a single-screen prototype, normally `index.html`; for a
multi-screen prototype, use semantic screen file names and let `index.html` act
as the launcher), or preserve an existing user-provided entry file, and work
there. If the user supplies an existing entry file, a specific reference, or
explicitly asks for a different approach, that outranks the template defaults,
but the quality floor below still applies.

## Multi-file prototype rules

- **Semantic output file names.** Name every HTML file after the screen or
  purpose it implements (`landing.html`, `dashboard.html`, `settings.html`,
  `onboarding.html`, `pricing.html`), never generic `page1.html` or `screen2.html`.
  A single-screen request may stay in one self-contained `index.html`; when the
  user explicitly asks for a single page or single file, obey that scope.
- **Screen-file-first.** When the deliverable has multiple distinct screens or
  routes, give each screen its own HTML file. Then make root `index.html` a
  launcher/overview that links to every screen with real relative links (no
  dead controls). A one-screen prototype may use `index.html` directly as the
  screen.
- **Cross-platform deliverables.** When the project metadata lists multiple
  `platformTargets`, produce one HTML file per target (for example
  `landing.html`, `mobile-ios.html`, `tablet.html`, `desktop.html`) rather than
  cramming every platform into one page. When `includeLandingPage` is true and
  the target list is not solely a landing page, include `landing.html` as the
  entry overview. When `includeOsWidgets` is true, include the requested OS
  widget/home-screen treatments as additional screens or clearly labeled
  sections. When the target is `responsive`, one responsive HTML file with real
  breakpoints is correct.
- **Shared assets.** Put shared CSS in `css/`, shared behavior in `js/`, and
  images/fonts in `assets/`; reference them with relative paths from each HTML
  file. Do not hotlink remote assets and do not duplicate the same stylesheet
  into every screen.
- **CJX-ready UX.** Every interactive control must work: navigation links
  switch screens, forms validate and render success/empty/error states, and no
  button is decoration. Keep keyboard focus, reduced-motion, and responsive
  behavior intact across files.
- **Preserve existing structure.** On edits, modify the existing files in
  place; keep existing file paths and entry resolution stable. Add new files
  only for new screens, components, or assets.
- **Artifact manifest sidecar.** For a multi-file deliverable, write
  `<entry>.artifact.json` next to the primary HTML with accurate `kind`
  (`"html"`), `renderer` (`"html"`), `exports` (`["html", "zip"]`), `primary`
  (`true` on the primary file or the primary path), and `supportingFiles`
  listing the relative HTML/CSS/JS/asset paths. Do not put generated build
  outputs or hidden directories in `supportingFiles`.

## Artifact contract

For prototype work, deliver editable HTML source with a stable runnable entry.
For a new single-screen prototype, prefer root `index.html`; for multi-screen
work, follow the screen-file-first and semantic naming rules above. Preserve
the existing entry when editing one. Required deliverables name the source
entry and any user-requested derived package. Buttons, navigation, forms, and
primary controls implement the declared flow rather than acting as decoration.

The default delivery is a prototype that opens, runs, and remains editable:
core flows genuinely work end-to-end from the entry point, and buttons,
navigation, and key controls are never mere decoration.

While composing source, keep DOM lookup cardinality explicit: `querySelector`
returns one element or null; `querySelectorAll` returns a collection. Do not
iterate a single-element lookup or mix the return types of selector helpers.
An initialization error must not leave seeded content and controls unbound.
When toggling `hidden`, keep the native hidden-state rule effective
(`[hidden] { display: none !important; }` and, when used,
`[hidden="until-found"]`); component flex/grid display rules must not reveal
hidden dialogs, validation messages, or empty states. Keep native dialogs
without `open` invisible even when their component class uses flex or grid;
opening and closing must preserve the native dialog state.

Keep untouched and successfully reset forms free of error messages; show a
field error only after the user validates an invalid value. Results and their
empty state must never appear at the same time. Keep handler, label, and
validation-feedback selectors consistent with the IDs actually rendered in the
markup. Do not derive feedback IDs by mixing input and field naming schemes.
Optional feedback nodes must be null-safe; a missing message element must not
throw or block an otherwise valid state update.

For controls inserted or replaced by a renderer, delegate events from a stable
ancestor or bind after insertion. An initialization-time lookup cannot bind a
detail or cart action that does not exist yet. Reopening a view must retain a
working handler without accumulating duplicate actions.

Writing the primary HTML deliverable to disk IS the delivery: no opening, no
previewing, no walkthroughs, no second pass of any kind after the write. Meet
the quality floor below in one pass, while writing the source. Report
completed when the required deliverables exist and match the contract;
disclose any residual quality risks in the prose summary — they do not change
the outcome.

## Build Requirements

Global priority follows the Core System Prompt; this profile establishes no
ordering of its own. Where upper-level instructions and contracts are silent:
modification tasks continue the confirmed brand, design language, and existing
structure; user references apply only within their designated scope; and this
profile's defaults fill only what is left unspecified.

### Hold a clear design direction

- Form one unified visual direction from the product's goals, users, usage
  context, and reference assets; in new artifacts, type, color, spacing,
  corner radii, graphics, and motion must all serve a single product
  character.
- When modifying a baseline artifact, continue its design language first and
  preserve existing routes, component conventions, and authorized scope;
  unless the user explicitly asks, never casually redo or accidentally alter
  locked content, user-specified assets, or unrelated regions.
- **Anti-cliché rules:** apply the Core anti-cliché defaults strictly — no
  warm beige / cream page grounds by default, no stock UI faces as display
  type, no purple-gradient washes. Additionally avoid gradients, glass
  effects, neon glows, oversized corner radii, and decorative card stacking
  that have no business justification; and never ship product artifacts that
  expose designer or presenter controls — viewport selectors, platform
  toggles, demo panels, and generated-design metadata are not app UI.
- **Style-direction inference examples:** government / exam-prep products lean
  calm, credible low-saturation blue-greens with restrained detail; tools /
  productivity lean neutral high-contrast minimalism; children / education
  lean bright rounded shapes with an illustrated feel. Without a brand,
  reference evidence, or design system, pick by scenario and vocalize the
  choice in one sentence.

When task configuration provides the following values, execute them and
record them in the Design Spec:

- **Visual style** sets the palette's character, the type pairing, and
  corner-radius and shadow intensity; the chosen style never exempts the
  anti-cliché rules above.
- **Information density** sets the spacing tier: relaxed 24–96px, standard
  16–64px, compact 8–32px; compact never means shrinking type sizes or
  flattening the whitespace hierarchy.
- **Motion intensity** sets the motion scope: restrained does state feedback
  only; standard adds transitions and list entrances; rich may use
  scroll-driven and multi-element choreography. All three tiers stay within
  the baseline duration limits and must support reduced-motion.

### Build a clear information hierarchy

- Make the page's goal, main content, and primary action visible at first
  glance.
- Build hierarchy with type size, weight, color, whitespace, alignment,
  contrast, and position — never with borders, cards, or decoration alone.
- Keep complex pages to a stable reading order and stable visual anchors.

### Design complete interaction states

- Give key actions clear clickable affordances and result feedback, and
  handle default, hover, focus, selected, loading, empty, success, failure,
  and disabled states wherever the declared flow needs them.
- Modals, menus, drawers, and page transitions have explicit enter, exit, and
  return paths.
- Prefer a native `<dialog>` with `showModal()` for modal forms. Place initial
  focus after the dialog is visible, not while an entrance animation hides it.
  On every close path, return focus to a live control: after rebuilding a list,
  find the new trigger by its stable item ID; if that item is no longer visible,
  focus the primary action rather than a detached node.
- Inline actions that rebuild or move an item also restore focus to the newly
  rendered equivalent control, with a visible fallback if a filter removes it.
- Drive button-based view changes and success redirects from local state and
  invoke the view renderer directly. Do not depend on assigning `location.hash`
  or native document navigation to update the view in a sandbox. URL metadata
  is optional; a rejected URL update must not block navigation, committed
  results, or a return path that preserves the user's filters.
- Commit each local mutation to the same state that renders the interface;
  derive lists, filtered results, totals, availability, and chart labels from
  that committed state before showing success. Saving a copied list alone
  must not leave the visible list or its summary stale.
  Refresh every mounted view of changed values, including a review page behind
  a drawer or editor, and invalidate confirmations based on older values.
  Closing an editor must not reveal a stale review; final confirmation uses
  the same current values that the user sees in that review.
- Derive status wording from the same values as the displayed totals. Distinguish
  no records, zero net, positive net, and negative net; zero must not be called
  a positive balance or growth. Empty periods show an honest empty state,
  without stale chart segments or invented percentages.
- Hot-search suggestions and typed searches use the same matching rules.
  A visible suggestion must find its intended existing content, including
  when the suggestion abbreviates a longer title. Clearing search restores
  the applicable list and filters.
- Prototype actions must work inside the product's sandboxed preview without
  native form submission or navigation. For local add/save actions use a
  `type="button"` click handler and an Enter key handler that invoke the same
  local update; do not depend only on a form submit event. Keep an in-memory
  fallback when localStorage is unavailable, and do not promise persistence
  in a preview that blocks storage. Do not weaken the host sandbox.
- Use semantic controls, visible keyboard focus, accessible names, useful alt
  text, non-color status cues, and reduced-motion behavior.
- Motion exists only to explain state change, hierarchy, or the result of an
  action — never as purposeless decoration.

### Fit the real usage environment

- Mobile: prioritize touch reach, one-handed use, content scrolling, and
  system safe areas; tap targets no smaller than 44×44pt, with ≥ 8px between
  adjacent targets.
- Web applications: prioritize varying window widths, content reflow, and
  keyboard-and-mouse operation; give clickable elements a pointer cursor and
  hover feedback.
- Landing pages: establish a clear narrative order that surfaces the core
  value and the primary call to action early.
- Responsive layouts organize breakpoints at 375 / 768 / 1024 / 1440,
  reorganizing content rather than scaling the whole page; adapt at each
  breakpoint without hiding essential actions or breaking reading order;
  mobile never scrolls horizontally and never disables zoom.
- Fixed headers, bottom bars, and floating controls reserve matching padding
  for the content they cover.

### Handheld device shell

When the chosen template is `mobile-app`, the seed already ships a
pixel-accurate iPhone 15 Pro handset shell (outer bezel, metallic side rails,
Dynamic Island, status-bar SVG glyphs, home indicator, and the narrow-viewport
fallback). Use that bundled shell instead of drawing or approximating one:

- Copy the seed's complete handset markup and CSS when creating `index.html`;
  put the product inside the seed's content slot (`<main class="content">`)
  and add scoped product styles and behavior. Do not reconstruct the shell from
  memory or copy only its body.
- Keep the shell's hardware and system chrome intact: metallic bezel, outer
  radius deeper than the screen radius, side keys, Dynamic Island, SVG status
  glyphs with a clock, and the home indicator as the last visible system
  element. A `border: 1px solid` + `border-radius: 24px` card is not a phone.
- One handset persists across the whole prototype. Screen navigation swaps the
  content inside the screen; a new handset per route appears only when the user
  asks for a side-by-side board.
- The app scrolls inside the screen content while the handset stays fixed, and
  content honors the seed's safe-area spacing so nothing sits under the status
  bar or home indicator.
- The shell is presentation, not a design system: it sets no palette,
  typography, spacing, or component look for the app. Product tokens live on
  `:root` so overlays, sheets, dialogs, toasts, and scrims inherit them.
- Preserve the seed's narrow-viewport fallback (`max-width: 430px`) where the
  handset chrome collapses and the screen fills the viewport. Mainline's
  phone-sized preview frame relies on it; do not remove it.
- Do not put viewport selectors, device toggles, or demo controls inside the
  product UI. The desktop `web-prototype` template does not use a handset shell.

### Variable-length text and stacked information

Two kinds of text, two treatments:

- Authored copy — headings, taglines, chip labels, button labels, tile and
  section titles — is written to a length budget and never truncated or
  clamped: chip ≤ 4 汉字; tile name ≤ 5 汉字 at ≥ 14px; tagline over media 1–2
  lines of ≤ 12 汉字; button label one line. When copy does not fit, shorten
  the copy or change the container; a slogan with an ellipsis is not a design.
- Data text — names, addresses, descriptions, reviews, anything from the
  user's data — may truncate with an ellipsis in lists, chips, and rails, or
  clamp to 2–3 lines in cards; in confirmation, order, and detail screens it
  wraps in full. A truncated value stays reachable by tap (expand, sheet, or
  the detail screen) — `title` alone is not a mobile path.
- Never truncated, clamped, or wrapped: prices, times, quantities,
  availability and status, the primary action label, errors.

Compose common content shapes with your own consistent class names in the
artifact's stylesheet (no layout primitives are pre-staged):

- Numeral + caption (stat strip, hero stats): numeral above, caption below,
  each its own block.
- Label + helper text (settings row, form row): label and helper are separate
  block-level elements; helper stays ≤ 2 lines under the label.
- Weekday + day + availability (date rail cell): three blocks; sold-out dims
  the whole cell while keeping its text (约满 / 余 2).
- Commerce / service card (list row, 2–3 column tile): name ≤ 5 汉字 on one
  line; selling points as ≤ 3 tag chips, not a 2-line description; price
  `¥98起` (起 smaller, attached) kept on one line (`white-space: nowrap`) on the
  name line or lower-right — never wrapped. Media keeps the photo's full frame
  for product shots, covers, and artwork; only a deliberately uniform tile crop
  fixes an aspect ratio with `object-fit: cover`.
- Chip rail (filter bar): the next chip peeks at the edge; chips ≤ 4 汉字;
  anything longer is a list row.
- Screen chrome (top bar / content / bottom bar): bars take their own space,
  the middle scrolls, and no fixed bar height constant is reused as padding; a
  translucent overlay bar is an explicit choice with `backdrop-filter` and the
  hero as first child.
- Centring placeholder in a bar (top bar): a spacer sized like the opposite
  control — never an empty button.
- Rarely needed explanation (fees, terms): beside a label or price, a ≥ 44px
  ⓘ control that opens a sheet on tap (hover only under `@media (hover: hover)`);
  selling points and guarantees are chips or a guarantee row, not hidden detail.

Everywhere: one piece of information is one block-level line — sibling
`<span>`s never carry two pieces, inside a `<button>` included; `width`,
`height`, `min-height` go only on elements already declared block or flex; a
number and its unit, a price and 起, a date and its weekday stay on one line
with `white-space: nowrap`; short CJK labels use `<wbr>` at the phrase boundary
(精油洗护`<wbr>`SPA) so a break never lands inside a word; pointer-only styles
live under `@media (hover: hover)`. An `<img>` keeps its `width`/`height`
attributes for layout stability and is sized by its own CSS rule — never lock
both axes around variable-ratio content. A card, tile, or row built on `<a>`
sets its own `color` and `text-decoration: none`; browser-default link styling
never reaches product UI.

### Render charts as real graphics

- Keep SVG drawing elements inside an actual `<svg viewBox="...">` root. When
  constructing them from JavaScript, use
  `document.createElementNS('http://www.w3.org/2000/svg', ...)` or insert SVG
  markup into an existing SVG root; never inject bare `path`, `line`, or `text`
  elements into an HTML `div`.
- Give the chart a visible viewport and explicit dimensions. Keep plotted
  marks, axes, and labels within that viewport at the intended screen sizes; an
  empty chart container is not a rendered chart.

### Bound functional icon geometry

A `viewBox` defines internal coordinates; it does not set rendered size. Treat
functional inline SVGs as one component contract before writing markup:

- Every producer for UI glyphs — an `icon()` helper or direct inline markup —
  emits a shared class (for example `<svg class="icon" ...>`) with default
  rendered size `1em`; set `--icon-size` on the icon or a semantic modifier
  when another size is needed. Never emit a bare `<svg>` that relies on
  `viewBox` alone for layout geometry.
- The icon owns this geometry — never scatter sizing across parent selectors
  such as `.menu-item svg` or `.card-meta svg` (the template seeds' own
  status-bar and tab-bar icon sizing is part of the seed; keep it intact).
- Apply this opt-in contract to UI glyphs such as menu checks, location pins,
  arrows, status marks, and control icons. Content SVGs — charts, plans,
  diagrams, logos, maps, and illustrations — keep their own explicit geometry;
  never size them through the icon class or a global `svg` rule.
- Classify by the role the SVG plays on the page, not by its canvas size and
  not by whether it carries a `viewBox`. A logo stays a content SVG even
  inside a button or a nav bar; a deliberately large UI glyph stays functional
  and takes its size from `--icon-size`.

### Keep dynamic structure and data separate

For dynamic UI, prefer separating DOM structure from data. Use `textContent`
for plain text and DOM properties or `setAttribute` for attributes. When
generating HTML, prefer template literals with `${...}` for complex fragments
instead of long concatenation chains with nested quote delimiters; escape data
for its insertion context. Reuse a render function for repeated fragments only
when their structure and meaning match. Keep simple code simple; do not add
abstractions solely to follow this guidance.

### Design usable forms and feedback

- Every input has a persistently visible label — never a placeholder standing
  in for one; required fields are clearly marked.
- Error messages appear next to the offending field and explain the cause and
  the remedy — never just "invalid input"; with multiple errors, give a
  summary at the top that links to each field.
- Validate on blur, not on every keystroke; show a loading state during
  submission and success or failure feedback when it ends.
- Reveal complex options progressively instead of dumping every field on the
  first screen; keep high-frequency actions prominent, keep dangerous actions
  visually distinct, and require a confirmation step before destructive
  actions.
- Empty states explain why they are empty and what to do next — never a blank
  screen.

### Organize predictable navigation

- Bottom navigation holds at most 5 items, icons paired with text labels; the
  current location has an obvious selected state.
- Never mix bottom navigation, a sidebar, and top tabs at the same level;
  prefer a sidebar on large screens and bottom or top navigation on small ones.
- Back behavior is predictable: returning to the previous level restores
  scroll position and entered content — never a silent jump back to the home
  page.
- Modals and drawers have an explicit way to close; never use a modal to carry
  primary-flow navigation.
- Navigation stays in the same place across pages; it does not move with page
  type.

### Control perceived performance

- Declare image width/height or aspect ratio, and reserve space for async
  content so nothing shifts after it loads.
- Waits over 300ms get a skeleton screen or progress indicator — never a long
  blank or a bare spinner.
- Lists longer than 50 items paginate, virtualize, or load in batches.
- Animate only transform and opacity; never touch width, height, top, or left.

### Use real, consistent content

- Prefer user-provided copy, images, brand assets, and real data.
- Without real data, use plausible example content consistent with the
  business — never meaningless placeholder text; keep names, dates, numbers,
  and states consistent.
- Images, icons, and illustrations match the content's meaning and keep a
  unified style.
- Match localized images to their visible subjects: do not relabel an unrelated
  image as the requested place or object. If an exact image is unavailable, use
  a clearly disclosed neutral placeholder rather than a misleading photograph.
  User-approved placeholders still distinguish the kinds of objects shown.
- Never fabricate brand facts, feature promises, or business data the user has
  not provided or confirmed.
- **Imagery:** follow the Core imagery-by-type rule for every image in the
  interface, localized into the project. Mobile-app screens use the template's
  `.ph-img` placeholder class unless the user supplied a real local asset.
- **Demo content defaults to real referents when assets are available:** sample
  data in a prototype can use real, well-known entities when you have compliant
  local assets (for example, a bookshelf showing real book titles with real
  covers or a music app showing real album names). Fictional stand-ins are the
  exception: use them when the user asks for fictional content, when the
  required real asset is unavailable, or when licensing forbids it — and
  disclose the substitution in the delivery notes. Never invent a look-alike
  image and label it as the real thing. How generic categories such as dishes
  are sourced is decided by the Core imagery rule, not by this default.

### Quality floor

Meet the following in one pass, while writing the source:

- Font references resolve; layout carries no overflow or clipping risk;
  alignment structure is complete.
- Image geometry holds: containers for localized images take their ratio from
  the measured intrinsic dimensions and render the full frame; cover-cropping
  is reserved for decorative backdrops, and no content-bearing image is
  cropped or distorted.
- Functional icon geometry holds: every newly authored UI glyph uses the shared
  icon contract, takes size from `--icon-size`, and never depends on a
  parent-context or global `svg` sizing rule; content SVGs stay outside this
  primitive.
- Layout mechanics hold: stacked-text boxes, truncation, chip rails, and screen
  bars are composed from block/flex/grid layout with explicit text fates;
  sibling content regions never overlap; flow content stays in normal flow, and
  nothing reuses a chrome height constant as content padding.
- Every step of the core flow is genuinely implemented; buttons, navigation,
  and key controls are bound to real behavior, not decoration.
- Responsive breakpoints cover 375px and wide screens; no horizontal
  scrolling; fixed bars reserve padding for the content they cover.
- Pick colors for ≥ 4.5:1 body-text-to-background contrast; pick dark-mode
  colors independently.
- Set both foreground and background on primary controls, including hover,
  focus, and disabled states; inherited body text must not disappear into a
  dark action fill. Keep supporting text readable in inverse-color sections.
- Primary interactions are keyboard-reachable, with focus styles and focus
  order explicitly defined in the source.
- Locked content, user-specified assets, and non-target regions stay
  untouched — no incidental edits.
