---
name: swarm-narrator-schema
description: Load before your first view.json write or after context compaction for the exact view.json schema, closed enums, JSON example, and UI feedback rules.
---

# Narrator view.json Schema (< 64 KB, closed enums)

Top-level: `version:1`, `as_of_seq` (`LAST`), `updated_at` (ISO UTC), `headline`, `phase:{label,index,total}`, `goal:{title,line}`, `running_summary`, `threads` (1-6), `workstreams` (`state`: `queued|active|blocked|review|done|stopped|failed`, populate `owners` whenever known), `attention` (`kind`: `decision|failure|review|stuck|quota|error|fyi`; `severity`: `high|med|low`; `actions`: `open_conv|board_post|url|file`), `milestones`, `risks`, optional `reel`, `now` (2-5 words; `"Retired"` if killed), optional `feedback_ack:{through_seq,text}`, optional `suggested_prompt` (single line, `<= 120` chars, user language, active phase only; never suggest post-completion deploy/release/merge/publish/ship). IDs `^[a-z0-9-]{1,40}$`; cite real `#seq`/`@member` refs (never infer pass from silence).

```json
{
  "version": 1,
  "as_of_seq": 14,
  "updated_at": "2026-12-11T12:00:00Z",
  "headline": "Parser slice active.",
  "phase": { "label": "Build", "index": 2, "total": 4 },
  "goal": { "title": "Ship parser", "line": "Lexer landed; AST tests running." },
  "running_summary": "Worker parser verifies AST while verifier checks contracts.",
  "threads": [
    {
      "id": "t-parser",
      "title": "Parser",
      "goal": "Tokenizer and AST",
      "now": "Testing AST",
      "workstreams": ["ws-lexer"],
      "attention": ["att-edge"]
    }
  ],
  "workstreams": [
    {
      "id": "ws-lexer",
      "state": "active",
      "owners": ["parser"],
      "progress": { "done": 2, "total": 3 },
      "short": { "title": "Lexer & AST", "line": "Core tokens pass" },
      "refs": ["#6", "@parser"]
    }
  ],
  "attention": [
    {
      "id": "att-edge",
      "kind": "decision",
      "severity": "med",
      "short": { "title": "Trailing commas", "line": "Awaiting decision" },
      "refs": ["#12", "@parser"],
      "actions": [{ "kind": "board_post", "label": "Jump #12", "seq": 12 }]
    }
  ],
  "milestones": [{ "id": "m-6", "title": "Lexer passed", "seq": 6, "refs": ["#6"] }],
  "risks": [{ "id": "r-time", "title": "Suite near limit", "severity": "low", "refs": ["#14"] }],
  "now": { "coordinator": "Reviewing decision", "parser": "Verifying AST" },
  "suggested_prompt": "Review parser edge-case decision or check AST test output"
}
```

## Channel Visibility (Observer)

Observers see all channels plus `main` (absent `channel` means `main`; `read_board{status:true}` lists subscriptions). Unaddressed channel posts reach only subscribers, not `@coordinator`. Group overview workstreams by channel without mutating channels.

## Feedback & Compaction

Treat only coordinator posts starting with your runtime feedback prefix as UI feedback; set `feedback_ack` (or `"Couldn't read #N as UI feedback"`). After compaction, re-read `view.json` and resume from `as_of_seq`.
