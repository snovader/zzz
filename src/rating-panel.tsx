import type { JSX } from 'preact';
import type { Profile } from './optimizer.ts';
import {
    buildReadiness,
    discQuality,
    ratingWeights,
    savedSetRequirements,
    substats
} from './ratings.ts';
import type { Agent, Disc } from './types.ts';

const fmt = (n: number): string =>
    n.toLocaleString(undefined, { maximumFractionDigits: 2 });

export function DiscRating({
    agent,
    disc,
    profile
}: {
    agent: Agent;
    disc: Disc;
    profile?: Profile;
}): JSX.Element {
    const rating = discQuality(agent, disc, profile);
    const required = profile?.mains[disc.position];
    const suggestions = profile?.guidance?.mains[disc.position];
    const mainMatches = required
        ? disc.main_properties.some(s => s.type === +required)
        : disc.main_properties.some(s => suggestions?.includes(s.type));
    const { fourSet, twoSet } = savedSetRequirements(profile);
    const setRequired = fourSet || twoSet;
    const setMatches = [fourSet, twoSet].includes(String(disc.set_effect.id));
    return (
        <details class="disc-rating">
            <summary title="Weighted substat rolls for this agent, relative to the best legal S-rank disc with this main stat. Click for the breakdown.">
                {/* A number, not a letter: S/A/B already mean disc rarity. */}
                <span
                    class={`rating-badge grade-${rating.grade ?? (rating.score === null ? 'none' : 'developing')}`}
                >
                    {rating.score === null ? '—' : Math.round(rating.score)}
                </span>
                <span>
                    Roll quality <small>for {agent.name}</small>
                </span>
                {!rating.grade && (
                    <strong>
                        {rating.score === null ? 'Unrated' : 'Developing'}
                    </strong>
                )}
            </summary>
            <div class="rating-explanation">
                {rating.reason ? (
                    <p>{rating.reason}</p>
                ) : (
                    <>
                        <p>
                            {fmt(rating.points)} weighted rolls /{' '}
                            {fmt(rating.ceiling)} possible. Includes initial
                            substat occurrences; excludes main stats and set
                            effects.
                        </p>
                        <dl>
                            {rating.rows.map(row => (
                                <div key={row.type}>
                                    <dt>{row.name}</dt>
                                    <dd>
                                        {row.rolls} × {fmt(row.weight)} ={' '}
                                        {fmt(row.points!)}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                        {!!rating.remaining && (
                            <p>
                                Developing disc · {rating.remaining} enhancement
                                milestones remain. The score reflects current
                                rolls and is final at +15.
                            </p>
                        )}
                    </>
                )}
                <p>
                    {required
                        ? `Main stat: ${mainMatches ? 'matches' : 'does not match'} saved requirement.`
                        : suggestions?.length
                          ? `Main stat: ${mainMatches ? 'matches' : 'outside'} the guide’s recommended alternatives.`
                          : disc.position <= 3
                            ? 'Main stat is fixed for this slot.'
                            : 'Main-stat suitability: no saved requirement.'}
                </p>
                <p>
                    {setRequired
                        ? `Set: ${setMatches ? 'part of' : 'outside'} your saved set requirements. Full set activation is checked at build level.`
                        : profile?.guidance?.sets.length
                          ? `Guide 4-piece options: ${profile.guidance.sets.join(', ')}. See build readiness for activation.`
                          : 'Set suitability: no saved requirement.'}
                </p>
                <p>
                    Roll quality keeps its value above a stat cap. Build
                    readiness and the optimizer handle cap context separately.
                </p>
            </div>
        </details>
    );
}

export function BuildRatings({
    agent,
    profile
}: {
    agent: Agent;
    profile?: Profile;
}): JSX.Element {
    const checks = buildReadiness(agent, profile);
    const met = checks.filter(c => c.status === 'met').length;
    const missing = checks.filter(c => c.status === 'missing').length;
    const unknown = checks.filter(c => c.status === 'unknown').length;
    const status = missing
        ? 'Needs attention'
        : unknown
          ? 'Needs context'
          : 'Checks met';
    const weights = ratingWeights(agent, profile);
    return (
        <section class="build-ratings" aria-label="Build ratings">
            <div class="rating-overview">
                <div>
                    <div class="eyebrow">BUILD READINESS</div>
                    <h3>{status}</h3>
                    <p>
                        {met} met · {missing} not met · {unknown} unknown
                    </p>
                </div>
                <div>
                    <div class="eyebrow">HOYOLAB EQUIPMENT GRADE</div>
                    <h3>
                        {agent.hoyolabRating?.grade ?? 'Unrated'}
                        {agent.hoyolabRating?.score != null && (
                            <small>
                                {' '}
                                · {fmt(agent.hoyolabRating.score)} score
                            </small>
                        )}
                    </h3>
                    <p>Imported grade · formula not verified</p>
                </div>
            </div>
            <details class="readiness-details">
                <summary>View readiness checks</summary>
                <ul>
                    {checks.map(c => (
                        <li key={c.label}>
                            <span class={`check-status ${c.status}`}>
                                {c.status === 'met'
                                    ? 'Met'
                                    : c.status === 'missing'
                                      ? 'Not met'
                                      : 'Unknown'}
                            </span>
                            <div>
                                <strong>{c.label}</strong>
                                <p>{c.note}</p>
                            </div>
                        </li>
                    ))}
                </ul>
                <p>
                    These checks describe equipment and known targets, not
                    damage or team performance. Meeting a stat threshold assumes
                    the named effect is active. Configure requirements and
                    combat assumptions in Optimize → Advanced, then save
                    preferences.
                </p>
            </details>
            <details class="rating-method">
                <summary>How disc ratings work · version 1</summary>
                <p>
                    {profile?.ratingWeights
                        ? 'Custom weights for this agent.'
                        : profile?.guidance?.source
                          ? 'Weights follow the reviewed Prydwen priority tiers. Each lower tier receives 65% of the previous tier’s credit; flat HP/ATK/DEF gets a 0.25 multiplier and PEN gets 0.5. These are app heuristics, not Prydwen damage calculations.'
                          : 'Starter weights use HoYoLAB’s recommended stat list: 1 for recommended percentage stats, AP and crit; 0.25 for recommended flat HP/ATK/DEF; 0.5 for recommended PEN; 0 for other stats. These weights are app heuristics, not HoYoLAB’s scoring formula.'}
                </p>
                <div class="rating-weight-chips">
                    {substats
                        .filter(([id]) => weights[id] > 0)
                        .map(([id, name]) => (
                            <span key={id}>
                                {name} × {fmt(weights[id])}
                            </span>
                        ))}
                </div>
                <p>
                    Score = weighted rolls ÷ the best legal S-rank substat total
                    for that main stat × 100. The reference has four initial
                    substats and five upgrades into the highest-weight stat. A
                    three-substat start has one fewer total roll at +15.
                </p>
                <p>
                    Score bands at +15: 85+, 70+, 50+, 30+ and below 30. These
                    fixed bands measure roll quality, not a player percentile or
                    damage percentage. Lower-rank discs and missing data remain
                    unrated.
                </p>
                <p>
                    Edit disc-rating weights in Optimize → Advanced. They are
                    separate from the optimizer’s points-per-stat weights. Saved
                    preferences are included when you save builds to Drive.
                </p>
            </details>
        </section>
    );
}

export function RatingControls({
    agent,
    profile,
    onChange
}: {
    agent: Agent;
    profile: Profile;
    onChange: (p: Profile) => void;
}): JSX.Element {
    const weights = ratingWeights(agent, profile);
    return (
        <details class="rating-controls">
            <summary>
                Disc-rating weights ·{' '}
                {profile.ratingWeights
                    ? 'custom'
                    : profile.guidance?.source
                      ? 'guide-based defaults'
                      : 'HoYoLAB-based defaults'}
            </summary>
            <p>
                Credit per substat roll, from 0 to 1. These weights affect disc
                quality badges; allocation uses the stat weights below. Save
                preferences to update agent and inventory ratings.
            </p>
            <div class="rating-weight-inputs">
                {substats.map(([id, name]) => (
                    <label key={id}>
                        {name}
                        <input
                            type="number"
                            min="0"
                            max="1"
                            step="0.05"
                            aria-label={`${name} disc-rating weight`}
                            value={weights[id] ?? 0}
                            onInput={e =>
                                onChange({
                                    ...profile,
                                    ratingWeights: {
                                        ...weights,
                                        [id]: Math.max(
                                            0,
                                            Math.min(
                                                1,
                                                Number(e.currentTarget.value) ||
                                                    0
                                            )
                                        )
                                    }
                                })
                            }
                        />
                    </label>
                ))}
            </div>
            <button
                type="button"
                class="text-button"
                disabled={!profile.ratingWeights}
                onClick={() => {
                    const { ratingWeights: _, ...rest } = profile;
                    onChange(rest);
                }}
            >
                Reset rating weights to defaults
            </button>
            <div class="rating-preview">
                {agent.discs.map(d => {
                    const r = discQuality(agent, d, profile);
                    return (
                        <span key={d.position}>
                            Slot {d.position}:{' '}
                            {r.score === null
                                ? 'Unrated'
                                : `${Math.round(r.score)}${r.grade ? '' : ' · developing'}`}
                        </span>
                    );
                })}
            </div>
        </details>
    );
}
