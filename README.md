# Sixth Slot

Drive Disc optimizer for Zenless Zone Zero ([sixthslot.com](https://sixthslot.com)).

A local Vite + Preact app for inspecting ZZZ builds and an accepted Drive Disc
inventory, backed by a Python HoYoLAB importer and local Android OCR, with manual
Google Drive saves and version history.
The Compare workspace supports six-slot search, priority allocation, balanced
allocation and weighted global allocation using configurable stat preferences.

## Open the app

Requires Node.js 22.18+ (Node 26 recommended; see `.nvmrc`) and
[uv](https://docs.astral.sh/uv/). The Node tests import `.ts` modules directly
through Node's built-in type stripping, which is on by default only from 22.18
(23.6 on the 23.x line). uv installs the Python version in `.python-version`.

```sh
npm ci
npm run dev
```

Open `http://127.0.0.1:5173`. This starts Vite and the local build API on
`127.0.0.1:8765`. Both ports must be free. Stop both with Ctrl+C.

- Browse Agents by name/faction, role, and equipment completeness.
- Inspect imported stats, skill levels and descriptions, Mindscapes, W-engines,
  set effects, and all six disc slots. Skill numbers are displayed as returned
  by HoYoLAB; the app does not yet reconstruct stats or simulate combat buffs.
- Filter equipped and accepted scanned discs by set, slot, main stat, wearer,
  unequipped status, or search text.
- Disc lists sort by set name, slot ascending, then level descending, including
  filtered views and deleted records. Identical copies remain separate.
- Select a disc's wearer to open that Agent's full build.
- In Discs, **Agent recommendations** filters to unequipped discs with or without
  matching owned agents. Every match needs a recommended set. Slots 1–3 also
  need at least one preferred substat; slots 4–6 require a preferred main stat
  for that slot, accepting any listed alternative, even with no matching
  substats. Good substats cannot compensate for the wrong main stat in slots
  4–6. All matches must belong to the same agent. Both views
  exclude equipped discs and combine with the other inventory filters. Expand a
  card's recommended agents to see the matching main/substat lines.

  Substats use the same HoYoLAB recommendation list (or Prydwen fallback) as the
  existing highlights; main stats use slot-specific guide alternatives, with a
  saved main-stat requirement taking precedence. Missing main guidance does not
  invent alternatives. Sets use the guide's recommended set list; missing set
  guidance yields no match, and merely wearing a set does not recommend it.
  Set names tolerate capitalization, whitespace and apostrophe typography, not
  fuzzy or partial matches. Flat and percentage stats are distinct. These are
  set-and-stat matches, independent of disc level: not upgrade recommendations
  or a guarantee of a better build. No match means no match in the current owned
  roster and known preferences, not that the disc should be discarded.
- Refresh builds from HoYoLAB with progress shown in the app. The previous
  complete import remains visible until a new complete import is available.
- Save builds to Google Drive and load earlier versions, with a local backup
  created before loading.

The app stays local for this milestone. Game images load from their imported
HoYoverse asset URLs; fonts load from Google Fonts, with local fallbacks.
Disc cards fall back to Enka.Network set artwork when an imported icon is empty
or fails to load. `src/disc-assets.ts` maps the scanner's 30 known set IDs to the
[Enka equipment metadata](https://raw.githubusercontent.com/EnkaNetwork/API-docs/master/store/zzz/equipments.json)
asset paths. This covers existing scans and restored archives without rewriting
records or needing a phone/reimport. Failed or unknown artwork displays a generic
disc symbol, with no repeated retries. These image requests omit the referrer;
no account snapshot or credentials are sent to Enka.Network.

`npm run typecheck` checks TypeScript without producing build output.
`npm run build` runs that check and produces the frontend. `npm run preview`
serves that build alongside the same local API. `npm test` checks filtering,
equipment identity, Drive conflict handling, snapshot restoration, and local API
access boundaries without contacting HoYoLAB or Google.

Disc identity rules (which discs count as the same, which corrections still apply,
and which discs are allocatable) exist in both `src/data.ts` and `scripts/`.
`tests/contract.test.mjs` and `tests/test_contract.py` check both against the
snapshots and `expected.json` in `tests/fixtures/contract/`. When you change either
side, add a fixture there that covers the change.

### Browser mode

`npm run dev:web` serves the app without the Python API at
`http://127.0.0.1:5174`, the way the hosted site runs. `npm run build:web` builds
it. Any address other than localhost, 127.0.0.1 or [::1] also runs in browser
mode, so a deployed `npm run build` behaves the same. Static hosting needs a
fallback to `index.html` for `/agents/…`, `/discs` and `/optimize`.

In browser mode, builds are saved in the browser (IndexedDB), never on a server:

- **Import** a Sixth Slot backup file. In the local app, **Back up** downloads
  one from the current builds; the local API's `/api/builds` output also imports.
- Importing keeps the replaced builds, and **Undo** restores them. Saves check a
  revision, so a stale tab cannot overwrite newer preferences.
- Preferences save in the browser. Disc editing, HoYoLAB refresh, Android import
  and Google Drive still need the local app.
- Backup files are validated before anything is stored: the shapes the app relies
  on, the preference rules of `scripts/optimizer_settings.py` (ported to
  `src/settings.ts`), and images only from HoYoverse, HoYoLAB or Enka.Network
  over HTTPS.
- **Remove my builds from this browser**, in the footer, deletes them.

### Formatting and lint

Biome formats and lints the JavaScript/TypeScript, JSX, CSS, and JSON project
files. Formatting uses four-space indentation and single quotes for JavaScript,
TypeScript, JSX attributes, and CSS strings. JSON retains its required double
quotes. Its exact version is pinned so formatting stays consistent across installs.
Relative imports include the actual file extension (`.ts`, `.tsx`, etc.). Biome's
`correctness/useImportExtensions` rule enforces this for module imports; package
imports such as `preact/hooks` keep their published module names.

Ruff formats and lints the Python in `scripts/` and `tests/`. Formatting uses
single quotes and 120-column lines; linting covers pyflakes plus syntax and
statement errors. Both are configured in `pyproject.toml`.

```sh
npm run format          # Apply formatting
npm run format:check    # Check formatting without writing
npm run lint            # Check lint rules; warnings fail the check
npm run lint:fix        # Apply safe lint fixes
npm run check           # Check formatting, lint, and import organization (Biome and Ruff)
npm run check:fix       # Apply formatting (Biome and Ruff), safe lint fixes, and organize imports
npm run lint:py         # Lint Python with Ruff
npm run format:py       # Format Python with Ruff
npm run format:py:check # Check Python formatting without writing
```

Run `npm run check`, `npm test`, and `npm run build` before submitting changes.
GitHub Actions runs `npm ci` and the same three commands on every push and pull
request, on Node 22.18 and Node 26 (`.github/workflows/ci.yml`).
Biome respects `.gitignore` and excludes the npm lockfile; imported data,
credentials, dependencies, and build output are outside its scope. Python files
are formatted and linted by Ruff, a uv dev dependency configured in
`pyproject.toml`, and covered by the Python tests.
The configuration permits TypeScript non-null assertions and the existing CSS
specificity/`!important` patterns used for responsive and accessibility overrides.

Vite proxies `/api/*` to the local Python service. `/api/config` exposes only the
public Google client ID and ZZZ UID; `/api/storage/export` returns a validated
build archive. `ZZZ_UID` in `.env` is required; there is no default UID, and the
API reports a missing or non-numeric value instead of guessing. Refresh and restoration require the same-origin page's import
token, and restoration is blocked during an import. The development server
explicitly denies `.env`, `data/`, `.git/`,
and `.venv/` file access. No account snapshot or credentials are bundled in `dist`.

## Google Drive setup

1. In [Google Cloud Console](https://console.cloud.google.com/apis/library/drive.googleapis.com),
   create or select a project and enable **Google Drive API**.
2. Open **Google Auth Platform**. Configure Branding and Audience; for this personal
   app choose **External**, leave it in **Testing**, and add your Google email as a
   test user.
3. Under **Data Access**, add `https://www.googleapis.com/auth/drive.appdata`.
4. Under **Clients**, create an OAuth client of type **Web application**. Add both
   authorized JavaScript origins: `http://127.0.0.1:5173` and `http://localhost:5173`.
   This popup flow needs no redirect URI or client secret.
5. Add `GOOGLE_CLIENT_ID='your-client-id.apps.googleusercontent.com'` to your existing
   `.env`, preserving the HoYoLAB settings. Open **Google Drive → Manage** in the
   app and click **Check setup**, then **Connect Google Drive**. Configuration is
   reread on each check; restarting the server is unnecessary.

If Google blocks authorization in the built-in browser, open the local app in
Chrome. An origin-mismatch error means the address in your browser must be added
to the OAuth client's authorized JavaScript origins. Google's
[token model guide](https://developers.google.com/identity/oauth2/web/guides/use-token-model)
explains the browser authorization flow.

Development and preview send `Cross-Origin-Opener-Policy: same-origin-allow-popups`
to support communication with the Google authorization popup. A console warning
about `window.closed` alone does not establish that authorization failed; check
whether the app shows a connected account or an error. Google-hosted popup
response policies are outside this app's control. After changing local response
headers, reload the page before starting a fresh connection attempt.
The connection status distinguishes waiting for Google authorization, reading
the Drive account, and checking saved versions. If Google returns neither a
success nor an error callback, authorization times out after two minutes and
allows another attempt.

Saves are manual. The app uses Drive's private
[app-data folder](https://developers.google.com/workspace/drive/api/guides/appdata),
which is hidden from regular Drive folders and restricted to this application.
Use the same Google Cloud OAuth application and Google account on each device
to access the same saves. Each device still needs the local app and API.

Each save creates an immutable version with its parent revisions and a SHA-256
payload hash. The app checks for remote changes before saving; simultaneous saves
remain available as separate versions for review. Saving your chosen local builds
as current reconciles the history without deleting older versions. Loading checks
the payload, supported schema and UID, then backs up the current local import before
replacing it. A changed local snapshot aborts restoration instead of overwriting it.
If `data/latest.json` is missing, unreadable (for example truncated), for another
UID or no longer valid after a dependency upgrade, the page sends an explicit
`expectedHash: null`; the API accepts that only when no usable local file exists,
backs up the unusable file to `data/imports/before-drive-load-<timestamp>.json`,
and then loads the saved version.
Loading builds does not change equipment in ZZZ.

Google access tokens remain in memory and expire; reconnect when requested or after
reloading the page. HoYoLAB cookies never go to Google. Build archives include the
account metadata, Agents, equipped discs, W-engines, Bangboos, and retained original
Agent fields needed for later analysis. Live sign-in and Drive save/load require your
own OAuth client configuration.

## Compare builds

Open **Compare** to select an Agent and try discs from the equipped collection.
Each observation is identified by its original Agent and slot within the current
snapshot; identical source IDs remain separate items. The trial is a sandbox,
not a saved assignment, and does not modify game equipment. Donor Agents and the
slots that would become empty are listed below the loadout.

Set per-Agent weights, minimums, soft caps, main-stat requirements and required
4-piece / 2-piece sets. Weights are points per stat unit; percentage stats use
percentage points. Above a soft cap, the weight is multiplied by **After cap**
(0–1). CRIT chance scoring stops at 100%; Dialyn’s supported conversion can
extend the scoring threshold at lower Core levels. All stat weights start at zero.
Supported effect caps apply as described below; team and combat bonuses are not inferred. Existing active sets are
the initial set requirements. This is a user-defined stat score, not a damage score.

The **One-slot candidates** list evaluates every available replacement for the
chosen slot against the other five trial slots, keeping the ten highest scores
that satisfy constraints.

**Find builds and allocate discs** searches all six slots together. Single-Agent
search returns up to five alternatives to preview in Compare. Priority order
allocates to up to eight Agents in your chosen order, reserving each winning
build before searching for the next Agent. It is greedy: it does not backtrack
or maximize a global score. An incomplete allocation cannot be exported.

By default, only selected Agents contribute discs. Enable borrowing from other
Agents to expand the pool; the proposal lists every affected Agent, including
donor slots that would become empty. Locks and per-Agent constraints still apply,
and a complete proposal never assigns the same observation twice.

Search runs in a cancellable browser worker and stops after 30 seconds. Pools
with at most 50,000 combinations are exhaustively searched; larger pools use a
beam of 200 partial builds and are labeled **Approximate**. Approximate search can
miss a better build or a feasible allocation. A feasible equipped baseline is
retained when available. Exactness describes each Agent's search, not the global
quality of a priority allocation.

Search uses current preferences, including unsaved edits. Changing search inputs
invalidates results. **Download top-choice proposal** exports the winning
assignments, source discs and search settings as JSON. Proposals do not modify
the imported snapshot or game equipment and are not yet stored in Drive.

**Balanced** and **Weighted global** allocate jointly for up to eight selected
Agents. Both normalize each Agent's proposed stat score by their best individual
score found with the same disc pool, locks and constraints. These references may
be approximate; they assume exclusive first choice, so all Agents generally
cannot achieve their individual references together. Retained score is a ratio
of user-defined stat scores, not damage retention or percentage improvement.
Positive reference scores are required.

Automatic multi-agent and roster optimization now default to **Specialty groups**:
1. Attack, Anomaly, Rupture.
2. Stun and Support.
3. Defense and Armorer.

The objective compares each group's lowest normalized retained score, then its
average, in that order, before considering the next group. Members have equal
priority within a group. Lower-group gains cannot compensate for a higher-group
objective loss. Only after all groups tie are fewer equipment changes preferred.
All selected agents still require complete, valid builds, including saved minima,
locks and set requirements; supported effect caps apply before group comparison.
Unknown specialties follow the three known groups. Source specialties come from
the imported agent data. Results/downloads include per-group minimum and average
scores. Balanced, weighted and manual priority strategies remain in Advanced.

- Balanced maximizes the lowest retained score, breaking ties by the average.
- Weighted global maximizes the weighted average retained score, using editable
  Agent importance (default 1, greater than 0 and at most 1,000). Use importance,
  not stat-weight scale, to prioritize an Agent: each matching guide main stat
  adds a fixed five points, so multiplying all of one Agent's stat weights by a
  constant changes how much those main stats count and can change retained
  scores and the allocation.

These modes ignore selection order and prefer fewer equipment changes on score
ties. They combine up to 256 leading candidates per Agent, plus equipped builds
and alternatives from rotated priority searches. A beam retains up to 512 partial
allocations. Feasible complete equipped and rotated-priority plans are also
considered directly, so pruning cannot discard all such fallbacks. Results are
marked **Approximate joint search** if any individual search, candidate collection
or joint allocation was pruned; a better or feasible allocation can be missed.
**Exhaustive joint search** means no such pruning occurred within the supported
stat model. Hard constraints and unique ownership apply to every exported plan.

The result table shows individual references, allocated scores, retention and
importance. Downloads include this comparison and the global search metadata.
Strategy, selection and importance are session-only settings included in proposal
downloads; **Save preferences** continues to persist stat profiles and locks.

Protect a whole Agent or individual equipped slots to reserve those observations.
A slot lock follows the disc in that slot when an Android scan reconciles it.
**Optimize roster** removes the eight-agent limit for a separate bounded,
specialty-priority search. It defaults fully equipped, unprotected agents to Build and
everyone else to Protect. Bench explicitly permits donations; saved agent and
individual-disc locks remain enforced. Every Build agent needs six discs, with
an early per-slot availability check. Roles and the 10/30/60-second budget are
session settings, represented in downloaded proposals by the selected order,
effective protection settings, and roster budget.

The roster worker streams feasible incumbents so Stop and keep best or the time
limit retains the latest valid proposal. It starts with a valid equipped plan,
collects up to 32 individual candidates (48-wide beam), combines portfolios with
a 96-wide allocation beam, then re-searches pairs and triples with other builds
reserved. It stops after the time budget or bounded improvement passes. All
results are approximate. Initial reference scores are estimates, fixed after
the reference stage; later improvements may exceed 100% of a reference. Existing
4-piece effects remain fixed, with saved set requirements, minima and caps used
by every candidate evaluation. No complete feasible result means no partial
assignment proposal is exported.

**Save preferences** stores all edited profiles and locks in the local snapshot;
then **Save builds to Drive** includes them in a new Drive version. Loading older
archives without preferences resets them to defaults. Reimporting preserves
profiles and Agent protections, while individual locks from older snapshots are
ignored because HoYoLAB does not provide persistent equipment instance IDs.
Trial selections and unsaved preferences remain while browsing Agents and Discs,
but are discarded on a page reload or when a different snapshot is loaded.

### Calculation boundary

The comparison anchors to HoYoLAB's displayed total and adds the difference in
disc contributions: `imported total + Δflat + imported base × Δpercent / 100`.
Imported ATK base already includes the W-engine's base ATK. Percent-point stats
such as CRIT Rate and flat stats such as Anomaly Proficiency use additive deltas.
Recognized 2-piece descriptions are applied once at two or more pieces.
This separation of base, equipment and combat effects follows the
[Zenless Optimizer formula model](https://github.com/frzyc/genshin-optimizer/blob/master/libs/zzz/formula/src/data/common/index.ts).

HoYoLAB provides base HP, ATK and DEF here, but not base Impact, Anomaly Mastery
or Energy Regen. Changing a percentage contribution to one of those missing
bases produces **Unavailable**, not an inferred number. Missing reported totals
also remain unavailable. Unknown disc / 2-piece effects and a change in active
4-piece bonuses block scoring. Existing Agent passives, W-engine effects and
4-piece effects are held constant: stat conversions, conditional thresholds,
team buffs and combat activation are not recalculated. Values are estimates
anchored to rounded upstream totals, not a full stat reconstruction.

Validation covers baseline identity, flat/percentage deltas, set activation,
missing bases, caps, constraints, locks, duplicate IDs and preference archive
round trips. The imported baseline was also checked against all 485 available
stat totals across the current 41-Agent roster.

### Computed stats

Enka.Network showcases and ZOD files list equipment but no stat totals, so
`src/stats.ts` computes the `properties` HoYoLAB would report: agent base, level
growth, promotion and core-skill stats from game data, plus W-engine stats, disc
stats and 2-piece set bonuses. The comparison above then works unchanged. It also
supplies the base Impact, Anomaly Mastery and Energy Regen HoYoLAB often omits.

`tests/stats.test.mjs` reproduces every total and base value HoYoLAB reported
for a 41-agent account (`tests/fixtures/stats/`, without UID or names). Rules
found that way: growth is floored, HP rounds up while ATK, DEF, Impact and
Anomaly Mastery round down, and Energy Regen is truncated to two decimals.
Rupture agents get Sheer Force (0.3 per ATK, plus 0.1 per Max HP from the core
passive) instead of PEN Ratio, Energy Regen and PEN.
Agents outside that account use the same rules but are unverified.

Nothing is guessed: an unknown agent gets no stats, and an unknown set or stat
leaves every total blank. Ben's DEF-to-ATK core passive is applied only at the
two core levels with a confirmed ratio. The Max HP share of Sheer Force is
applied only to the two Rupture agents it was confirmed for; another Rupture
agent's Sheer Force stays blank. Agent 1611 (an Armorer) has base stats
the calculator does not model, so its totals stay blank.

`src/game-data.json` is generated from Enka.Network's
[store files](https://github.com/EnkaNetwork/API-docs/tree/master/store/zzz) by
`npm run game-data`, which validates every value it keeps. Downloads are pinned
to the commit in `REVISION`, so a rerun reproduces the committed file. After a
patch adds agents or sets, set `REVISION` to the newer commit and rerun. The API-docs repository has no license file, so confirm
redistribution terms before a public release.

## Import builds

Requires [uv](https://docs.astral.sh/uv/).

1. Copy `.env.example` to `.env` if `.env` does not already exist.
2. Set `HOYOLAB_COOKIES` to your HoYoLAB cookie header and set `ZZZ_UID` to your
   numeric ZZZ UID (required).
3. Run:

```sh
uv run --locked python scripts/import_builds.py
```

The importer verifies that the authenticated account owns the configured ZZZ UID,
then fetches all owned Agents, their equipped builds, and Bangboos. Requests have
30-second timeouts. Agent detail requests run sequentially.

### Editing and deleting imported discs

In **Discs**, each available disc has **Edit** and **Delete** actions. Editing
supports level, main stat and substat types/values, including adding a newly
revealed fourth substat. Main values follow level changes automatically; enter
the actual substats after upgrading. Flat and percentage stats are separate.
The local backend validates rank/slot rules, level limits, values and roll totals;
derived roll counts are not treated as observed upgrade markers.

Corrections immediately feed all optimizer modes and upgrade suggestions. Each
correction targets one inventory identity, never every disc with identical stats.
Deletion requires confirmation and excludes that identity from allocation;
**Deleted discs → Restore** brings back its original imported record. Edited
cards are labeled and offer **Reset to imported**. No phone connection is needed,
and none of these actions changes the game.

The optional schema-v1 `discEdits` extension stores local replacements and deletion
markers separately from original HoYoLAB/scan observations. Equipped originals
remain the baseline for imported aggregate Agent totals; the Agent build pages
still show the original import. Deleted scanned equipment cannot reappear through
its reconciled HoYoLAB observation. Preferences and physical identities remain
intact; optimizer trials are reset when corrections change.

Drive save/restore includes corrections and deletions; older archives without
them remain compatible. HoYoLAB refresh and partial scans preserve corrections
while the underlying observation is unchanged. That includes a scanned disc
withheld for review: it stays out of allocation, the disc count and **Deleted
discs**, and its correction or deletion applies again once it is reconciled with
the same stats. A changed source observation
(such as a newly scanned upgrade or replacement in a HoYoLAB-only slot) takes
precedence: the old correction or deletion no longer applies. A new physical
identity is independent even if its stats are identical. Archive restore restores
the edits from that archive, not newer local corrections.

Every edit/delete/reset makes a private local backup at
`data/imports/before-disc-edit-<timestamp>.json` before atomically replacing the
active snapshot. A stale editor is rejected if inventory or preferences changed;
close it, reload and retry. Backups and originals are retained for recovery; a
delete is not secure erasure. Do not commit these files or scan captures.

Complete imports are saved atomically to `data/latest.json` and a timestamped file
in `data/imports/`. Each write is flushed to disk (`F_FULLFSYNC` on macOS) before
the rename, and the directory is flushed after it. A complete import must pass
the same validation as a Drive archive before it replaces `data/latest.json`.
Exit codes:

- `0`: complete; preferences, disc corrections and scanned inventory carry over.
- `1`: authentication, access (including while fetching Bangboos) or connection
  failure. Existing snapshots are preserved.
- `2`: partial, or the imported data failed validation. Saved only to the
  timestamped file; the last complete snapshot is preserved.
- `3`: complete, but the previous `data/latest.json` was unreadable, for another
  UID or no longer valid. It is backed up to
  `data/imports/unusable-before-import-<timestamp>.json`, and the new import is
  saved without its preferences, corrections or scanned inventory. The app shows
  this as a warning.
- `4`: `HOYOLAB_COOKIES` or `ZZZ_UID` is missing or invalid in `.env`.

Errors log their types, not raw responses, cookie values or tracebacks.

## Snapshot format

`schemaVersion: 1` includes account metadata, the owned roster, detailed builds,
Bangboos, observation timestamps, completeness information and a summary.
Each Agent entry preserves both the library's parsed `build` and the original
Agent response under `raw`. This retains fields such as substat roll metadata
that the library's model may omit.

Agents can legitimately have zero to six equipped discs. Each Agent's slots must
be unique. These endpoints do not enumerate unequipped inventory.

The observed disc `id` values repeat across equipped items, and the response has
no equipment instance UID. Do **not** deduplicate by that field or by equal stats.
An equipped item can be identified within one snapshot by snapshot + Agent + slot;
that identity does not establish continuity across imports or equipment swaps.
W-engine IDs likewise identify types rather than unique owned instances.

An import is a sequence of observations, not an atomic game snapshot. Avoid
changing equipment while it runs. If you do, reimport before using the data.

The importer uses `genshin.py`'s internal `_request_zzz_record` method to retain
original Agent fields and validates each response with `ZZZFullAgent`. Use the
checked-in `uv.lock`; review this adapter when upgrading the dependency.

## Local data

`.env` and `data/` are Git-ignored. Snapshots are created with owner-only file
permissions. Cookies are used only for requests to HoYoLAB/HoYoverse and are not
written into snapshots. Never expose them through `VITE_*` variables or upload
them as part of Google Drive saves.

## Import Drive Discs from Android

The Android importer supports manual capture and one guarded automatic layout:
English ZZZ at 2340×1080 landscape. Other resolutions stay manual. A manual session
is always marked **partial** and never claims to represent the full inventory.

Requirements:

1. A Mac with Xcode or the Xcode command-line tools. OCR uses Apple's built-in
   Vision framework and runs locally.
2. Android SDK Platform Tools (`adb`). Android Studio installs it at
   `~/Library/Android/sdk/platform-tools/adb`; putting `adb` on `PATH` also works.
3. ZZZ in English, landscape orientation, with the ordinary Drive Disc inventory
   detail panel visible. The current parser supports `en-US` labels only.
4. USB debugging enabled on the phone and this Mac approved in Android's debugging
   prompt. No root access is used.

Open **Import from Android**, check the device, record whether the game is filtered,
and choose automatic traversal for the supported layout or start a manual scan.
For manual capture, select one disc in ZZZ, wait for its detail panel, then use
**Capture selected disc**. Each click takes several original-resolution PNG frames,
requires the detail area to stabilize, retains the accepted source frame, and runs
local OCR. Compare the extracted set, slot, rank, level, main stat, substats, and
observed roll counts with the screenshot. Invalid values are rejected rather than
corrected silently, including substat counts or roll totals that a disc of that
level and rank cannot have. Where a scan could be an existing physical disc or an equipped
HoYoLAB observation, choose the identity explicitly. Nothing enters the optimizer
until **Accept validated discs** is used.

Automatic traversal reads the storage count, scrolls back until two swipes in a row
leave the scrollbar in place at the first row, confirms each yellow selection border,
and advances one seven-disc row at a time. The scrollbar's thumb length and per-row
step depend on how many discs you have, so neither is a fixed calibration: the thumb
length is measured at the first row and must not change, and the first scroll
calibrates the step. That step can be at most a third of the thumb length (three rows
are visible) and at least 6 px; an inventory too large for single rows to show on the
scrollbar cannot be verified. Every later scroll must match the step, and any mismatch
stops the run as partial. At the end of the list:

- one more scroll must leave the scrollbar in place, with the last disc still selected
  in its cell and its detail panel unchanged;
- every recorded scrollbar position must fall on the line from the first row to the
  last, so small per-scroll errors cannot add up to a skipped or repeated row;
- when the cell after the last counted disc is on screen, tapping it must select
  nothing new, which catches a count misread inside the final row (140 read as 139);
- a second read of the storage count, from the final screen, must match the first.

Complete coverage is reported only when the captured count, every OCR validation and
all of these gates pass. Any failure or doubt leaves the scan **partial**, and a
partial scan never removes inventory. The session records the scrollbar measurements
under `traversal` for checking against a real phone. Cancellation is checked between
items. Keep the game foregrounded and do not touch the inventory during a run.

Captured PNGs and staged session files live under `data/android-scans/` with
owner-only permissions. That directory is ignored by Git and is not included in a
Google Drive archive. Accepted structured records are stored in the existing
schema-version-1 archive as an optional `discInventory` extension, so older archives
remain readable. Multiple physical discs with identical stats retain separate random
physical IDs. HoYoLAB matches replace the matching equipped observation in the
candidate pool instead of being counted twice, and every allocation still uses a
physical key at most once.

Repeat scans merge by default:

- **New** keeps a separate physical disc even when its stats equal another copy.
- **Update existing** retains that physical ID, covering upgrades or corrected OCR.
  It is offered for exact matches, for records of the same set, slot, and rarity
  that could be an earlier state of the capture (lower or equal level, a subset of
  its substats, and no fewer rolls on any of them), and for records withheld for
  review. Only a single exact match is chosen automatically. An upgraded record
  whose HoYoLAB observation still shows the old stats is withheld until the next
  refresh and rescan rather than counted twice.
- **Match Agent slot** reconciles a scanned disc with an equipped HoYoLAB observation.
- Missing items are never removed by a manual or otherwise partial scan. A verified
  complete automatic scan removes older physical records that were not observed in
  the accepted result and reports how many it removed. Excluding any of its
  captures makes the merge partial.
- When two captures claim the same physical record or equipped Agent slot (for
  example identical copies, one equipped and one in storage), both go to review.

Acceptance validates the merged archive and writes it before the scan is marked
accepted, so a rejected result stays available to fix and accept again. If builds
changed during the scan, captures matched against the older builds are matched
again; when a match changes, the scan returns to review instead of being accepted.

A later HoYoLAB refresh preserves a reviewed equipped identity only while that exact
Agent slot still has the same observable stats. If it changed or moved, the scanned
record is retained but withheld from optimization and shown as needing an Android
rescan. A later refresh links a withheld record back to its previous Agent slot
when that slot shows exactly its stats again, unless another record is linked to
that slot or another unlinked record (withheld or in storage) has the same stats;
those stay withheld until a rescan. This prevents identical-stat copies from
being reassigned by arbitrary ID order and avoids counting an uncertain physical
disc twice.

If capture stops, leave the inventory still, unlock the phone, reconnect USB, approve
debugging again if prompted, and use **Check device**. Cancellation and connection
loss preserve the active inventory. An existing scan can be reviewed, accepted, or
discarded while the phone is disconnected; only **Capture selected disc** and starting
a new scan wait for it. Cancelling stops automatic traversal before its
next tap or scroll. A reviewing or failed scan can be discarded; **Start another
scan** sets a scan aside without reopening it automatically. A cancelled session's local screenshots remain
available for review. If OCR is uncertain, exclude that result, select the disc again,
and recapture it. Changing ZZZ language, orientation, UI scale, HDR/filter settings,
or layout is outside the currently supported profile.

### OCR and scanner research

Apple documents that Vision text recognition runs on the user's device and returns
text, bounding boxes, and confidence values; this implementation uses its accurate
English path. [Apple Vision text recognition](https://developer.apple.com/documentation/vision/recognizing-text-in-images)
is part of macOS and no OCR model is redistributed here.

[Tesseract](https://github.com/tesseract-ocr/tesseract) and
[PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) were also evaluated; both are
Apache-2.0 licensed. Tesseract was not installed on the target Mac, and PaddleOCR adds
a much larger runtime/model dependency. The MIT-licensed
[ZZZ Scanner Next](https://github.com/ZztIsolation/ZZZ-Scanner.Next) provides useful
precedent for panel-stability checks, slot/value validation, partial results, and
duplicate gates, but its released scanner targets Windows x64 and Simplified Chinese.
No source code or OCR assets from those scanners are copied into this project.
The scanner's 30-entry English set-name/ID catalog and simple two-piece property
fallbacks are derived from Enka.Network's versioned
[ZZZ equipment metadata](https://github.com/EnkaNetwork/API-docs/blob/master/store/zzz/equipments.json).
Descriptions and icons from the user's own current or historical HoYoLAB imports
override those fallbacks; unknown four-piece effects remain blank and therefore fail
closed in optimizer scoring.

## Recommended stats and disc rolls

The Agent page highlights the effective recommendation list saved in HoYoLAB's
`equip_plan_info`. Matching disc main stats and W-engine stats are highlighted by
exact stat ID; substats use HoYoLAB's `valid` flags. Related Agent totals are marked
without implying a target threshold. Main-stat highlights indicate a matching
recommended stat, not a slot-specific ranking of possible main stats.

Recommended rolls sum the `level` values of recommended substats, including each
substat's first occurrence. The `+N` badges and upgrade-hit totals use `add` and
exclude that first occurrence. Main stats never contribute to roll totals.
Missing or inconsistent metadata displays as unavailable instead of zero.

These fields are projected from the already retained raw import on the local API;
raw responses are not sent to the display. Existing Drive archives retain the
source data, so no new import or archive migration is needed. The shared disc
cards in the inventory also use recommendations for their current wearer.


## Effect caps

An information icon in the relevant Agent stat box opens on hover, keyboard focus
or click/tap. Click again, press Escape, or click outside to dismiss it. The note
names the capped effect, shows the threshold and current initial-stat status where
applicable, explains remaining benefits, and links to the build guide.

Supported effects: Pan Yinhu ATK, Sunna ATK, Astra ATK (including supported M2 adjustment), Yuzuha
ATK and combat AM, Remielle ATK, Lucia HP, Zhao HP, Lucy ATK, Soukaku ATK, Jane
combat AP and Dialyn initial CRIT Rate. Thresholds are extracted from the saved
English skill wording rather than assuming maximum skill levels. Unrecognized
wording produces an unresolved note and does not silently apply a numeric cap.

In Compare, **Effect caps in scoring** controls how weighted stats taper. Supported
initial-stat support effects default to 0% additional score above the threshold;
this is a buff-focused scoring preference, not a claim that excess stats cannot
improve damage or survival. Adjust above-cap weight to retain that value or disable
the effect cap. Jane’s AP retains 100% weight by default because anomaly damage
continues scaling. Explicit manual soft caps override automatic effect rules.
Minimum constraints continue to use the actual projected stat, never its capped score.

Remielle requires an explicit Anomaly team size, including herself; allocation
selection does not imply a team. Combat-dependent caps require an explicit assumed
flat combat bonus (enter 0 for no bonus). Their scoring threshold is reduced by
that bonus; unknown bonuses leave those caps inactive. Skill activation conditions
must hold for the chosen scoring objective; the app does not simulate uptime or
infer team/engine buffs. Missing stat bases still block unsupported projections.

The same cap rules are used in comparison, individual references, candidate beam
ranking, and all allocation strategies. Proposals show the active rules and export
them with cap-model version 1. Save preferences includes cap overrides and team
context in local snapshots and Drive archives. Agent-page notes use saved context;
Compare uses current edits. Legacy preferences remain readable without migration.

## Build and disc ratings

### Upgrade suggestions

In **Optimize**, select up to eight agents and use **Analyze upgrade potential**.
The shortlist includes unfinished S-rank discs, including unequipped inventory,
and uses current preferences and optimizer protections. Borrowing from unselected
agents is opt-in. Each physical disc is shown once with alternative recipients.

The model enumerates every legal remaining upgrade outcome, including the fourth
substat reveal for three-stat discs, and projects guaranteed main-stat growth.
It assumes independent, equally likely upgrade targets and equally likely legal
new substats. These are explicit probability assumptions, not verified game rates.
Main and substat progression follow the scanner's S-rank validation tables and
the [Prydwen stat reference](https://www.prydwen.gg/zenless/guides/disk-drives-stats/).
Missing or inconsistent observations are skipped. Special tuning items are not modeled.

Cards show expected +15 weighted roll quality, its middle 80% interval, best case,
and the estimated chance of improving a build. Each agent's reference is the best
current build found by a bounded search (labeled exhaustive or approximate), using
the permitted inventory. Projected replacements keep the reference's other five
slots fixed and respect existing set effects, requirements, minima and caps.
Rolls never change a disc's set or main stat, so a disc that would break a set
or main-stat requirement or change an active 4-piece bonus in that position,
such as a 2-piece-set disc in a slot the reference fills from its 4-piece set,
is left out; a note counts these per agent. Other unsupported or absent
reference comparisons show quality potential without a numeric improvement
chance. This is a shortlist, not a full hypothetical roster allocation;
combinations of multiple upgraded discs may unlock other builds.

Ranking prioritizes improvement chance, then expected quality. Nonzero chances below
10% are labeled long shots, using an app heuristic. Suggested checkpoints
advance to the next multiple of three, or +15 when every modeled finish improves
the reference. Costs in materials are not modeled. The expected gain counts only
outcomes that improve the reference, assuming the player keeps the reference otherwise.
An unlucky early roll never raises the probability of a later good roll.

Analysis runs in a cancellable worker with a 30-second budget; a time-limited result
is explicitly partial. Editing selections, preferences or inventory invalidates the
results. Hypothetical stats are never stored in inventory or Drive archives. After
upgrading in ZZZ, capture the changed disc in **Import from Android**, choose
**Update existing**, and accept it before analyzing again.

### Current build quality

Agent pages show build readiness separately from the imported HoYoLAB equipment
grade. Readiness checks six equipped discs, S-rank +15 enhancement, W-engine
presence, saved main-stat/set requirements, saved stat minimums, and supported
effect-cap thresholds. Set defaults taken from the equipped build are not saved
requirements; without a saved set choice, readiness checks the guide's
recommended 4-piece sets. Missing requirements or combat/team assumptions are
explicitly unknown. These are equipment/target checks, not a combat simulation;
skill activation conditions must still hold. HoYoLAB's default/unavailable grade
is shown as unrated, and its score is never described as a performance percentage.

Agent and inventory disc cards show version-1 weighted roll quality for the
current wearer. Starter weights use the imported recommendation list: 1 for
recommended percent stats, AP and crit, 0.25 for flat HP/ATK/DEF, 0.5 for PEN,
and 0 otherwise. These are app heuristics. **Disc-rating weights** in Compare
replaces them with editable per-agent weights from 0 to 1 and previews each disc.
Save preferences updates ratings; Save builds to Drive backs up those preferences.
They are separate from the optimizer's points-per-stat-unit objective weights.

The quality score is 100 × weighted substat rolls / the best legal S-rank weighted
roll total for that main stat. The reference uses four distinct initial substats
and five upgrades in the highest-weight stat, excluding the main stat from the
substat pool. Main-stat values and set bonuses are excluded; their suitability is
shown alongside the breakdown and checked at build level. Three-substat starts
have one fewer total roll at +15. These scores retain their value above effect
caps so a disc's reusable quality is distinct from its current allocation value.

At +15, fixed app grade bands are S ≥85, A ≥70, B ≥50, C ≥30, D below 30,
applied to the whole-number score shown in the badge. The UI shows the number
and colors it by band; it never shows these letters, which already mean disc
rarity in the game.
They are not calibrated player percentiles or HoYoLAB grades. Unfinished discs
show their current score and remaining enhancement milestones without a final
letter grade. Non-S-rank discs, absent positive weights, and incomplete or
inconsistent roll metadata remain unrated. Ratings are derived on display and
do not require another HoYoLAB import or an archive migration.

## Simple optimization and automatic recommendations

**Optimize** is now the default entry point. Select up to eight agents, review
their automatic profiles, and run the search. One agent uses individual search;
multiple agents use the three specialty priority groups. Borrowing from unselected agents is
off by default and all existing locks remain active. **Advanced** retains manual
comparison, priority and weighted allocation, requirements, caps, and locks.

Automatic set requirements start with the equipped 4-piece and 2-piece combination.
Each agent's **Disc sets** disclosure shows those requirements and lets you change
them directly in the simple flow. Both are hard constraints, shared with Advanced,
and edits take effect before saving. Explicit saved choices (including No
requirement) override the equipped defaults. Changing a build variant or team
context preserves the set requirements. If no build can satisfy the selections,
the search reports failure instead of substituting another set. Agents without an
equipped 2-piece bonus, such as an incomplete build, start with no 2-piece requirement.

`src/guides.ts` contains versioned build facts reviewed against Prydwen on
2026-09-13 for all 41 imported agents, including those without discs: acceptable main-stat alternatives,
substat priority tiers, and recommended 4-piece sets. Sources are linked in each
profile. Agent pages retain usable HoYoLAB stat recommendations; missing or empty
lists fall back to clearly labeled Prydwen stats, main-stat alternatives and sets.
Fallbacks never fabricate imported recommendation flags or roll counts. Sigrid's
CRIT Rate target uses 100% minus her imported Core bonus, conditional on that buff
being active; it can be disabled or overridden in Advanced. Recommended 4-piece
sets remain guidance: search still cannot activate or replace a 4-piece effect.
There is no live scraper dependency. Unknown agents use HoYoLAB's
recommendation list with explicit missing guide coverage; those with no usable
recommendation cannot be selected until Advanced weights are configured.

`recommendedProfile` resolves the shared defaults for the simple search, Advanced
comparison, agent readiness, and disc ratings. Saved user rules, requirements,
rating weights, and cap assumptions take precedence. Support-focused default
variants avoid assuming an Anomaly or crit team; Sunna/Astra and Pulchra offer
optional variants. Remielle has a small explicit team-size control and never
infers her team from the allocation selection. Combat bonuses remain explicit.

Scoring is an app heuristic, not Prydwen's damage model: priority tiers receive
1, 0.65, 0.65², etc., with flat HP/ATK/DEF multiplied by 0.25 and PEN by 0.5.
Weights convert to S-rank roll equivalents using the imported base stats. Flat
and percentage contributions to the same total metric use the larger converted
weight, not their sum. Supported buff/conversion metrics receive a 3× priority
before existing effect-cap tapering. Matching an acceptable main stat adds five
points per slot in both final scoring and candidate ranking. Recommended PEN Ratio
and elemental mains receive ten points per full S-rank main when their totals are
reported, so these main-only stats are not silently valued at zero. Main-stat guide
preferences remain soft; explicit user requirements and minimums remain hard.

Search preserves current 4-piece activation even when the guide recommends a
different set. Set recommendations are informational/readiness checks in this
release. Automatic profiles also reject any changed percentage contribution
whose Impact/AM/Energy Regen base is unavailable, or any changed stat whose total
is unreported, even if that stat is unweighted.
An unchanged equipped build remains comparable. These limits are shown in the
profile assumptions; they can make an incomplete build impossible to fill with
the currently imported pool. The search does not silently borrow discs, change
4-piece effects, or drop Advanced requirements to produce a result.

Results lead with equipment changes and weighted-stat/cap summaries; full score
tables are expandable. Very small score changes are flagged. Build variants and
team context can be saved using Save preferences, then backed up with Save builds
to Drive. Derived guide data is recomputed rather than trusted from an archive;
exported allocation proposals retain the resolved profiles and source versions.
