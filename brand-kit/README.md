# EDTH + SHEPHERD brand kit (for the Keynote)

Taken from the hackathon site's own theme (events.eurodefense.tech, dark "varsity" theme)
and eurodefense.tech on 27 Nov 2026. SHEPHERD's UI already uses the same colours.

## 1. Install the fonts (once)

Open each folder in `fonts/`, select all the `.ttf` files, double-click → **Install** (Font Book).
Restart Keynote afterwards.

| Font | Use it for | In Keynote |
|---|---|---|
| **Jockey One** | Headlines, big numbers, the S.H.E.P.H.E.R.D. title | Title 96–140 pt, section headers 64 pt |
| **Inter** | Body text, bullets, captions | Body 28–36 pt (Regular), emphasis SemiBold |
| **JetBrains Mono** | Data, times (03:10Z), vehicle names, code, small labels | 20–24 pt, often in yellow or muted grey, letter-spacing +5–10% for labels |

All three are free and open source (SIL Open Font License, licence file in each folder).

## 2. Load the colours into Keynote

Double-click `colours/EDTH.clr`, or copy it to `~/Library/Colors/`.
In Keynote: Format → any colour well → **Colour palettes** tab (third icon) → choose **EDTH**.
`colours/EDTH-swatches.png` is a one-page reference of every colour and font.

### Core

| Role | Hex | RGB |
|---|---|---|
| Background (slide) | `#0D1215` | 13 18 21 |
| Surface (cards, panels) | `#181E21` | 24 30 33 |
| Surface raised | `#242A2D` | 36 42 45 |
| Line / divider | `#50565A` | 80 86 90 |
| Text | `#EBF3F7` | 235 243 247 |
| Text muted | `#929A9D` | 146 154 157 |
| **EDTH Yellow (accent)** | `#DFB844` | 223 184 68 |
| Yellow hover / highlight | `#F3CC5A` | 243 204 90 |
| Yellow dim (tinted fills) | `#574C26` | 87 76 38 |

### Accents and status

| Role | Hex |
|---|---|
| Cyan (second accent) | `#02B0E8` |
| Orange | `#F09D24` |
| Olive | `#B0B000` |
| Success / OK | `#50D477` |
| Warning | `#BC8A26` |
| Error / critical | `#C12D30` |
| Info | `#3284D0` |

### Charts (use in this order)

`#DBAF16` · `#1AA9DD` · `#788E10` · `#4167A7` · `#A9774E` · `#7FABAD`

## 3. Logos (`logos/`)

| File | What it is |
|---|---|
| `edth-lockup-white-on-black-1200x630.jpg` | "EDTH │ European Defense Tech Hub" lockup, white on black |
| `edth-banner-1600x900.jpg` | Same lockup on the dark sand texture (good as a full-bleed title/closing slide) |
| `edth-icon-270.png`, `edth-icon-96.png` | Square "EDTH" icon |

The site only publishes raster logos (no SVG). On a black slide the black backgrounds blend in.
To place the lockup on another colour, use Keynote's **Instant Alpha** on the black.
Logos are EDTH's trademarks: use them to reference the event, don't alter them.

## Style notes that match the event look

- Dark slides (`#0D1215`), lots of empty space, one yellow accent per slide.
- Headlines in Jockey One, white, with the key word in yellow ("EDTH **BRAND KIT**").
- Small uppercase labels in JetBrains Mono, letter-spaced, muted or yellow.
- Status colours only for status (green = ok, red = critical), never as decoration.

---

# SHEPHERD assets (`shepherd/`)

## Logo (`shepherd/logo/`)

The mark is three stacked yellow chevrons: one leader guiding a group, read as a rank insignia.
The lockup follows the EDTH recipe: mark · **SHEPHERD** (Jockey One) │ AeroCyber / Defense / Team.
All text is converted to outlines, so the SVGs look the same on any Mac, fonts installed or not.

| File | Use it on |
|---|---|
| `shepherd-lockup-white.svg` / `.png` | Dark slides (default) |
| `shepherd-lockup-dark.svg` / `.png` | Light/white slides |
| `shepherd-wordmark-white` / `-dark` | Mark + SHEPHERD only, without the team name |
| `shepherd-mark-yellow` / `-white` | The chevrons alone (bullets, corners, watermarks) |
| `shepherd-icon.svg` / `.png` | Chevrons on a dark rounded tile (app icon, favicon, avatar) |

PNGs are transparent and high resolution (lockups 2400 px wide, marks 1024 px).
Keynote takes both: SVG stays sharp at any size, PNG is the safe fallback.
Keep clear space around the logo of at least the height of one chevron; don't recolour or stretch it.

## Slides (`shepherd/slides/`, 3840×2160, 16:9)

| File | What it is |
|---|---|
| `title-slide.png` | Finished title: lockup, the acronym spelled out, the challenge name, team names |
| `title-slide-centered.png` | Minimal, everything centred: lockup, the acronym spelled out, team names (first names in yellow) |
| `bg-title-blank.png` | Same look, no text: type your own title on top |
| `bg-content.png` | Content slides: yellow rule where the title goes, SHEPHERD bottom-left, EDTH BERLIN 2026 bottom-right |
| `bg-section.png` | Section dividers: large chevrons on the right, title on the left |

In Keynote, set the document to **Wide (1920×1080)**, then drag a background in and send it to the back
(Arrange → Send to Back), or put it on a master slide (Edit Master Slides) so every slide gets it.
Safe area for text: keep 110 px from the left edge, inside the yellow corner brackets.

The title slide spells out the acronym (initials in yellow) with the challenge name underneath.

## App screenshots (`shepherd/screenshots/`, 3840×2160)

Taken from the live demo, in storyline order:

| File | Moment |
|---|---|
| `app-0310-battery-plan.png` | 03:10 · ROVER-3's battery fails; SHEPHERD proposes "drive home, ROVER-5 takes the ammo" (map shows new routes, the abandoned one, ETAs) |
| `app-0317-relay-and-medical.png` | 03:17 · jamming cut two robots off and an urgent medical request arrives: two plain-language cards |
| `app-0317-details-timeline.png` | Same, with DETAILS open: why this vehicle, per-vehicle timeline |
| `app-0335-in-progress.png` | 03:35 · after approval: IN PROGRESS with live status per step, HISTORY |
| `app-0335-monitor.png` | MONITOR tab: anomalies, decision engine status, command receipts |
