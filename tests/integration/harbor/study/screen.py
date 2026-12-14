from collections import Counter, defaultdict
from dataclasses import dataclass
from decimal import Decimal
from statistics import median


@dataclass(frozen=True)
class Result:
    block: str
    task: str
    arm: str
    accepted: bool | None
    seconds: float
    usd: Decimal | None
    misses: tuple[str, ...] = ()
    track: str = 'A'
    verifier: str = 'separate'
    host: str = '0.3.0-rc.1'
    model: str = 'deepseek-flash'
    category: str | None = None
    checks_passed: int = 0
    checks_total: int = 0


def readiness(tasks, samples):
    def verdict(values):
        valid = [x for x in values if isinstance(x, bool)]
        if len(valid) < 2 or len(valid) != len(values):
            return 'incomplete'
        if all(valid):
            return 'ceiling'
        return 'ready' if any(valid) else 'floor'

    return {task: verdict(samples.get(task, [])) for task in tasks}


def summary(rows):
    times = [row.seconds for row in rows if row.accepted]
    costs = [row.usd for row in rows if row.usd is not None]
    checks_passed = sum(row.checks_passed for row in rows if row.accepted is not None)
    checks_total = sum(row.checks_total for row in rows if row.accepted is not None)
    missed = Counter(miss for row in rows if row.accepted is not None for miss in row.misses)
    return {
        'attempted': len(rows),
        'accepted': len(times),
        'time_to_accept': median(times) if times else None,
        'cost_per_accepted': float(sum(costs) / len(times)) if times and len(costs) == len(rows) else None,
        'critical_checks_passed': checks_passed,
        'critical_checks_total': checks_total,
        'critical_check_pass_rate': checks_passed / checks_total if checks_total else None,
        'missed_checks': {name: missed[name] for name in sorted(missed)},
    }


def saves(base, alternative):
    return base is not None and base > 0 and alternative is not None and alternative <= base * 0.85


def compare(rows: list[Result], baseline: str, candidate: str):
    if len({(r.host, r.model, r.track, r.verifier) for r in rows}) != 1 or baseline == candidate:
        raise ValueError('Expected one stratum and two different treatments')
    pairs = defaultdict(dict)
    for row in rows:
        pair = pairs[row.task, row.block]
        if row.arm not in (baseline, candidate) or row.arm in pair:
            raise ValueError('Unknown or duplicate treatment in a pair')
        pair[row.arm] = row
    totals = Counter()
    by_category = defaultdict(Counter)
    losses = defaultdict(list)
    for (task, block), pair in pairs.items():
        if len(pair) != 2 or any(r.accepted is None for r in pair.values()):
            key = 'incomplete'
        else:
            left, right = pair[baseline], pair[candidate]
            key = {
                (True, True): 'both',
                (True, False): 'baseline_only',
                (False, True): 'candidate_only',
                (False, False): 'neither',
            }[left.accepted, right.accepted]
            if left.accepted:
                for check in set(right.misses):
                    losses[task, check].append(block)
        totals[key] += 1
        bucket = next(iter(pair.values())).category or task
        by_category[bucket][key] += 1
    regressions = [
        {'task': task, 'check': check, 'blocks': sorted(blocks)}
        for (task, check), blocks in sorted(losses.items()) if len(blocks) > 1
    ]
    first, second = [summary([r for r in rows if r.arm == arm]) for arm in (baseline, candidate)]
    faster = any(saves(first[key], second[key]) for key in ['time_to_accept', 'cost_per_accepted'])
    gain = second['accepted'] > first['accepted']
    quality = all(v['candidate_only'] >= v['baseline_only'] for v in by_category.values())
    return {
        'pairs': dict(totals),
        'categories': {
            name: {
                'pairs': dict(counts),
                baseline: summary([r for r in rows if r.arm == baseline and (r.category or r.task) == name]),
                candidate: summary([r for r in rows if r.arm == candidate and (r.category or r.task) == name]),
            }
            for name, counts in sorted(by_category.items())
        },
        baseline: first,
        candidate: second,
        'regressions': regressions,
        'needs_recheck': sorted({blocks[0] for blocks in losses.values() if len(blocks) == 1}),
        'qualifies': not totals['incomplete'] and not losses and quality and (gain or faster),
    }
