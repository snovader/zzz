"""Strict, versioned preferences shared by local snapshots and Drive archives."""

import math
import re

METRICS = {1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 232, 315, 316, 317, 318, 319, 323}
INVALID = 'Invalid optimizer preferences. Reload and try again.'


def require(ok):
    # Not assert: python -O strips asserts, which would let any archive through.
    if not ok:
        raise ValueError(INVALID)


def validate_settings(value):
    try:
        require(value['version'] == 1)

        def numeric(x, limit=1000000):
            require(type(x) in (int, float) and math.isfinite(x) and 0 <= x <= limit)
            return x

        def identifier(x):
            require(isinstance(x, str) and re.fullmatch(r'[0-9]{1,30}', x))
            return x

        profiles = {}
        require(isinstance(value['profiles'], dict) and len(value['profiles']) <= 500)
        for agent, profile in value['profiles'].items():
            identifier(agent)
            rules = {}
            for stat, rule in profile['rules'].items():
                require(int(identifier(stat)) in METRICS)
                rules[stat] = dict(
                    weight=numeric(rule['weight']),
                    minimum=None if rule['minimum'] is None else numeric(rule['minimum']),
                    cap=None if rule['cap'] is None else numeric(rule['cap']),
                    afterCap=numeric(rule['afterCap'], 1),
                )
            mains = {}
            for slot, main in profile['mains'].items():
                require(slot in ('4', '5', '6'))
                mains[slot] = identifier(main) if main else ''
            profiles[agent] = dict(
                rules=rules,
                mains=mains,
                fourSet=identifier(profile['fourSet']) if profile['fourSet'] else '',
                twoSet=identifier(profile['twoSet']) if profile['twoSet'] else '',
            )
            if 'buildVariant' in profile:
                require(profile['buildVariant'] in ('recommended', 'crit', 'anomaly'))
                profiles[agent]['buildVariant'] = profile['buildVariant']
            if 'ratingWeights' in profile:
                weights = profile['ratingWeights']
                require(isinstance(weights, dict) and len(weights) <= 10)
                require(
                    all(
                        k in {'11103', '11102', '12103', '12102', '13103', '13102', '20103', '21103', '31203', '23203'}
                        for k in weights
                    )
                )
                profiles[agent]['ratingWeights'] = {k: numeric(v, 1) for k, v in weights.items()}
            if 'anomalyTeamSize' in profile:
                size = profile['anomalyTeamSize']
                require(type(size) is int and size in (1, 2, 3))
                profiles[agent]['anomalyTeamSize'] = size
            if 'effectCaps' in profile:
                require(isinstance(profile['effectCaps'], dict) and len(profile['effectCaps']) <= len(METRICS))
                caps = {}
                for stat, options in profile['effectCaps'].items():
                    require(int(identifier(stat)) in METRICS)
                    require(type(options['enabled']) is bool)
                    caps[stat] = dict(
                        enabled=options['enabled'],
                        afterCap=numeric(options['afterCap'], 1),
                        combatBonus=None if options['combatBonus'] is None else numeric(options['combatBonus']),
                    )
                profiles[agent]['effectCaps'] = caps
        agents = value['lockedAgents']
        discs = value['lockedDiscs']
        require(isinstance(agents, list) and len(agents) <= 500)
        require(all(type(a) is int and 0 < a < 10000000 for a in agents))
        require(isinstance(discs, list) and len(discs) <= 3000)
        for key in discs:
            agent, slot = key.split(':')
            identifier(agent)
            require(slot in ('1', '2', '3', '4', '5', '6'))
        stamp = value['discSnapshot']
        require(isinstance(stamp, str) and len(stamp) <= 100)
        return dict(
            version=1,
            profiles=profiles,
            lockedAgents=sorted(set(agents)),
            lockedDiscs=sorted(set(discs)),
            discSnapshot=stamp,
        )
    except Exception:
        raise ValueError(INVALID) from None
