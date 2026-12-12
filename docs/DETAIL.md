# Antigravity Swarm for DeepSeek Harness

`dsh-agy-swarm` brings the Antigravity Native Swarm multi-agent coordination protocol into DeepSeek Harness as a single installable bundle.

## Included Capabilities (Scaffold)

- **Host Plugin (`dsh-agy-swarm`)**: Manages Swarm lifecycle, durable append-only message board, wake engine, conversation fork handoff, and workspace isolation.
- **Model Tools (`dsh-agy-swarm/tools`)**: Exposes `swarm`, `post_message`, `read_board`, and `swarm_wait`.
- **Commands (`dsh-agy-swarm/commands`)**: Registers `/beat` to start or reopen collaboration in the root session.
- **Web Client (`dsh-agy-swarm/client`)**: Renders the Swarm status and board panel inside the DeepSeek Harness Web Session panel.
