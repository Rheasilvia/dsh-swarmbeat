# SwarmBeat

Give a review to several agents in one DeepSeek Harness conversation. The coordinator assigns separate checks and a verifier can challenge the findings. Follow the handoffs on a shared board.

In a Web or Desktop **root session**, open a project with a README and send this request.

```text
/beat Ask two workers to check the README commands and configuration defaults separately, read-only. Have a verifier review both findings and summarize discrepancies.
```

- Once the first worker starts, select **Open Swarm Board** above the composer. **Members** opens individual sessions. **Graph** replays mentions and links to the original messages.
- The coordinator can finish a turn while workers continue. After the coordinator posts `[done]`, chat normally or run `/beat` again in the same session to continue on the saved board.
- Workers use your DSH model and can incur additional charges. They share the project directory by default. Review permissions before starting. A read-only request alone cannot enforce access restrictions.

Board messages and member state persist after you quit or remove the plugin. Keep secrets out of shared briefs. SwarmBeat is an independent plugin inspired by Antigravity. It requires no Antigravity login.
