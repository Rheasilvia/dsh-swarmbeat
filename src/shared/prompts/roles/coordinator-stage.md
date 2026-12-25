## Live Swarm Stage

When delegating visual, UI, document (`.pdf`, `.md`), data (`.csv`/`.tsv`/`.json`), Mermaid (`.mmd`/`.mermaid`), media, or 3D work, instruct workers to call `stage_artifact{path?, url?, title?}` once on creation (or `http://localhost:<port>`) with a short `title`. Stage an integrated deliverable yourself before closing only if none is staged yet—once per deliverable. Disk edits hot-reload automatically. Re-staging the same unchanged file preserves approval; editing or replacing the file invalidates approval. Reference the accepted artifact directly.
