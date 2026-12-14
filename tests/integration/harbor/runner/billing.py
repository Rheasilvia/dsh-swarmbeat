import sqlite3
from contextlib import closing
from decimal import ROUND_CEILING, Decimal
from uuid import uuid4

NANO = 1_000_000_000


def ceiling(amount):
    return int(amount.to_integral_value(rounding=ROUND_CEILING))


class Ledger:
    def __init__(self, path, plan, row, max_usd):
        self.path = path
        self.key = row["key"]
        self.plan_id = plan["plan_id"]
        self.attempt_id = uuid4().hex
        prices = plan["pricing"]
        self.rates = {
            key: Decimal(str(value)) * 1000
            for key, value in prices["usd_per_million"].items()
        }
        self.context = prices["context_tokens"]
        self.max_tokens = plan["sampling"]["max_tokens"]
        self.reserve_nano = ceiling(
            max(self.rates["cache_hit"], self.rates["cache_miss"]) * self.context
            + self.rates["completion"] * self.max_tokens
        )
        self.trial_limit = int(Decimal(str(plan["budget"]["trial_usd"])) * NANO)
        self.plan_limit = int(Decimal(str(plan["budget"]["total_usd"])) * NANO)
        self.limit = (
            self.plan_limit if max_usd is None else int(Decimal(str(max_usd)) * NANO)
        )
        if self.limit <= 0:
            raise ValueError("Invalid ledger budget")
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with closing(sqlite3.connect(path)) as db, db:
            db.execute(
                "CREATE TABLE IF NOT EXISTS budget (id INTEGER PRIMARY KEY, cap INTEGER)"
            )
            db.execute("""CREATE TABLE IF NOT EXISTS calls (
                id INTEGER PRIMARY KEY, plan TEXT, cell TEXT, attempt TEXT,
                reserved INTEGER, charged INTEGER)""")
            db.execute("INSERT OR IGNORE INTO budget VALUES(1, ?)", (self.limit,))

    def reserve(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            (limit,) = db.execute("SELECT cap FROM budget WHERE id=1").fetchone()
            for cap, where, args in (
                (min(limit, self.limit), "", ()),
                (self.plan_limit, " WHERE plan=?", (self.plan_id,)),
                (self.trial_limit, " WHERE attempt=?", (self.attempt_id,)),
            ):
                (used,) = db.execute(
                    "SELECT SUM(COALESCE(charged, reserved)) FROM calls" + where, args
                ).fetchone()
                if (used or 0) + self.reserve_nano > cap:
                    return None
            return db.execute(
                "INSERT INTO calls(plan,cell,attempt,reserved) VALUES(?,?,?,?)",
                (self.plan_id, self.key, self.attempt_id, self.reserve_nano),
            ).lastrowid

    def reconcile(self, call, usage):
        keys = (
            "prompt_cache_hit_tokens",
            "prompt_cache_miss_tokens",
            "completion_tokens",
            "prompt_tokens",
        )
        if not isinstance(usage, dict) or not all(
            type(usage.get(k)) is int and usage[k] >= 0 for k in keys
        ):
            raise ValueError("Missing usage")
        hit, miss, completion, prompt = (usage[k] for k in keys)
        if (
            hit + miss != prompt
            or prompt > self.context
            or completion > self.max_tokens
            or usage.get("total_tokens", prompt + completion) != prompt + completion
        ):
            raise ValueError("Inconsistent usage")
        amount = ceiling(
            hit * self.rates["cache_hit"]
            + miss * self.rates["cache_miss"]
            + completion * self.rates["completion"]
        )
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute(
                "UPDATE calls SET charged=? WHERE id=? AND attempt=?",
                (amount, call, self.attempt_id),
            )
        return {
            **{k: usage[k] for k in keys},
            "total_tokens": prompt + completion,
            "nano_usd": amount,
        }
