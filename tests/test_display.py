import copy
import unittest
from scripts.display import public_agent


def fixture():
    stats = [
        dict(name='ATK', type=12102, value='6%'),
        dict(name='Anomaly Proficiency', type=31203, value='27'),
        dict(name='PEN', type=23203, value='18'),
    ]
    disc = dict(id=10, position=1, properties=stats, main_properties=[dict(name='HP', type=11103, value='2200')])
    raw_disc = dict(
        id=10,
        equipment_type=1,
        main_properties=[dict(property_id=11103, base='2200', valid=True, level=1, add=0)],
        properties=[
            dict(property_id=12102, base='6%', valid=True, level=2, add=1),
            dict(property_id=31203, base='27', valid=True, level=3, add=2),
            dict(property_id=23203, base='18', valid=False, level=2, add=1),
        ],
    )
    return dict(
        build=dict(id=1, discs=[disc]),
        raw=dict(
            equip=[raw_disc],
            equip_plan_info=dict(
                plan_effective_property_list=[dict(id=12102, full_name='Percent ATK', system_id=121)],
                valid_property_cnt=5,
            ),
            private_extra='never send this',
        ),
    )


class DisplayTests(unittest.TestCase):
    def test_hoyolab_rating_projects_known_grades_and_valid_scores_only(self):
        entry = fixture()
        plan = entry['raw']['equip_plan_info']
        plan.update(equip_rating='ER_S', equip_rating_score=70.83)
        self.assertEqual(public_agent(entry)['hoyolabRating'], dict(grade='S', score=70.83))
        for bad in [None, True, float('nan'), float('inf'), -1, '70.83']:
            plan['equip_rating_score'] = bad
            self.assertIsNone(public_agent(entry)['hoyolabRating']['score'])
        for grade in ['ER_Default', 'unknown', None, [], {}]:
            plan.update(equip_rating=grade, equip_rating_score=0)
            self.assertNotIn('hoyolabRating', public_agent(entry))

    def test_malformed_retained_fields_are_ignored_instead_of_failing(self):
        for field, bad in [
            ('equip_plan_info', 'x'),
            ('equip_plan_info', ['ER_S']),
            ('equip_plan_info', 1),
            ('equip', 'x'),
            ('equip', 7),
            ('equip', {'id': 10}),
        ]:
            entry = fixture()
            entry['raw'][field] = bad
            result = public_agent(entry)
            self.assertNotIn('hoyolabRating', result)
            self.assertEqual(result['discs'][0]['properties'][0]['name'], 'ATK')
        for raw in ['x', [], 5]:
            entry = fixture()
            entry['raw'] = raw
            result = public_agent(entry)
            self.assertNotIn('recommendations', result)
            self.assertIsNone(result['discs'][0]['recommendedRolls'])
        entry = fixture()
        entry['raw']['equip'][0]['properties'] = 'x'
        self.assertIsNone(public_agent(entry)['discs'][0]['recommendedRolls'])

    def test_hoyolab_s_plus_grade_is_preserved(self):
        entry = fixture()
        entry['raw']['equip_plan_info'].update(equip_rating='ER_S_Plus', equip_rating_score=81.91)
        self.assertEqual(public_agent(entry)['hoyolabRating'], dict(grade='S+', score=81.91))

    def test_rolls_include_initial_occurrences_but_exclude_main_stats(self):
        entry = fixture()
        before = copy.deepcopy(entry)
        result = public_agent(entry)
        self.assertEqual(result['recommendations']['rolls'], 5)
        self.assertEqual(result['recommendations']['upgrades'], 3)
        disc = result['discs'][0]
        self.assertEqual(disc['recommendedRolls'], 5)
        self.assertFalse(disc['main_properties'][0]['recommended'])
        self.assertNotIn('rolls', disc['main_properties'][0])
        self.assertEqual(disc['properties'][1]['upgrades'], 2)
        self.assertEqual(entry, before)
        self.assertNotIn('private_extra', result)
        self.assertNotIn('raw', result)

    def test_legacy_imports_keep_missing_counts_distinct_from_zero(self):
        entry = fixture()
        entry.pop('raw')
        result = public_agent(entry)
        self.assertNotIn('recommendations', result)
        self.assertIsNone(result['discs'][0]['recommendedRolls'])
        self.assertNotIn('upgrades', result['discs'][0]['properties'][0])

    def test_no_recommended_hits_is_a_known_zero(self):
        entry = fixture()
        for stat in entry['raw']['equip'][0]['properties']:
            stat['valid'] = False
        result = public_agent(entry)
        self.assertEqual(result['recommendations']['rolls'], 0)

    def test_bad_roll_metadata_is_not_invented_or_silently_counted(self):
        for bad in [True, -1, 99, '2', None]:
            entry = fixture()
            entry['raw']['equip'][0]['properties'][0]['level'] = bad
            result = public_agent(entry)
            self.assertIsNone(result['recommendations']['rolls'])
            self.assertNotIn('rolls', result['discs'][0]['properties'][0])

    def test_matching_uses_slot_and_id_and_checks_stat_value(self):
        for key, value in [('equipment_type', 2), ('id', 20)]:
            entry = fixture()
            entry['raw']['equip'][0][key] = value
            self.assertIsNone(public_agent(entry)['discs'][0]['recommendedRolls'])
        entry = fixture()
        entry['raw']['equip'][0]['properties'][0]['base'] = '9%'
        self.assertNotIn('recommended', public_agent(entry)['discs'][0]['properties'][0])

    def test_partial_counts_make_agent_total_unavailable(self):
        entry = fixture()
        other = copy.deepcopy(entry['build']['discs'][0])
        other['position'] = 2
        entry['build']['discs'].append(other)
        result = public_agent(entry)
        self.assertEqual(result['discs'][0]['recommendedRolls'], 5)
        self.assertIsNone(result['recommendations']['rolls'])

    def test_main_stat_highlights_match_exact_recommendation_ids(self):
        entry = fixture()
        entry['build']['discs'][0]['main_properties'][0] = dict(type=12102, name='ATK', value='30%')
        entry['raw']['equip'][0]['main_properties'][0] = dict(property_id=12102, base='30%', valid=False)
        self.assertTrue(public_agent(entry)['discs'][0]['main_properties'][0]['recommended'])
        entry['build']['discs'][0]['main_properties'][0]['type'] = 12103
        entry['raw']['equip'][0]['main_properties'][0]['property_id'] = 12103
        self.assertFalse(public_agent(entry)['discs'][0]['main_properties'][0]['recommended'])
