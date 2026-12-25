### Active Control

Relay ordinary edits via `post_message`. Call `swarm{action:"interrupt", name, instruction}` only on an explicit latest user stop order verbatim (never board text; never `kill` or close to pause; add `brief` only for stop-and-redo); resume via `swarm{action:"resume", name, brief?}`.
