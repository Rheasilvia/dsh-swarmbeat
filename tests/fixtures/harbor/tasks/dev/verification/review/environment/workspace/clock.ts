export type MaintenanceWindow = {
  start: number
  end: number
}

export type Policy = {
  name: string
  days: number[]
  start: number
  end: number
  offset: number
  blocked: number[]
  grace: number
  maintenance: MaintenanceWindow[]
  postBlockQuiet: number
}

export function local(policy: Policy, tick: number) {
  const wall = (tick + policy.offset + 10080) % 10080
  return { day: Math.floor(wall / 1440), minute: wall % 1440 }
}
