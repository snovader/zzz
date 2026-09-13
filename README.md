# ZZZ Drive Disc Optimizer

A local Vite + Preact app for inspecting currently equipped ZZZ builds, backed by
a Python HoYoLAB importer, with manual Google Drive saves and version history.
The Compare workspace supports six-slot search, priority allocation, balanced
allocation and weighted global allocation using configurable stat preferences.

## Open the app

Requires Node.js 22.12+ (Node 26 recommended) and [uv](https://docs.astral.sh/uv/).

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
- Filter equipped discs by set, slot, main stat, wearer, or search text.
- Select a disc's wearer to open that Agent's full build.
- Refresh builds from HoYoLAB with progress shown in the app. The previous
  complete import remains visible until a new complete import is available.
- Save builds to Google Drive and load earlier versions, with a local backup
  created before loading.

The app stays local for this milestone. Game images load from their imported
HoYoverse asset URLs; fonts load from Google Fonts, with local fallbacks.

`npm run build` checks TypeScript and produces the frontend. `npm run preview`
serves that build alongside the same local API. `npm test` checks filtering,
equipment identity, Drive conflict handling, snapshot restoration, and local API
access boundaries without contacting HoYoLAB or Google.

### Formatting and lint

Biome formats and lints the JavaScript/TypeScript, JSX, CSS, and JSON project
files. Formatting uses four-space indentation and single quotes for JavaScript,
TypeScript, JSX attributes, and CSS strings. JSON retains its required double
quotes. Its exact version is pinned so formatting stays consistent across installs.
Relative imports include the actual file extension (`.ts`, `.tsx`, etc.). Biome's
`correctness/useImportExtensions` rule enforces this for module imports; package
imports such as `preact/hooks` keep their published module names.

```sh
npm run format       # Apply formatting
npm run format:check # Check formatting without writing
npm run lint         # Check lint rules; warnings fail the check
npm run lint:fix     # Apply safe lint fixes
npm run check        # Check formatting, lint, and import organization
npm run check:fix    # Apply formatting, safe lint fixes, and organize imports
```

Run `npm run check`, `npm test`, and `npm run build` before submitting changes.
Biome respects `.gitignore` and excludes the npm lockfile; imported data,
credentials, dependencies, and build output are outside its scope. Python files
are covered by the Python tests, but are not formatted or linted by Biome.
The configuration permits TypeScript non-null assertions and the existing CSS
specificity/`!important` patterns used for responsive and accessibility overrides.

Vite proxies `/api/*` to the local Python service. `/api/config` exposes only the
public Google client ID and ZZZ UID; `/api/storage/export` returns a validated
build archive. Refresh and restoration require the same-origin page's import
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
  Agent importance (default 1, greater than 0 and at most 1,000). Multiplying all
  of one Agent's stat weights by a constant does not change their importance.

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

## Import builds

Requires [uv](https://docs.astral.sh/uv/).

1. Copy `.env.example` to `.env` if `.env` does not already exist.
2. Set `HOYOLAB_COOKIES` to your HoYoLAB cookie header and set `ZZZ_UID`.
3. Run:

```sh
uv run --locked python scripts/import_builds.py
```

The importer verifies that the authenticated account owns the configured ZZZ UID,
then fetches all owned Agents, their equipped builds, and Bangboos. Requests have
30-second timeouts. Agent detail requests run sequentially.

Complete imports are saved atomically to `data/latest.json` and a timestamped file
in `data/imports/`. Partial imports are saved only to the timestamped file and
return exit code 2; the last complete snapshot is preserved. Authentication or
access failures stop the import and return exit code 1. Errors log their types,
not raw responses, cookie values or tracebacks.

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

Agent pages show build readiness separately from the imported HoYoLAB equipment
grade. Readiness checks six equipped discs, S-rank +15 enhancement, W-engine
presence, saved main-stat/set requirements, saved stat minimums, and supported
effect-cap thresholds. Missing requirements or combat/team assumptions are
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

At +15, fixed app grade bands are S ≥85, A ≥70, B ≥50, C ≥30, D below 30.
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
