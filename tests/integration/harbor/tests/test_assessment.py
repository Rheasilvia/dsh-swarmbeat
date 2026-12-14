from study.assessment import assess


def test_simple_direct_completion_requires_an_independent_pass_but_no_worker():
    trial = dict(valid=True, reward=1, driver_exit='stalled_without_done',
                 receipt={'members': ['coordinator']})
    result = assess(trial)
    assert result['task_accepted']
    assert result['passed']
    assert not result['delegated']
    assert not result['finished']
    assert not assess(trial, require_delegation=True)['passed']


def test_explicit_delegation_has_a_distinct_requirement():
    trial = dict(valid=True, reward=1, driver_exit='finished',
                 receipt={'members': ['coordinator', 'editor']})
    assert not assess(trial, require_delegation=True)['passed']
    trial['receipt']['workers'] = [{'name': 'editor', 'role': 'worker'}]
    assert not assess(trial, require_delegation=True)['passed']
    trial['receipt']['activeWorkers'] = ['editor']
    assert assess(trial, require_delegation=True)['passed']
    assert not assess({**trial, 'reward': 0})['passed']
    assert assess({**trial, 'valid': False})['passed'] is None
    assert assess({**trial, 'reward': None})['passed'] is None
    assert assess({**trial, 'driver_exit': 'timeout'})['passed'] is None


def test_auxiliary_agents_do_not_count_as_delegation():
    trial = dict(valid=True, reward=1, driver_exit='finished',
                 receipt={'members': ['coordinator', 'monitor-1', 'narrator-9']})
    assert not assess(trial, require_delegation=True)['passed']


def test_preexisting_roster_is_not_evidence_of_measured_delegation():
    trial = dict(valid=True, reward=1, driver_exit='finished', receipt={
        'members': ['coordinator', 'editor', 'retired'],
        'activeWorkers': [],
    })
    assert not assess(trial)['delegated']
    assert not assess(trial, require_delegation=True)['passed']
    trial['receipt']['activeWorkers'] = ['editor']
    assert not assess(trial, require_delegation=True)['passed']
    trial['receipt']['workers'] = [{'name': 'editor', 'role': 'monitor'}]
    assert not assess(trial, require_delegation=True)['passed']
    trial['receipt']['workers'][0]['role'] = 'verifier'
    assert assess(trial, require_delegation=True)['passed']
