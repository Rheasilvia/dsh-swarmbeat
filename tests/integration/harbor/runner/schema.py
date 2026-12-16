from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, PositiveFloat, PositiveInt


class Record(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


Identifier = Annotated[str, Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9._-]*$")]
Digest = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]
Model = Literal["deepseek-flash", "deepseek-v4-pro"]
Passage = Annotated[str, Field(min_length=1)]
SUPPORTED_HOSTS = ("0.2.2-rc.5", "0.3.0-rc.1", "0.3.0-rc.2")
ANCHOR_HOSTS = ("0.2.2-rc.5", "0.3.0-rc.2")
Host = Literal["0.2.2-rc.5", "0.3.0-rc.1", "0.3.0-rc.2"]


class Edit(Record):
    before: Passage
    after: Passage


class RoleEdit(Edit):
    role: Literal["coordinator", "worker", "verifier", "monitor", "narrator"]


class ToolEdit(Edit):
    name: Identifier


class Prompt(Record):
    edits: list[RoleEdit] = []
    tools: list[ToolEdit] = []


class Config(Record):
    maxLiveWorkers: int = Field(ge=1, le=32)


class Build(Record):
    revision: str = Field(pattern=r"^[0-9a-f]{40}$")
    archive_sha256: Digest
    patch_sha256: Digest | None = None


class LocalTask(Record):
    id: Identifier
    sha256: Digest
    split: Literal["dev", "held-out"]
    category: Identifier


class LocalSuite(Record):
    track: Literal["A"]
    verifier: Literal["separate"]
    tasks: list[LocalTask] = Field(min_length=1)


class ExternalTask(Record):
    id: Identifier
    sha256: Digest
    base_image_digest: str = Field(pattern=r"^sha256:[0-9a-f]{64}$")


class ExternalSuite(Record):
    track: Literal["B"]
    verifier: Literal["separate", "shared"]
    dataset: str = Field(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9._-]*@[0-9]+(\.[0-9]+)*$")
    tasks: list[ExternalTask] = Field(min_length=1)


class Cell(Record):
    prompt: Identifier
    config: Identifier
    build: Identifier


class Matrix(Record):
    prompt: list[Identifier]
    config: list[Identifier]
    build: list[Identifier]


class Timeouts(Record):
    trial_seconds: PositiveInt = 300
    grace_seconds: PositiveInt = 15


class Resources(Record):
    cpus: PositiveInt = 2
    memory_mb: PositiveInt = 2560


class Budget(Record):
    trial_usd: PositiveFloat = 1.0
    total_usd: PositiveFloat = 1.0


class Sampling(Record):
    max_tokens: PositiveInt
    temperature: float = Field(default=0.0, ge=0, le=2)
    top_p: float = Field(default=1.0, gt=0, le=1)


class Rates(Record):
    cache_hit: PositiveFloat
    cache_miss: PositiveFloat
    completion: PositiveFloat


class Pricing(Record):
    provider: Literal["deepseek"]
    model: Model
    as_of: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    source: Literal["https://api-docs.deepseek.com/quick_start/pricing/"]
    context_tokens: PositiveInt
    usd_per_million: Rates
    off_peak_usd_per_million: Rates | None = None


class Manifest(Record):
    suite: Identifier
    pilot: Identifier | None = None
    host: Host
    permission_mode: Literal["danger-full-access"] = "danger-full-access"
    design: Literal["single", "paired", "factorial"]
    baseline: Cell | None = None
    matrix: Matrix | None = None
    cells: list[Cell] | None = None
    repetitions: PositiveInt = 1
    seed: int = 17
    order: Literal["alternating", "randomized-block"] | None = None
    model: Model = "deepseek-flash"
    thinking: bool = False
    endpoint: Literal["https://api.deepseek.com"] = "https://api.deepseek.com"
    sampling: Sampling
    timeouts: Timeouts = Timeouts()
    resources: Resources = Resources()
    budget: Budget = Budget()
    transport: Literal["assembly", "assembly+provider"] = "assembly"
    pricing: Identifier
