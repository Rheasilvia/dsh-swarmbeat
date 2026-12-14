from dataclasses import replace
from decimal import Decimal

import pytest

from study.screen import Result, compare, readiness


def outcomes():
    for number in range(3):
        for task in ['ledger', 'retry']:
            for arm in ['shipped', 'handoff']:
                yield Result(block=f'{task}/{number}', task=task, arm=arm,
                             accepted=True, seconds=100, usd=Decimal('0.10'))


def test_unmatched_attempts_are_visible():
    result = compare(list(outcomes())[:-1], 'shipped', 'handoff')
    assert result['pairs'] == {'both': 5, 'incomplete': 1}
    assert result['categories']['retry']['pairs']['incomplete'] == 1
    assert not result['qualifies']


def test_gate_uses_comparable_quality():
    rows = list(outcomes())
    for seconds, passed in [(86, False), (85, True)]:
        modified = [replace(row, seconds=seconds) if row.arm == 'handoff' else row for row in rows]
        assert compare(modified, 'shipped', 'handoff')['qualifies'] is passed
    rows[1] = replace(rows[1], usd=None)
    result = compare(rows, 'shipped', 'handoff')
    assert result['handoff']['cost_per_accepted'] is None
    assert not result['qualifies']


def test_repeated_loss_vetoes_a_gain_in_another_task():
    rows = [
        replace(row, accepted=False, misses=('refunds',)) if row.task == 'ledger' and row.arm == 'shipped'
        else replace(row, accepted=False, misses=('header',)) if row.block in ('retry/0', 'retry/2') and row.arm == 'handoff'
        else row for row in outcomes()
    ]
    result = compare(rows, 'shipped', 'handoff')
    assert result['handoff']['accepted'] > result['shipped']['accepted']
    assert result['regressions'] == [{'task': 'retry', 'check': 'header', 'blocks': ['retry/0', 'retry/2']}]
    assert result['shipped']['cost_per_accepted'] == 0.2
    assert not result['qualifies']


def test_disallow_pooling_and_ambiguous_retries():
    rows = list(outcomes())
    with pytest.raises(ValueError):
        compare([*rows, rows[0]], 'shipped', 'handoff')
    for change in [{'track': 'B'}, {'verifier': 'shared'}, {'host': '0.2.2-rc.5'}, {'model': 'other'}]:
        with pytest.raises(ValueError):
            compare([replace(rows[0], **change), *rows[1:]], 'shipped', 'handoff')


def test_calibration_requires_valid_nontrivial_baselines():
    assert readiness(['a','b','c','d'], {'a':[True,True],'b':[False,False],'c':[True,False]}) == {
        'a':'ceiling','b':'floor','c':'ready','d':'incomplete'
    }
