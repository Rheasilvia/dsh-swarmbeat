import { z } from 'zod'
import { matchGroupMembers } from './mentions.ts'

const memberName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,23}$/)
const selector = z.string().regex(/^(?:@#?|group:)[a-z0-9][a-z0-9_-]{0,23}$/)

type RouteTargetShape = {
  member: z.ZodString
  authority: z.ZodEnum<{
    notify: 'notify'
    coordinator: 'coordinator'
    collaborator: 'collaborator'
    review: 'review'
    monitor: 'monitor'
  }>
  assignment_version: z.ZodOptional<z.ZodNumber>
  via_channel: z.ZodOptional<z.ZodLiteral<true>>
  suppressed: z.ZodOptional<
    z.ZodEnum<{
      broadcast: 'broadcast'
      no_current_collaboration: 'no_current_collaboration'
      killed: 'killed'
      retired: 'retired'
      manual_pause: 'manual_pause'
      finished: 'finished'
    }>
  >
}

export const PostRouteSchema = z
  .strictObject({
    selectors: z.array(selector).readonly(),
    targets: z
      .array(
        z
          .strictObject<RouteTargetShape>({
            member: memberName,
            authority: z.enum(['notify', 'coordinator', 'collaborator', 'review', 'monitor']),
            assignment_version: z.number().int().positive().optional(),
            via_channel: z.literal(true).optional(),
            suppressed: z
              .enum([
                'broadcast',
                'no_current_collaboration',
                'killed',
                'retired',
                'manual_pause',
                'finished',
              ])
              .optional(),
          })
          .readonly(),
      )
      .readonly(),
  })
  .refine(({ selectors, targets }) => {
    if (
      new Set(selectors).size !== selectors.length ||
      new Set(targets.map((t) => t.member)).size !== targets.length
    )
      return false
    if (!selectors.length && targets.length) return false
    return targets.every((target) => {
      if ((target.authority === 'review') !== (target.assignment_version !== undefined))
        return false
      if (target.via_channel)
        return target.authority === 'notify' && selectors.some((s) => s.startsWith('@#'))
      if (target.authority === 'notify')
        return selectors.some(
          (s) =>
            s === '@all' ||
            s === '@' + target.member ||
            (s.startsWith('group:') && matchGroupMembers(s.slice(6), [target.member]).length === 1),
        )
      return (
        selectors.includes('@' + target.member) &&
        (target.authority === 'coordinator' || selectors.length === 1)
      )
    })
  })
  .readonly()

export type PostRoute = z.infer<typeof PostRouteSchema>
export type RouteTarget = PostRoute['targets'][number]

export function normalizedSelectors(to: readonly string[]): string[] {
  return [...new Set(to.map((value) => value.trim().toLowerCase()))].sort()
}
