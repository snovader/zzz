"""Project only recommendation and roll metadata from retained HoYoLAB responses."""

from copy import deepcopy
import math


def count(value, minimum=0, maximum=100):
    return value if type(value) is int and minimum <= value <= maximum else None


def public_agent(entry):
    build = deepcopy(entry['build'])
    # Retained upstream fields are optional metadata; malformed ones are ignored.
    raw = entry.get('raw')
    raw = raw if isinstance(raw, dict) else {}
    plan = raw.get('equip_plan_info')
    plan = plan if isinstance(plan, dict) else {}
    grade = plan.get('equip_rating')
    grades = {f'ER_{label}': label for label in ('SSS', 'SS', 'S', 'A', 'B', 'C', 'D', 'F')}
    grades['ER_S_Plus'] = 'S+'
    if isinstance(grade, str) and grade in grades:
        score = plan.get('equip_rating_score')
        valid_score = type(score) in (int, float) and math.isfinite(score) and score >= 0
        build['hoyolabRating'] = dict(grade=grades[grade], score=score if valid_score else None)
    recommended = plan.get('plan_effective_property_list')
    stats = []
    seen = set()
    if isinstance(recommended, list):
        for item in recommended:
            if not isinstance(item, dict):
                continue
            stat_id = count(item.get('id'), 1, 999999)
            system_id = count(item.get('system_id'), 1, 999999)
            name = item.get('full_name')
            if stat_id is not None and isinstance(name, str) and stat_id not in seen:
                stats.append(dict(type=stat_id, name=name, systemId=system_id))
                seen.add(stat_id)
    equip = raw.get('equip')
    raw_discs = {
        (d.get('equipment_type'), d.get('id')): d
        for d in (equip if isinstance(equip, list) else [])
        if isinstance(d, dict)
    }
    for disc in build.get('discs', []):
        source = raw_discs.get((disc['position'], disc['id']), {})
        for field in ('main_properties', 'properties'):
            items = source.get(field)
            properties = {
                p.get('property_id'): p for p in (items if isinstance(items, list) else []) if isinstance(p, dict)
            }
            for stat in disc[field]:
                prop = properties.get(stat['type'], {})
                # Never attach metadata to a different observation or value.
                if prop.get('base') != stat['value']:
                    continue
                if field == 'main_properties' and isinstance(recommended, list):
                    # HoYoLAB marks every main-property valid flag false in this
                    # endpoint. Match the explicit stat list, not the substat flag.
                    stat['recommended'] = stat['type'] in seen
                elif field == 'properties' and type(prop.get('valid')) is bool:
                    stat['recommended'] = prop['valid']
                if field == 'properties':
                    rolls = count(prop.get('level'), 1, 6)
                    upgrades = count(prop.get('add'), 0, 5)
                    if rolls is not None and upgrades is not None and rolls == upgrades + 1:
                        stat.update(rolls=rolls, upgrades=upgrades)
        complete = bool(disc['properties']) and all(
            'recommended' in s and (not s['recommended'] or 'rolls' in s) for s in disc['properties']
        )
        disc['recommendedRolls'] = (
            sum(s['rolls'] for s in disc['properties'] if s.get('recommended')) if complete else None
        )
        disc['recommendedUpgrades'] = (
            sum(s['upgrades'] for s in disc['properties'] if s.get('recommended')) if complete else None
        )
    if isinstance(recommended, list):
        complete = all(d['recommendedRolls'] is not None for d in build.get('discs', []))
        build['recommendations'] = dict(
            stats=stats,
            rolls=sum(d['recommendedRolls'] for d in build.get('discs', [])) if complete else None,
            upgrades=sum(d['recommendedUpgrades'] for d in build.get('discs', [])) if complete else None,
        )
    return build
