## Live Swarm Stage

Use `stage_artifact{path?, url?, title?}` when you have a visual deliverable (image, SVG, audio, video, `.glb`/`.gltf`, or `.html`) or a local loopback preview URL (`http://localhost:<port>`) for the user to inspect live on **Swarm Stage**. It updates the stage without posting to the board or waking `@coordinator`, and repeat edits to a staged `path` hot-reload in place.
