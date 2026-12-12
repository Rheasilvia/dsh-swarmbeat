# SwarmBeat for DeepSeek Harness

`dsh-swarmbeat` brings the Antigravity Native Swarm multi-agent coordination protocol into DeepSeek Harness as a single installable bundle.

## Included Capabilities

- **Host Plugin (`dsh-swarmbeat`)**: Manages Swarm lifecycle, durable append-only message board, wake engine, conversation fork handoff, and workspace isolation.
- **Model Tools (`dsh-swarmbeat/tools`)**: Exposes `swarm`, `post_message`, `read_board`, and `swarm_wait`.
- **Commands (`dsh-swarmbeat/commands`)**: Exposes `/agy-swarm` for starting and inspecting Swarm sessions.
- **Web Client (`dsh-swarmbeat/client`)**: Renders the Swarm status and board panel inside the DeepSeek Harness Web Session panel.
