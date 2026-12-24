export const SWARM_DENIED_BUILTIN_TOOLS = [
  'subagent',
  'subagent_fork',
  'send_message',
  'list_agents',
  'interrupt_agent',
  'wait_agent',
  'session_send_message',
  'subagent_list',
  'subagent_message',
  'subagent_interrupt',
  'subagent_wait',
  'team_task_create',
  'team_task_update',
  'team_task_list',
  'team_task_get',
  'team_task_delete',
] as const

export const VERIFIER_WRITE_DENIED_TOOLS = [
  'write',
  'edit',
  'multi_edit',
  'apply_patch',
  'str_replace_editor',
  'enter_worktree',
  'exit_worktree',
] as const

export const VERIFIER_SHELL_DENIED_TOOLS = [
  'cua_run_code',
  'run_code',
  'bash',
  'pwsh',
  'terminal_open',
  'terminal_send',
  'terminal_read',
  'terminal_signal',
  'terminal_close',
  'terminal_list',
] as const

export const MONITOR_DENIED_TOOLS = [
  'write',
  'edit',
  'multi_edit',
  'apply_patch',
  'str_replace_editor',
  'bash',
  'pwsh',
  'schedule_create',
  'schedule_edit',
  'enter_worktree',
  'exit_worktree',
  'terminal_open',
  'terminal_send',
  'terminal_signal',
  'terminal_close',
] as const

export const NARRATOR_EXTRA_DENIED_TOOLS = [
  'bash',
  'pwsh',
  'schedule_create',
  'schedule_edit',
  'enter_worktree',
  'exit_worktree',
  'terminal_open',
  'terminal_send',
  'terminal_signal',
  'terminal_close',
] as const
