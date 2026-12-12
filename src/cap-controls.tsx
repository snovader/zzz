import type { JSX } from 'preact';
import { capOptions, effectCaps, scoringCap } from './caps.ts';
import type { Profile } from './optimizer.ts';
import type { Agent } from './types.ts';

export function CapControls({
    agent,
    profile,
    onChange
}: {
    agent: Agent;
    profile: Profile;
    onChange: (p: Profile) => void;
}): JSX.Element | null {
    const caps = effectCaps(agent, profile);
    if (caps.length === 0) {
        return null;
    }
    return (
        <div class="cap-controls">
            <h4>Effect caps in scoring</h4>
            <p class="muted">
                Support-buff stats stop adding score at their effect cap by
                default. Above-cap weight is a preference for remaining personal
                damage or survival, not a calculated damage multiplier. Jane’s
                AP keeps 100% weight by default. Minimums still constrain actual
                projected stats; manual soft caps override these rules.
            </p>
            {agent.id === 1581 && (
                <label>
                    Anomaly Agents in Remielle’s actual team
                    <select
                        aria-label="Remielle Anomaly team size"
                        value={profile.anomalyTeamSize ?? ''}
                        onChange={e => {
                            const next = { ...profile };
                            if (e.currentTarget.value) {
                                next.anomalyTeamSize = Number(
                                    e.currentTarget.value
                                );
                            } else {
                                delete next.anomalyTeamSize;
                            }
                            onChange(next);
                        }}
                    >
                        <option value="">
                            Unknown — do not apply a team cap
                        </option>
                        <option value="1">1 (including Remielle)</option>
                        <option value="2">2 (including Remielle)</option>
                        <option value="3">3 (including Remielle)</option>
                    </select>
                </label>
            )}
            {caps.map(cap => {
                const options = capOptions(cap, profile),
                    threshold = scoringCap(cap, profile);
                const edit = (next: Partial<typeof options>): void =>
                    onChange({
                        ...profile,
                        effectCaps: {
                            ...profile.effectCaps,
                            [cap.stat]: { ...options, ...next }
                        }
                    });
                const manual = profile.rules[cap.stat]?.cap != null;
                return (
                    <div class="cap-control" key={cap.stat}>
                        <label class="check-line">
                            <input
                                type="checkbox"
                                checked={options.enabled}
                                onChange={e =>
                                    edit({ enabled: e.currentTarget.checked })
                                }
                                aria-label={`Use ${cap.effect} cap`}
                            />
                            {cap.effect}
                        </label>
                        <p>
                            {manual
                                ? 'Manual soft cap overrides this effect rule.'
                                : threshold === null
                                  ? 'Not applied: disabled, missing skill data, or missing team/combat context.'
                                  : `Scoring threshold: ${threshold.toLocaleString(undefined, { maximumFractionDigits: 2 })} in the equipment estimate; ${(options.afterCap * 100).toLocaleString()}% stat weight above it.`}
                        </p>
                        <div class="cap-control-inputs">
                            <label>
                                Above-cap weight (%)
                                <input
                                    type="number"
                                    min="0"
                                    max="100"
                                    step="any"
                                    aria-label={`${cap.effect} above-cap weight`}
                                    value={options.afterCap * 100}
                                    onInput={e =>
                                        edit({
                                            afterCap:
                                                Math.max(
                                                    0,
                                                    Math.min(
                                                        100,
                                                        Number(
                                                            e.currentTarget
                                                                .value
                                                        ) || 0
                                                    )
                                                ) / 100
                                        })
                                    }
                                />
                            </label>
                            {cap.scope === 'combat' && (
                                <label>
                                    Assumed flat combat bonus
                                    <input
                                        type="number"
                                        min="0"
                                        max="1000000"
                                        step="any"
                                        aria-label={`${cap.effect} combat bonus`}
                                        placeholder="Unknown"
                                        value={options.combatBonus ?? ''}
                                        onInput={e =>
                                            edit({
                                                combatBonus:
                                                    e.currentTarget.value === ''
                                                        ? null
                                                        : Math.max(
                                                              0,
                                                              Math.min(
                                                                  1000000,
                                                                  Number(
                                                                      e
                                                                          .currentTarget
                                                                          .value
                                                                  ) || 0
                                                              )
                                                          )
                                            })
                                        }
                                    />
                                </label>
                            )}
                        </div>
                        <p class="muted">
                            {cap.condition} {cap.remaining}
                        </p>
                    </div>
                );
            })}
        </div>
    );
}
