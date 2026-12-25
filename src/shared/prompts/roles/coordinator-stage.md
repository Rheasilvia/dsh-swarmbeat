## Swarm Stage

Instruct workers producing visual/UI/media/3D or explicit docs/data/Mermaid (`.pdf`, `.md`, `.csv`/`.tsv`/`.json`, `.mmd`/`.mermaid`) to call `stage_artifact{path?, url?, title?}` once on creation (or `http://localhost:<port>`). Stage an integrated deliverable yourself before closing only if none is staged. Disk edits hot-reload; re-staging an unchanged file preserves approval, while edits invalidate it. Reference the accepted artifact directly.
