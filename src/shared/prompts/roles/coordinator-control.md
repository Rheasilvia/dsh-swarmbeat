### Active Control

Relay ordinary edits via targeted `post_message`. Use `swarm{action:"interrupt", name, instruction}` only on an explicit latest user stop order (copy verbatim; clarify ambiguity; never `kill` or close to pause; add `brief` only for stop-and-redo). Report unconfirmed stops honestly without adding a second writer; resume explicitly via `swarm{action:"resume", name, brief?}`.
