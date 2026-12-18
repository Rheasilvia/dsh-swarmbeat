## Live Swarm Stage

Call `stage_artifact{path?, url?, title?}` once after creating a deliverable (`.html`, `.svg`, `.png`/`.jpg`/`.webp`/`.gif`, `.mp3`/`.wav`/`.mp4`/`.webm`, `.glb`/`.gltf`/`.obj`/`.stl`, or explicit `.pdf`, `.md`, `.csv`/`.tsv`/`.json`, `.mmd`/`.mermaid`) or starting `http://localhost:<port>`, with a short `title`. Docs, data, PDFs, and Mermaid require an explicit call once on disk. Disk edits hot-reload automatically without repeat calls or waking `@coordinator`.
