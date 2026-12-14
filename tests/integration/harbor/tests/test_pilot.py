from collections import Counter, defaultdict
from pathlib import Path

from runner.plan import fixture_digest, freeze_plan


ROOT = Path(__file__).resolve().parents[1]


def test_development_pilot_is_paired_and_pinned():
    plan = freeze_plan(ROOT / 'experiments/pilot.yaml')
    assert plan['budget']['total_usd'] == 15
    assert plan['timeouts']['trial_seconds'] == 300
    assert len(plan['trials']) == 36
    order = defaultdict(list)
    for row in plan['trials']:
        order[row['block']].append(row['prompt'])
    assert len(order) == 18
    assert Counter(map(tuple, order.values())) == {
        ('shipped', 'handoff'): 9,
        ('handoff', 'shipped'): 9,
    }
    for case in plan['suite']['tasks']:
        path = ROOT.parents[1] / 'fixtures/harbor/tasks/dev' / case['category'] / case['id']
        assert fixture_digest(path) == case['sha256']
    assert {row['config'] for row in plan['trials']} == {'standard'}
    assert len({row['build'] for row in plan['trials']}) == 1
    assert plan['permission_mode'] == 'danger-full-access'
    assert plan['transport'] == 'assembly+provider'
    assert plan['variants']['prompt']['shipped'] == {'edits': [], 'tools': []}
