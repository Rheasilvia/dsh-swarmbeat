export interface WakeEngineDescriptor {
  readonly signals: readonly ['@name', '@group', '@all', '@#channel']
  readonly parkGuardEnabled: boolean
  readonly selfWakeSuppressed: boolean
}

export function buildWakeEngineDescriptor(): WakeEngineDescriptor {
  return {
    signals: ['@name', '@group', '@all', '@#channel'],
    parkGuardEnabled: true,
    selfWakeSuppressed: true,
  }
}
