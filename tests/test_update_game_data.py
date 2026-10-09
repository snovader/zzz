"""scripts/update_game_data.py keeps only checked numbers from downloaded store files."""

import unittest

from scripts import update_game_data as generator

FORMATS = {
    '11101': '{0:0}',
    '12101': '{0:0.#}',
    '20101': '{0:0.#%}',
    '20103': '{0:0.#%}',
    '30501': '{0:0.##}',
}
PROPERTIES = {key: {'Name': '', 'Format': value} for key, value in FORMATS.items()}
EQUIPMENTS = {'Items': {}, 'Suits': {'31000': {'SetBonusProps': {'20103': 800}}, '31900': {'SetBonusProps': {}}}}


def avatars(**change):
    agent = dict(
        Name='Avatar_Remielle',
        BaseProps={'11101': 602, '20101': 500, '30501': 120},
        GrowthProps={'11101': 816391},
        PromotionProps=[{'11101': step * 413} for step in range(6)],
        CoreEnhancementProps=[{'12101': step * 25} for step in range(7)],
    )
    agent.update(change)
    return {'1581': agent}


class GameDataTests(unittest.TestCase):
    def test_keeps_stat_numbers_and_derives_display_scales(self):
        data = generator.build(avatars(), EQUIPMENTS, PROPERTIES)
        agent = data['agents']['1581']
        self.assertEqual(set(agent), {'base', 'growth', 'promotion', 'core'})
        self.assertEqual(agent['growth'], {'11101': 816391})
        self.assertEqual(agent['core'][6], {'12101': 150})
        self.assertEqual(data['sets'], {'31000': {'20103': 800}, '31900': {}})
        # Percentages and two-decimal stats are stored x100.
        self.assertEqual(data['scales'], {'11101': 1, '12101': 1, '20101': 100, '20103': 100, '30501': 100})

    def test_rejects_unexpected_shapes_and_values(self):
        bad = [
            avatars(PromotionProps=[{}] * 5),
            avatars(CoreEnhancementProps='none'),
            avatars(BaseProps={'11101': 'many'}),
            avatars(BaseProps={'11101': 1.5}),
            avatars(BaseProps={'11101': True}),
            avatars(GrowthProps={'11101': float('nan')}),
            avatars(BaseProps={'hp': 1}),
            {'01581': avatars()['1581']},
            {},
        ]
        for value in bad:
            with self.subTest(value=str(value)[:60]), self.assertRaises(generator.DataError):
                generator.build(value, EQUIPMENTS, PROPERTIES)
        with self.assertRaises(generator.DataError):
            generator.build(avatars(), {'Suits': {}}, PROPERTIES)
        # A stat without a display format has unknown units.
        with self.assertRaises(generator.DataError):
            generator.build(avatars(), EQUIPMENTS, {k: v for k, v in PROPERTIES.items() if k != '30501'})


if __name__ == '__main__':
    unittest.main()
