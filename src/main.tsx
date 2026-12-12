import { render, type JSX } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { accountDetails, accountInitial } from './account.ts';
import { AndroidImportPanel } from './android-import-panel.tsx';
import { backend } from './backend.ts';
import { BrandMark } from './brand-mark.tsx';
import {
    clearStored,
    onStoredChange,
    readStored,
    undoReplace,
    type Stored
} from './browser-store.ts';
import { CapNote } from './cap-note.tsx';
import { downloadBackup, ImportButton } from './data-controls.tsx';
import {
    clean,
    deletedDiscs,
    emptyDiscFilters,
    filterDiscs,
    inventoryDiscs,
    inventoryVersion,
    recommendedStatName,
    recommendedTotal,
    sortDiscs,
    statName,
    type DiscEntry
} from './data.ts';
import { DiscActions } from './disc-actions.ts';
import { discImageSource } from './disc-assets.ts';
import { DiscEditor, type DiscEditorMode } from './disc-editor.tsx';
import { DrivePanel } from './drive-panel.tsx';
import { ErrorBoundary } from './error-boundary.ts';
import { guideStatNames } from './guides.ts';
import {
    inventoryRecommendations,
    type DiscAgentMatch
} from './inventory-recommendations.ts';
import { api, ApiError } from './local-api.ts';
import { Optimizer } from './optimizer-panel.tsx';
import type { Profile } from './optimizer.ts';
import { BuildRatings, DiscRating } from './rating-panel.tsx';
import {
    discWithRecommendations,
    displayRecommendations,
    recommendedProfile,
    recommendedProfiles
} from './recommendations.ts';
import { findAgent, parseRoute, routePath } from './route.ts';
import type { Agent, Disc, ImportState, Snapshot, Stat } from './types.ts';
import { registerBuildTools } from './webmcp.ts';
import { workspace, type View } from './workspace.ts';
import './style.css';

const roles: Record<number, string> = {
    1: 'Attack',
    2: 'Stun',
    3: 'Anomaly',
    4: 'Support',
    5: 'Defense',
    6: 'Rupture',
    7: 'Armorer'
};
const elements: Record<number, string> = {
    200: 'Physical',
    201: 'Fire',
    202: 'Ice',
    203: 'Electric',
    204: 'Wind',
    205: 'Ether',
    300: 'Lumiflux'
};
const skillNames: Record<number, string> = {
    0: 'Basic',
    1: 'Special',
    2: 'Dodge',
    3: 'Chain / Ult',
    5: 'Core',
    6: 'Assist'
};
const date = (value: string): string =>
    new Date(value).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    });

function Icon({
    name,
    size = 20
}: {
    name: string;
    size?: number;
}): JSX.Element {
    const paths: Record<string, string> = {
        agents: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M16 3a4 4 0 0 1 0 8M22 21v-2a4 4 0 0 0-3-3.87',
        search: 'm21 21-4.3-4.3',
        refresh:
            'M20 7v5h-5M4 17v-5h5M6.1 7a7 7 0 0 1 11.6-2L20 8M4 16l2.3 3A7 7 0 0 0 18 17',
        arrow: 'm9 5 7 7-7 7',
        close: 'm6 6 12 12M6 18 18 6',
        optimize:
            'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6'
    };
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
        >
            {name === 'disc' ? (
                <>
                    <circle cx="12" cy="12" r="9" />
                    <circle cx="12" cy="12" r="3" />
                    <path d="M12 6a6 6 0 0 1 6 6" />
                </>
            ) : (
                <>
                    <path d={paths[name]} />
                    {name === 'agents' && <circle cx="9" cy="7" r="4" />}
                    {name === 'search' && (
                        <circle cx="10.5" cy="10.5" r="6.5" />
                    )}
                </>
            )}
        </svg>
    );
}
function Picture({
    src,
    alt,
    className = ''
}: {
    src: string;
    alt: string;
    className?: string;
}): JSX.Element {
    return (
        <img
            class={className}
            src={src}
            alt={alt}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={e => {
                e.currentTarget.style.visibility = 'hidden';
            }}
        />
    );
}
function DiscPicture({ disc }: { disc: Disc }): JSX.Element {
    const [failed, setFailed] = useState<Set<string>>(() => new Set());
    const src = discImageSource(disc, failed);
    if (!src) {
        return (
            <span
                class="disc-image-placeholder"
                title="Disc artwork unavailable"
            >
                <Icon name="disc" size={30} />
            </span>
        );
    }
    return (
        <img
            key={src}
            src={src}
            alt=""
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setFailed(old => new Set([...old, src]))}
        />
    );
}
function RecommendedMark({
    source = 'HoYoLAB'
}: {
    source?: string;
}): JSX.Element {
    return (
        <span
            role="img"
            class="recommended-mark"
            title={`Recommended by ${source}`}
            aria-label={`Recommended by ${source}`}
        >
            ★
        </span>
    );
}
function StatRows({
    stats,
    recommendationSource
}: {
    stats: Stat[];
    recommendationSource?: string;
}): JSX.Element {
    return (
        <dl class="stat-rows">
            {stats.map(s => (
                <div
                    key={s.type}
                    class={s.recommended ? 'recommended-stat' : ''}
                >
                    <dt>
                        {s.recommended && (
                            <RecommendedMark source={recommendationSource} />
                        )}
                        {statName(s)}
                    </dt>
                    <dd>
                        {s.final ?? s.value}
                        {s.upgrades !== undefined && (
                            <span
                                role="img"
                                class="roll-badge"
                                title={`${s.rolls} total rolls: 1 initial occurrence + ${s.upgrades} upgrades`}
                                aria-label={`${s.upgrades} upgrades; ${s.rolls} total rolls`}
                            >
                                +{s.upgrades}
                            </span>
                        )}
                    </dd>
                </div>
            ))}
        </dl>
    );
}
function DiscCard({
    disc,
    slot,
    wearer,
    onWearer,
    ratingAgent,
    profile,
    onEdit,
    onDelete,
    actionsDisabled = false,
    edited,
    agentMatches,
    onAgentMatch
}: {
    disc?: Disc;
    slot: number;
    wearer?: Agent;
    onWearer?: () => void;
    ratingAgent?: Agent;
    profile?: Profile;
    onEdit?: () => void;
    onDelete?: () => void;
    actionsDisabled?: boolean;
    edited?: boolean;
    agentMatches?: DiscAgentMatch[];
    onAgentMatch?: (id: number) => void;
}): JSX.Element {
    const [matchesExpanded, setMatchesExpanded] = useState(false);
    if (!disc) {
        return (
            <article class="disc-card empty-disc">
                <span class="slot">{String(slot).padStart(2, '0')}</span>
                <Icon name="disc" size={38} />
                <h3>No disc equipped</h3>
                <p>Slot {slot} is empty</p>
            </article>
        );
    }
    const recommendationAgent = ratingAgent ?? wearer;
    const recommended = recommendationAgent
        ? discWithRecommendations(recommendationAgent, disc, profile)
        : { disc, source: null };
    const displayedDisc = recommended.disc;
    const recommendationSource = recommended.source ?? undefined;
    return (
        <article class="disc-card">
            <div class="disc-head">
                <DiscPicture disc={displayedDisc} />
                <div>
                    <span class="eyebrow">
                        SLOT {slot}{' '}
                        <span class="rank">{displayedDisc.rarity}</span>
                    </span>
                    <h3>{displayedDisc.set_effect.name}</h3>
                </div>
                <span class="disc-level">+{displayedDisc.level}</span>
            </div>
            <div
                class={`main-stat ${displayedDisc.main_properties.some(s => s.recommended) ? 'recommended-stat' : ''}`}
            >
                <span>
                    {displayedDisc.main_properties.some(s => s.recommended) && (
                        <RecommendedMark source={recommendationSource} />
                    )}
                    {displayedDisc.main_properties.map(statName).join(' / ')}
                </span>
                <strong>
                    {displayedDisc.main_properties
                        .map(s => s.value)
                        .join(' / ')}
                </strong>
            </div>
            <StatRows
                stats={displayedDisc.properties}
                recommendationSource={recommendationSource}
            />
            <div
                class="disc-roll-summary"
                title="HoYoLAB recommended substats for the equipped Agent; total rolls include each substat’s initial occurrence. Main stats are excluded."
            >
                {disc.recommendedRolls == null ? (
                    <span>Recommended rolls unavailable</span>
                ) : (
                    <>
                        <strong>{disc.recommendedRolls}</strong> recommended{' '}
                        {disc.recommendedRolls === 1 ? 'roll' : 'rolls'}{' '}
                        <span>
                            {disc.recommendedUpgrades} upgrade{' '}
                            {disc.recommendedUpgrades === 1 ? 'hit' : 'hits'}
                        </span>
                    </>
                )}
            </div>
            {(ratingAgent ?? wearer) && (
                <DiscRating
                    agent={(ratingAgent ?? wearer)!}
                    disc={displayedDisc}
                    profile={profile}
                />
            )}
            {wearer && (
                <button type="button" class="wearer" onClick={onWearer}>
                    <Picture src={wearer.square_icon} alt="" />
                    {wearer.name}
                    <Icon name="arrow" size={15} />
                </button>
            )}
            {onEdit && onDelete && (
                <DiscActions
                    edited={edited}
                    disabled={actionsDisabled}
                    onEdit={onEdit}
                    onDelete={onDelete}
                />
            )}
            {agentMatches &&
                (agentMatches.length > 0 ? (
                    <details
                        class="disc-agent-matches"
                        onToggle={event =>
                            setMatchesExpanded(event.currentTarget.open)
                        }
                    >
                        <summary>
                            {agentMatches.length} recommended{' '}
                            {agentMatches.length === 1 ? 'agent' : 'agents'}
                        </summary>
                        <p class="muted">
                            Recommended set: {displayedDisc.set_effect.name}
                        </p>
                        {matchesExpanded && (
                            <ul>
                                {agentMatches.map(
                                    ({ agent, main, substats }) => (
                                        <li key={agent.id}>
                                            <button
                                                type="button"
                                                class="text-button"
                                                onClick={() =>
                                                    onAgentMatch?.(agent.id)
                                                }
                                            >
                                                {agent.name}
                                            </button>
                                            {main.length > 0 && (
                                                <span>
                                                    Main:{' '}
                                                    {main
                                                        .map(statName)
                                                        .join(', ')}
                                                </span>
                                            )}
                                            {substats.length > 0 && (
                                                <span>
                                                    Substats:{' '}
                                                    {substats
                                                        .map(statName)
                                                        .join(', ')}
                                                </span>
                                            )}
                                        </li>
                                    )
                                )}
                            </ul>
                        )}
                    </details>
                ) : (
                    <p class="disc-agent-matches muted">
                        No matching agent recommendations
                    </p>
                ))}
        </article>
    );
}
function AgentDetail({
    agent,
    capContext
}: {
    agent: Agent;
    capContext?: Profile;
}): JSX.Element {
    const engine = agent.w_engine;
    const recommendations = displayRecommendations(agent, capContext);
    const fallback = recommendations.source === 'Prydwen';
    const guidance = fallback
        ? (capContext ?? recommendedProfile(agent)).guidance
        : undefined;
    const highlightedAgent = fallback
        ? {
              ...agent,
              recommendations: {
                  ...agent.recommendations,
                  stats: recommendations.stats,
                  rolls: null,
                  upgrades: null
              }
          }
        : agent;
    const sets = [
        ...new Map(
            agent.discs.map(d => [d.set_effect.id, d.set_effect])
        ).values()
    ];
    return (
        <div class="agent-detail" key={agent.id}>
            <section class="agent-hero">
                <div class="agent-identity">
                    <Picture
                        src={agent.square_icon}
                        alt={agent.name}
                        className="hero-portrait"
                    />
                    <div>
                        <div class="eyebrow">{agent.faction_name}</div>
                        <h1>{agent.name}</h1>
                        <div class="tags">
                            <span class={`element e${agent.element}`}>
                                {elements[agent.element] ?? 'Unknown attribute'}
                            </span>
                            <span>
                                {roles[agent.specialty] ?? 'Unknown role'}
                            </span>
                            <span class="rank">{agent.rarity}-Rank</span>
                        </div>
                        <div class="progression">
                            <span>
                                Level <b>{agent.level}</b>
                            </span>
                            <span>
                                Mindscape <b>{agent.rank}/6</b>
                            </span>
                            {!!agent.potential?.current && (
                                <span>
                                    Potential <b>{agent.potential.current}</b>
                                </span>
                            )}
                        </div>
                    </div>
                </div>
                <div class="engine">
                    {engine ? (
                        <>
                            <Picture src={engine.icon} alt="" />
                            <div>
                                <div class="eyebrow">
                                    W-ENGINE · {engine.rarity}-RANK
                                </div>
                                <h3>{engine.name}</h3>
                                <p>
                                    Level {engine.level} <span> / </span> Phase{' '}
                                    {engine.refinement}
                                </p>
                                <div class="engine-stats">
                                    {[
                                        ...engine.main_properties,
                                        ...engine.properties
                                    ].map(s => (
                                        <span
                                            key={s.type}
                                            class={
                                                agent.recommendations?.stats.some(
                                                    r => r.type === s.type
                                                )
                                                    ? 'recommended-stat'
                                                    : ''
                                            }
                                        >
                                            {agent.recommendations?.stats.some(
                                                r => r.type === s.type
                                            ) && <RecommendedMark />}
                                            {statName(s)} <b>{s.value}</b>
                                        </span>
                                    ))}
                                </div>
                            </div>
                        </>
                    ) : (
                        <p>No W-engine equipped</p>
                    )}
                </div>
            </section>
            <section
                class="recommendation-panel"
                aria-label={`${recommendations.source ?? 'Build'} recommended stats`}
            >
                <div>
                    <div class="eyebrow">
                        {recommendations.source ?? 'Build'} recommended stats
                        {fallback ? ' · fallback' : ''}
                    </div>
                    {recommendations.stats.length > 0 ? (
                        <div class="recommended-chips">
                            {recommendations.stats.map(s => (
                                <span key={s.type} title={s.name}>
                                    <RecommendedMark
                                        source={
                                            recommendations.source ?? undefined
                                        }
                                    />
                                    {recommendedStatName(s)}
                                </span>
                            ))}
                        </div>
                    ) : (
                        <p class="muted">
                            Recommendations unavailable for this imported Agent.
                        </p>
                    )}
                    <p class="recommendation-help">
                        {fallback
                            ? 'This import contains no usable HoYoLAB recommendation list. Showing the reviewed Prydwen build instead.'
                            : '★ Highlights HoYoLAB’s recommendations for the equipped build.'}{' '}
                        AP = Anomaly Proficiency.
                    </p>
                    {guidance && (
                        <div class="recommendation-help">
                            <p>
                                {Object.entries(guidance.mains)
                                    .map(
                                        ([slot, types]) =>
                                            `Slot ${slot}: ${types.map(t => guideStatNames[t] ?? t).join(' / ')}`
                                    )
                                    .join(' · ')}
                            </p>
                            <p>
                                Recommended 4-piece sets:{' '}
                                {guidance.sets.join(', ')}
                            </p>
                            <p>
                                <a
                                    href={guidance.source!}
                                    target="_blank"
                                    rel="noreferrer"
                                >
                                    Prydwen build guide
                                </a>{' '}
                                · reviewed {guidance.reviewed}
                            </p>
                        </div>
                    )}
                </div>
                {!fallback && agent.recommendations && (
                    <div class="agent-roll-summary">
                        <strong>{agent.recommendations.rolls ?? '—'}</strong>
                        <span>recommended rolls</span>
                        <small>
                            {agent.recommendations.upgrades == null
                                ? 'Roll counts unavailable'
                                : `${agent.recommendations.upgrades} upgrade hits`}{' '}
                            · across {agent.discs.length} discs
                        </small>
                    </div>
                )}
            </section>
            <BuildRatings agent={agent} profile={capContext} />
            <section class="stats-section">
                <div class="section-heading">
                    <h2>Agent stats</h2>
                    <span>As reported by HoYoLAB</span>
                </div>
                <div class="stat-grid">
                    {agent.properties.map(s => (
                        <div
                            key={s.type}
                            class={
                                recommendedTotal(highlightedAgent, s.type)
                                    ? 'recommended-stat recommended-total'
                                    : ''
                            }
                            title={
                                recommendedTotal(highlightedAgent, s.type)
                                    ? 'Recommended disc stats contribute to this total; no target threshold is implied.'
                                    : undefined
                            }
                        >
                            <CapNote
                                agent={agent}
                                stat={s.type}
                                context={capContext}
                            />
                            <span>
                                {recommendedTotal(highlightedAgent, s.type) && (
                                    <RecommendedMark
                                        source={
                                            recommendations.source ?? undefined
                                        }
                                    />
                                )}
                                {s.name}
                            </span>
                            <strong>{s.final ?? s.value}</strong>
                        </div>
                    ))}
                </div>
            </section>
            <section class="skills-section">
                <div class="section-heading">
                    <h2>Skills</h2>
                </div>
                <div class="skill-grid">
                    {[...agent.skills]
                        .sort(
                            (a, b) =>
                                [0, 2, 6, 1, 3, 5].indexOf(a.type) -
                                [0, 2, 6, 1, 3, 5].indexOf(b.type)
                        )
                        .map(s => (
                            <details key={s.type}>
                                <summary>
                                    <span>{skillNames[s.type] ?? 'Skill'}</span>
                                    <b>{s.level}</b>
                                </summary>
                                <div class="skill-copy">
                                    {s.items.map(i => (
                                        <div key={i.title}>
                                            <h4>{clean(i.title)}</h4>
                                            <p>{clean(i.text)}</p>
                                        </div>
                                    ))}
                                </div>
                            </details>
                        ))}
                </div>
            </section>
            <section>
                <div class="section-heading">
                    <h2>
                        Equipped discs{' '}
                        <span class="count">{agent.discs.length}/6</span>
                    </h2>
                    <span>
                        {agent.discs.length === 6
                            ? 'All slots equipped'
                            : `${6 - agent.discs.length} empty slots`}
                    </span>
                </div>
                <p class="roll-legend">
                    Recommended rolls count initial substat occurrences plus
                    upgrades; main stats are excluded. The +N badges show
                    upgrades only.
                </p>
                <div class="disc-grid">
                    {Array.from({ length: 6 }, (_, i) => (
                        <DiscCard
                            key={i}
                            ratingAgent={agent}
                            profile={capContext}
                            slot={i + 1}
                            disc={agent.discs.find(d => d.position === i + 1)}
                        />
                    ))}
                </div>
            </section>
            <div class="effect-grid">
                <section>
                    <div class="section-heading">
                        <h2>Set effects</h2>
                    </div>
                    {sets.length > 0 ? (
                        sets.map(s => {
                            const count = agent.discs.filter(
                                d => d.set_effect.id === s.id
                            ).length;
                            return (
                                <details class="effect" key={s.id}>
                                    <summary>
                                        <span>{s.name}</span>
                                        <span class="count">
                                            {count} pieces
                                        </span>
                                    </summary>
                                    <div>
                                        <p class={count >= 2 ? '' : 'inactive'}>
                                            <b>
                                                2-piece{' '}
                                                {count >= 2
                                                    ? '· Active'
                                                    : '· Inactive'}
                                            </b>
                                            {clean(s.two_piece_description)}
                                        </p>
                                        <p class={count >= 4 ? '' : 'inactive'}>
                                            <b>
                                                4-piece{' '}
                                                {count >= 4
                                                    ? '· Active'
                                                    : '· Inactive'}
                                            </b>
                                            {clean(s.four_piece_description)}
                                        </p>
                                    </div>
                                </details>
                            );
                        })
                    ) : (
                        <p class="muted">
                            Equip discs to activate set effects.
                        </p>
                    )}
                </section>
                <section>
                    <div class="section-heading">
                        <h2>Build effects</h2>
                    </div>
                    {engine && (
                        <details class="effect">
                            <summary>
                                {engine.effect_title || 'W-engine effect'}
                            </summary>
                            <p>{clean(engine.effect_description)}</p>
                        </details>
                    )}
                    <details class="effect">
                        <summary>
                            Mindscape Cinema{' '}
                            <span class="count">{agent.rank}/6</span>
                        </summary>
                        <div>
                            {agent.ranks.map(r => (
                                <p
                                    key={r.position}
                                    class={r.unlocked ? '' : 'inactive'}
                                >
                                    <b>
                                        {r.position}. {r.name} ·{' '}
                                        {r.unlocked ? 'Unlocked' : 'Locked'}
                                    </b>
                                    {clean(r.desc)}
                                </p>
                            ))}
                        </div>
                    </details>
                </section>
            </div>
        </div>
    );
}

const DISC_PAGE = 48;
const SLOTS = [1, 2, 3, 4, 5, 6];
function Inventory({
    snapshot,
    editable,
    profiles,
    onAgent,
    onReload,
    importing
}: {
    snapshot: Snapshot;
    /** Edit, delete and restore need the local API's disc rules. */
    editable: boolean;
    profiles?: Record<string, Profile>;
    onAgent: (id: number) => void;
    onReload: () => Promise<void>;
    importing: boolean;
}): JSX.Element {
    const agents = snapshot.agents;
    const [filters, setFilters] = useState({ ...emptyDiscFilters });
    const entries = useMemo(() => inventoryDiscs(snapshot), [snapshot]);
    const deleted = sortDiscs(deletedDiscs(snapshot));
    const [editor, setEditor] = useState<{
        entry: DiscEntry;
        mode: DiscEditorMode;
    } | null>(null);
    const matches = useMemo(
        () => inventoryRecommendations(entries, agents, profiles),
        [entries, agents, profiles]
    );
    const recommendedKeys = new Set(
        [...matches].filter(([, agents]) => agents.length).map(([key]) => key)
    );
    const visible = sortDiscs(filterDiscs(entries, filters, recommendedKeys));
    // Render cards in pages: a full inventory is hundreds of cards. More load
    // as the end of the grid nears, or from the button.
    const [limit, setLimit] = useState(DISC_PAGE);
    useEffect(() => setLimit(DISC_PAGE), [filters]);
    const moreRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const node = moreRef.current;
        if (!node || typeof IntersectionObserver === 'undefined') {
            return;
        }
        const observer = new IntersectionObserver(
            seen => {
                if (seen.some(e => e.isIntersecting)) {
                    setLimit(n => n + DISC_PAGE);
                }
            },
            { rootMargin: '800px 0px' }
        );
        observer.observe(node);
        return () => observer.disconnect();
    }, [limit, visible.length]);
    const sets = [
        ...new Map(
            entries.map(({ disc }) => [
                disc.set_effect.id,
                disc.set_effect.name
            ])
        ).entries()
    ].sort((a, b) => a[1].localeCompare(b[1]));
    const mains = [
        ...new Map(
            entries.flatMap(({ disc }) =>
                disc.main_properties.map(s => [s.type, statName(s)] as const)
            )
        ).entries()
    ].sort((a, b) => a[1].localeCompare(b[1]));
    const change = (key: keyof typeof filters, value: string): void =>
        setFilters(old => ({ ...old, [key]: value }));
    const active = Object.values(filters).some(Boolean);
    return (
        <div class="inventory">
            <label class="select-field inventory-recommendation-filter">
                <span>Agent recommendations</span>
                <select
                    aria-label="Filter discs by agent recommendations"
                    value={filters.recommendation}
                    onChange={e => {
                        const recommendation = e.currentTarget.value;
                        setFilters(old => ({
                            ...old,
                            recommendation,
                            wearer: recommendation ? 'unequipped' : ''
                        }));
                    }}
                >
                    <option value="">All discs</option>
                    <option value="with">
                        With recommended agents · Unequipped
                    </option>
                    <option value="without">
                        Without recommendations · Unequipped
                    </option>
                </select>
                <p class="muted">
                    For the same owned agent, a disc must belong to a
                    recommended set. Slots 1–3 need at least one preferred
                    substat; slots 4–6 require a preferred main stat for that
                    slot (any listed alternative qualifies). Upgrade value and
                    full set bonuses are not checked. Both recommendation views
                    exclude equipped discs.
                </p>
            </label>
            <div class="inventory-toolbar">
                <label class="search">
                    <Icon name="search" size={18} />
                    <input
                        aria-label="Search discs"
                        placeholder="Search discs or Agents…"
                        value={filters.query}
                        onInput={e => change('query', e.currentTarget.value)}
                    />
                </label>
                <label class="select-field">
                    <span>Disc set</span>
                    <select
                        aria-label="Filter discs by set"
                        value={filters.set}
                        onChange={e => change('set', e.currentTarget.value)}
                    >
                        <option value="">All sets</option>
                        {sets.map(([id, name]) => (
                            <option key={id} value={id}>
                                {name}
                            </option>
                        ))}
                    </select>
                </label>
                <label class="select-field">
                    <span>Slot</span>
                    <select
                        aria-label="Filter discs by slot"
                        value={filters.slot}
                        onChange={e => change('slot', e.currentTarget.value)}
                    >
                        <option value="">All slots</option>
                        {SLOTS.map(slot => (
                            <option key={slot} value={slot}>
                                Slot {slot}
                            </option>
                        ))}
                    </select>
                </label>
                <label class="select-field">
                    <span>Main stat</span>
                    <select
                        aria-label="Filter discs by main stat"
                        value={filters.main}
                        onChange={e => change('main', e.currentTarget.value)}
                    >
                        <option value="">All main stats</option>
                        {mains.map(([id, name]) => (
                            <option key={id} value={id}>
                                {name}
                            </option>
                        ))}
                    </select>
                </label>
                <label class="select-field">
                    <span>Equipped by</span>
                    <select
                        aria-label="Filter discs by wearer"
                        value={filters.wearer}
                        disabled={!!filters.recommendation}
                        onChange={e => change('wearer', e.currentTarget.value)}
                    >
                        <option value="">All Agents</option>
                        <option value="unequipped">Unequipped</option>
                        {agents
                            .filter(a => a.discs.length)
                            .sort((a, b) => a.name.localeCompare(b.name))
                            .map(a => (
                                <option key={a.id} value={a.id}>
                                    {a.name}
                                </option>
                            ))}
                    </select>
                </label>
            </div>
            <div class="section-heading">
                <h2>
                    Available collection{' '}
                    <span class="count" aria-live="polite">
                        {visible.length} / {entries.length}
                    </span>
                </h2>
                {active ? (
                    <button
                        type="button"
                        class="text-button"
                        onClick={() => setFilters({ ...emptyDiscFilters })}
                    >
                        Clear filters
                    </button>
                ) : (
                    <span>
                        {snapshot.discInventory
                            ? 'Equipped and accepted Android scans'
                            : 'Currently equipped items only'}
                    </span>
                )}
            </div>
            {visible.length > 0 ? (
                <div class="inventory-grid">
                    {visible.slice(0, limit).map(entry => {
                        const { key, disc, wearer } = entry;
                        return (
                            <DiscCard
                                key={key}
                                disc={disc}
                                slot={disc.position}
                                edited={entry.edited}
                                agentMatches={matches.get(key)}
                                onAgentMatch={onAgent}
                                onEdit={
                                    editable
                                        ? () =>
                                              setEditor({ entry, mode: 'edit' })
                                        : undefined
                                }
                                onDelete={
                                    editable
                                        ? () =>
                                              setEditor({
                                                  entry,
                                                  mode: 'delete'
                                              })
                                        : undefined
                                }
                                actionsDisabled={importing}
                                wearer={wearer ?? undefined}
                                profile={
                                    wearer ? profiles?.[wearer.id] : undefined
                                }
                                onWearer={
                                    wearer
                                        ? () => onAgent(wearer.id)
                                        : undefined
                                }
                            />
                        );
                    })}
                    {visible.length > limit && (
                        <div class="inventory-more" ref={moreRef}>
                            <button
                                type="button"
                                onClick={() => setLimit(n => n + DISC_PAGE)}
                            >
                                Show more discs ({visible.length - limit} left)
                            </button>
                        </div>
                    )}
                </div>
            ) : (
                <div class="empty-state">
                    <Icon name="disc" size={38} />
                    <h3>No discs match these filters</h3>
                    <p>Try a different set, slot or main stat.</p>
                    <button
                        type="button"
                        onClick={() => setFilters({ ...emptyDiscFilters })}
                    >
                        Clear filters
                    </button>
                </div>
            )}
            {deleted.length > 0 && (
                <details class="deleted-discs">
                    <summary>Deleted discs ({deleted.length})</summary>
                    <p>
                        These records are excluded from optimization. Restoring
                        brings back the original imported stats.
                    </p>
                    {deleted.map(entry => (
                        <div key={entry.key} class="deleted-disc">
                            <span>
                                {entry.disc.set_effect.name} · Slot{' '}
                                {entry.disc.position} · +{entry.disc.level} ·{' '}
                                {entry.wearer?.name ?? 'Unequipped'} · ID …
                                {entry.key.slice(-8)}
                            </span>
                            {editable && (
                                <button
                                    type="button"
                                    disabled={importing}
                                    onClick={() =>
                                        setEditor({ entry, mode: 'restore' })
                                    }
                                >
                                    Restore
                                </button>
                            )}
                        </div>
                    ))}
                </details>
            )}
            {editor && (
                <DiscEditor
                    key={`${editor.entry.key}:${editor.mode}`}
                    entry={editor.entry}
                    mode={editor.mode}
                    onClose={() => setEditor(null)}
                    onSaved={onReload}
                />
            )}
        </div>
    );
}

function App(): JSX.Element {
    const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
    const [loadError, setLoadError] = useState('');
    // No builds imported yet: onboarding rather than an error.
    const [noBuilds, setNoBuilds] = useState(false);
    const [state, setState] = useState<ImportState | null>(null);
    // Outcome of importing, undoing or removing builds saved in this browser.
    const [dataNotice, setDataNotice] = useState<{
        text: string;
        error?: boolean;
        /** Revision an import produced, while it can still be undone. */
        undo?: number;
        /** Another tab changed the builds; this tab still shows the old ones. */
        stale?: boolean;
    } | null>(null);
    // Unsaved preference changes, which loading other builds would discard.
    const unsaved = useRef(false);
    const [selected, setSelected] = useState<number | null>(null);
    const [query, setQuery] = useState('');
    const [role, setRole] = useState('');
    const [equipment, setEquipment] = useState('');
    const [view, setView] = useState<View>(
        () => parseRoute(location.pathname).view
    );
    // An /agents/<slug> link waits for the builds before it can be resolved.
    const linkedAgent = useRef(parseRoute(location.pathname).agent);
    const refreshInFlight = useRef(false);
    function navigate(next: View, agentId: number | null = null): void {
        if (agentId !== null) {
            setSelected(agentId);
        }
        setView(next);
        const agent =
            agentId === null
                ? null
                : snapshot?.agents.find(a => a.id === agentId);
        const path = routePath(next, agent);
        if (location.pathname !== path) {
            history.pushState(null, '', path);
        }
    }
    function showAgent(id: number): void {
        navigate('agents', id);
        setQuery('');
        setRole('');
        setEquipment('');
    }
    useEffect(() => {
        const onPop = (): void => {
            const route = parseRoute(location.pathname);
            setView(route.view);
            const agent =
                route.agent && snapshot
                    ? findAgent(snapshot.agents, route.agent)
                    : undefined;
            if (agent) {
                setSelected(agent.id);
            }
        };
        addEventListener('popstate', onPop);
        return () => removeEventListener('popstate', onPop);
    }, [snapshot]);
    // Keys the optimizer so trials and search results never outlive the
    // inventory identities they reference (an accepted scan replaces them).
    const inventory = useMemo(
        () => (snapshot ? inventoryVersion(snapshot) : ''),
        [snapshot]
    );
    useEffect(() => {
        if (snapshot) {
            return registerBuildTools(snapshot, showAgent);
        }
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- showAgent is made anew by each render, and reads only the snapshot, which the effect depends on
    }, [snapshot]);
    function show(s: Snapshot | null): void {
        setSnapshot(s);
        setLoadError('');
        setNoBuilds(!s);
        if (!s) {
            return;
        }
        const linked = linkedAgent.current
            ? findAgent(s.agents, linkedAgent.current)?.id
            : undefined;
        linkedAgent.current = null;
        setSelected(
            old =>
                linked ??
                (s.agents.some(a => a.id === old)
                    ? old
                    : (s.agents.find(a => a.discs.length === 6)?.id ??
                      s.agents[0]?.id ??
                      null))
        );
    }
    async function load(rethrow = false): Promise<void> {
        // The builds are about to be re-read, so an Undo or "changed in another
        // tab" notice for the ones on screen no longer applies.
        setDataNotice(n => (n?.undo !== undefined || n?.stale ? null : n));
        try {
            show(
                backend === 'browser'
                    ? ((await readStored())?.snapshot ?? null)
                    : await api<Snapshot>('/api/builds')
            );
        } catch (e) {
            if (e instanceof ApiError && e.status === 404) {
                setNoBuilds(true);
                setLoadError('');
            } else {
                setLoadError((e as Error).message);
            }
            if (rethrow) {
                throw e;
            }
        }
    }
    useEffect(() => {
        void load();
        if (backend === 'browser') {
            return onStoredChange(() => {
                // Loading now would silently discard unsaved preferences.
                if (unsaved.current) {
                    setDataNotice({
                        text: 'Your builds changed in another tab. Loading them discards the unsaved preference changes in this tab.',
                        stale: true
                    });
                } else {
                    void load();
                }
            });
        }
        api<ImportState>('/api/import')
            .then(setState)
            .catch(() =>
                setLoadError(
                    'The local importer is unavailable. Start the app with npm run dev.'
                )
            );
    }, []);
    function imported({ snapshot: s, revision }: Stored): void {
        show(s);
        const discs = s.summary.discs;
        setDataNotice({
            text: `Imported ${s.agents.length} agents${discs ? ` and ${discs} discs` : ''}.`,
            undo: revision
        });
    }
    async function undoImport(revision: number): Promise<void> {
        try {
            const previous = await undoReplace(revision);
            show(previous?.snapshot ?? null);
            setDataNotice({ text: 'Import undone.' });
        } catch (e) {
            setDataNotice({ text: (e as Error).message, error: true });
        }
    }
    async function removeData(): Promise<void> {
        if (
            !confirm(
                'Remove your builds and preferences from this browser? Download a backup first if you want to keep them.'
            )
        ) {
            return;
        }
        try {
            await clearStored();
            show(null);
            setDataNotice({
                text: 'Your builds were removed from this browser.'
            });
        } catch (e) {
            setDataNotice({ text: (e as Error).message, error: true });
        }
    }
    const importFailed = (text: string): void =>
        setDataNotice({ text, error: true });
    useEffect(() => {
        if (!state?.running) {
            return;
        }
        const poll = async (): Promise<void> => {
            try {
                const s = await api<ImportState>('/api/import');
                setState(s);
                if (
                    !s.running &&
                    (s.outcome === 'success' || s.outcome === 'warning')
                ) {
                    void load();
                }
            } catch {
                setState(old =>
                    old
                        ? {
                              ...old,
                              running: false,
                              outcome: 'error',
                              message:
                                  'Connection lost. Reload to check import status.'
                          }
                        : old
                );
            }
        };
        const timer = setInterval(() => void poll(), 1000);
        return () => clearInterval(timer);
    }, [state?.running]);
    async function refresh(): Promise<void> {
        if (refreshInFlight.current || state?.running) {
            return;
        }
        refreshInFlight.current = true;
        try {
            const latest = await api<ImportState>('/api/import');
            if (latest.running) {
                setState(latest);
                return;
            }
            setState({
                ...latest,
                running: true,
                outcome: null,
                message: 'Connecting to HoYoLAB…'
            });
            await api('/api/import', {
                method: 'POST',
                headers: { 'X-Import-Token': latest.token }
            });
        } catch (e) {
            setState(old => ({
                ...old!,
                running: false,
                outcome: 'error',
                message: (e as Error).message
            }));
        } finally {
            refreshInFlight.current = false;
        }
    }
    const agents = snapshot?.agents ?? [];
    const filtered = agents.filter(
        a =>
            `${a.name} ${a.full_name} ${a.faction_name}`
                .toLowerCase()
                .includes(query.toLowerCase()) &&
            (!role || a.specialty === Number(role)) &&
            (!equipment ||
                (equipment === 'full'
                    ? a.discs.length === 6
                    : equipment === 'partial'
                      ? a.discs.length > 0 && a.discs.length < 6
                      : a.discs.length === 0))
    );
    const agent = agents.find(a => a.id === selected);
    const shown = workspace(view, snapshot, loadError || noBuilds);
    return (
        <div class="app-shell">
            <aside class="rail">
                <a
                    class="brand"
                    href="/"
                    aria-label="Sixth Slot home"
                    onClick={e => {
                        e.preventDefault();
                        navigate('agents');
                    }}
                >
                    <BrandMark size={34} />
                    <b>
                        <span>SIXTH</span> <span>SLOT</span>
                    </b>
                </a>
                <nav aria-label="Main navigation">
                    <button
                        type="button"
                        class={view === 'agents' ? 'active' : ''}
                        onClick={() => navigate('agents', selected)}
                        aria-pressed={view === 'agents'}
                    >
                        <Icon name="agents" />
                        <span>Agents</span>
                    </button>
                    <button
                        type="button"
                        class={view === 'discs' ? 'active' : ''}
                        onClick={() => navigate('discs')}
                        aria-pressed={view === 'discs'}
                    >
                        <Icon name="disc" />
                        <span>Discs</span>
                    </button>
                    <button
                        type="button"
                        class={view === 'optimizer' ? 'active' : ''}
                        onClick={() => navigate('optimizer')}
                        aria-pressed={view === 'optimizer'}
                    >
                        <Icon name="optimize" />
                        <span>Optimize</span>
                    </button>
                </nav>
                <span class="rail-bottom">
                    FOR
                    <br />
                    ZZZ
                </span>
            </aside>
            <div class="workspace">
                <header class="topbar">
                    <div class="breadcrumb">
                        YOUR ACCOUNT <span>/</span>{' '}
                        <b>
                            {view === 'agents'
                                ? 'AGENT BUILDS'
                                : view === 'optimizer'
                                  ? 'OPTIMIZATION'
                                  : 'DISC INVENTORY'}
                        </b>
                    </div>
                    <div class="account">
                        <span class="avatar-initial" aria-hidden="true">
                            {accountInitial(snapshot?.account.nickname)}
                        </span>
                        <div>
                            <b>
                                {/* oxlint-disable-next-line typescript/prefer-nullish-coalescing -- an empty nickname falls back too */}
                                {snapshot?.account.nickname || 'Your account'}
                            </b>
                            <span>
                                {snapshot
                                    ? accountDetails(
                                          snapshot.account.server,
                                          snapshot.uid
                                      )
                                    : 'No builds imported'}
                            </span>
                        </div>
                    </div>
                </header>
                <div class="overview">
                    <div>
                        <h2>
                            {view === 'agents'
                                ? 'Agent builds'
                                : view === 'optimizer'
                                  ? 'Optimize builds'
                                  : 'Disc inventory'}
                            <span class="yellow-dot" />
                        </h2>
                        <p>
                            {snapshot
                                ? `${snapshot.summary.agents} Agents`
                                : 'Your equipped builds'}{' '}
                            <span> / </span> {snapshot?.summary.discs ?? '—'}{' '}
                            discs <span> / </span>{' '}
                            {snapshot?.summary.wEngines ?? '—'} W-engines
                        </p>
                    </div>
                    <div class="sync">
                        <div>
                            <span class="sync-label">
                                {backend === 'browser'
                                    ? 'SAVED IN THIS BROWSER'
                                    : 'LOCAL SNAPSHOT'}
                            </span>
                            <time dateTime={snapshot?.completedAt}>
                                {snapshot
                                    ? `Imported ${date(snapshot.completedAt)}`
                                    : 'No import loaded'}
                            </time>
                        </div>
                        {snapshot && (
                            <button
                                type="button"
                                class="secondary"
                                onClick={() => downloadBackup(snapshot)}
                            >
                                Back up
                            </button>
                        )}
                        {backend === 'browser' ? (
                            snapshot && (
                                <ImportButton
                                    className="primary"
                                    label="Import"
                                    onImported={imported}
                                    onError={importFailed}
                                />
                            )
                        ) : (
                            <button
                                type="button"
                                class="primary"
                                disabled={state?.running}
                                onClick={() => void refresh()}
                            >
                                <span class={state?.running ? 'spin' : ''}>
                                    <Icon name="refresh" size={17} />
                                </span>
                                {state?.running
                                    ? 'Importing…'
                                    : 'Refresh builds'}
                            </button>
                        )}
                    </div>
                </div>
                <div class="mobile-import-time">
                    <time dateTime={snapshot?.completedAt}>
                        {snapshot
                            ? `${backend === 'browser' ? 'Saved in this browser' : 'Local snapshot'} · Imported ${date(snapshot.completedAt)}`
                            : 'No import loaded'}
                    </time>
                </div>
                {backend === 'local' && (
                    <>
                        <DrivePanel
                            snapshot={snapshot}
                            importing={!!state?.running}
                            onRestore={load}
                        />
                        <AndroidImportPanel
                            snapshot={snapshot}
                            importing={!!state?.running}
                            onAccept={load}
                        />
                    </>
                )}
                {dataNotice && (
                    <div
                        role={dataNotice.error ? 'alert' : 'status'}
                        class={`notice ${dataNotice.error ? 'error' : ''}`}
                    >
                        {dataNotice.text}{' '}
                        {dataNotice.undo !== undefined && (
                            <button
                                type="button"
                                onClick={() =>
                                    void undoImport(dataNotice.undo!)
                                }
                            >
                                Undo
                            </button>
                        )}
                        {dataNotice.stale && (
                            <button type="button" onClick={() => void load()}>
                                Load them
                            </button>
                        )}
                        <button
                            type="button"
                            aria-label="Dismiss"
                            onClick={() => setDataNotice(null)}
                        >
                            <Icon name="close" size={14} />
                        </button>
                    </div>
                )}
                {state?.message && (
                    <div
                        role="status"
                        class={`notice ${state.outcome === 'error' || state.outcome === 'warning' ? 'error' : ''}`}
                    >
                        {state.message}
                    </div>
                )}
                {loadError && (
                    <div class="notice error" role="alert">
                        {loadError}{' '}
                        <button type="button" onClick={() => void load()}>
                            Retry
                        </button>
                    </div>
                )}
                {snapshot && (
                    <div hidden={view !== 'optimizer'}>
                        <ErrorBoundary
                            label="Optimization"
                            resetKey={inventory}
                        >
                            <Optimizer
                                key={inventory}
                                snapshot={snapshot}
                                importing={!!state?.running}
                                onSave={load}
                                onDirty={dirty => {
                                    unsaved.current = dirty;
                                }}
                            />
                        </ErrorBoundary>
                    </div>
                )}
                {shown === 'loading' ? (
                    <div class="loading">Loading your equipped builds…</div>
                ) : shown === 'onboarding' ? (
                    <div class="empty-state onboarding">
                        <BrandMark size={44} />
                        <h3>
                            {noBuilds
                                ? 'Import your builds to get started'
                                : 'Your builds could not be loaded'}
                        </h3>
                        {noBuilds ? (
                            backend === 'browser' ? (
                                <>
                                    <p>
                                        Sixth Slot keeps your builds in this
                                        browser. Choose a Sixth Slot backup file
                                        to begin.
                                    </p>
                                    <ImportButton
                                        className="primary"
                                        label="Choose backup file"
                                        onImported={imported}
                                        onError={importFailed}
                                    />
                                    <p class="muted">
                                        Using the local app? Its Back up button
                                        creates this file.
                                    </p>
                                </>
                            ) : (
                                <p>
                                    Use Refresh builds to import your agents
                                    from HoYoLAB, or load a save from Google
                                    Drive.
                                </p>
                            )
                        ) : (
                            <p>Check the message above, then retry.</p>
                        )}
                    </div>
                ) : shown === 'optimizer' ? null : shown === 'agents' ? (
                    <div class="build-layout">
                        <aside class="roster">
                            <div class="roster-controls">
                                <label class="search">
                                    <Icon name="search" size={18} />
                                    <input
                                        aria-label="Search Agents"
                                        placeholder="Search Agents…"
                                        value={query}
                                        onInput={e =>
                                            setQuery(e.currentTarget.value)
                                        }
                                    />
                                    {query && (
                                        <button
                                            type="button"
                                            aria-label="Clear Agent search"
                                            onClick={() => setQuery('')}
                                        >
                                            <Icon name="close" size={16} />
                                        </button>
                                    )}
                                </label>
                                <div class="filter-row">
                                    <select
                                        aria-label="Filter Agents by role"
                                        value={role}
                                        onChange={e =>
                                            setRole(e.currentTarget.value)
                                        }
                                    >
                                        <option value="">All roles</option>
                                        {Object.entries(roles).map(
                                            ([id, name]) => (
                                                <option key={id} value={id}>
                                                    {name}
                                                </option>
                                            )
                                        )}
                                    </select>
                                    <select
                                        aria-label="Filter Agents by equipment"
                                        value={equipment}
                                        onChange={e =>
                                            setEquipment(e.currentTarget.value)
                                        }
                                    >
                                        <option value="">All builds</option>
                                        <option value="full">
                                            Fully equipped
                                        </option>
                                        <option value="partial">
                                            Partly equipped
                                        </option>
                                        <option value="empty">No discs</option>
                                    </select>
                                </div>
                                <div class="roster-caption">
                                    <span>OWNED AGENTS</span>
                                    <span>
                                        {filtered.length} / {agents.length}
                                    </span>
                                </div>
                            </div>
                            <div class="roster-list">
                                {filtered.map(a => (
                                    <button
                                        type="button"
                                        class={`agent-row ${selected === a.id ? 'selected' : ''}`}
                                        onClick={() => navigate('agents', a.id)}
                                        aria-pressed={selected === a.id}
                                        key={a.id}
                                    >
                                        <div class="portrait">
                                            <Picture
                                                src={a.square_icon}
                                                alt=""
                                            />
                                            <span>{a.rarity}</span>
                                        </div>
                                        <div class="row-info">
                                            <strong>{a.name}</strong>
                                            <span>
                                                {roles[a.specialty]} <i>·</i>{' '}
                                                Lv. {a.level}
                                            </span>
                                            <div
                                                role="img"
                                                class="slot-dots"
                                                aria-label={`${a.discs.length} of 6 slots equipped`}
                                            >
                                                {SLOTS.map(slot => (
                                                    <i
                                                        key={slot}
                                                        class={
                                                            a.discs.some(
                                                                d =>
                                                                    d.position ===
                                                                    slot
                                                            )
                                                                ? 'filled'
                                                                : ''
                                                        }
                                                    />
                                                ))}
                                            </div>
                                        </div>
                                        <span class="cinema">M{a.rank}</span>
                                    </button>
                                ))}
                                {filtered.length === 0 && (
                                    <div class="empty-state">
                                        <h3>No matching Agents</h3>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setQuery('');
                                                setRole('');
                                                setEquipment('');
                                            }}
                                        >
                                            Clear filters
                                        </button>
                                    </div>
                                )}
                            </div>
                        </aside>
                        {agent ? (
                            <ErrorBoundary
                                label="This Agent build"
                                resetKey={`${agent.id}:${inventory}`}
                            >
                                <AgentDetail
                                    agent={agent}
                                    capContext={recommendedProfile(
                                        agent,
                                        snapshot?.optimizer?.profiles[agent.id]
                                    )}
                                />
                            </ErrorBoundary>
                        ) : (
                            <div class="empty-state">
                                No Agent builds available yet.
                            </div>
                        )}
                    </div>
                ) : (
                    snapshot && (
                        <ErrorBoundary label="Discs" resetKey={inventory}>
                            <Inventory
                                snapshot={snapshot}
                                editable={backend === 'local'}
                                onReload={() => load(true)}
                                importing={!!state?.running}
                                profiles={recommendedProfiles(snapshot)}
                                onAgent={id => {
                                    showAgent(id);
                                    window.scrollTo({ top: 0 });
                                }}
                            />
                        </ErrorBoundary>
                    )
                )}
                <footer>
                    <span>
                        SIXTH SLOT <b> / </b> DRIVE DISC OPTIMIZER FOR ZENLESS
                        ZONE ZERO
                    </span>
                    <span>
                        Fan-made. Not affiliated with HoYoverse.
                        {backend === 'browser' && snapshot && (
                            <>
                                {' '}
                                <button
                                    type="button"
                                    class="text-button"
                                    onClick={() => void removeData()}
                                >
                                    Remove my builds from this browser
                                </button>
                            </>
                        )}
                    </span>
                </footer>
            </div>
        </div>
    );
}
render(
    <ErrorBoundary label="The app" resetKey="">
        <App />
    </ErrorBoundary>,
    document.querySelector('#app')!
);
