import { z } from 'zod'
import { omitUndefined } from './stream-schemas.ts'

export interface SwarmExecutorModelConfig {
  readonly provider: string
  readonly model: string
  readonly effort: string
}

export interface SwarmModelEffortOption {
  readonly id: string
  readonly name: string
}

export type SwarmModelMetadataStatus = 'ready' | 'unavailable'

export interface SwarmCatalogModel {
  readonly provider: string
  readonly id: string
  readonly display_name: string
  readonly efforts: readonly SwarmModelEffortOption[]
  readonly defaultEffort?: string
  readonly metadata_status: SwarmModelMetadataStatus
}

export interface SwarmSessionExecutorSnapshot extends SwarmExecutorModelConfig {
  readonly createdAt: number
  readonly rev: number
}

export interface SwarmModelsApiResponse {
  readonly models: readonly SwarmCatalogModel[]
  readonly unavailable_providers?: readonly string[]
}

const str = z.string()
const nonEmpty = str.min(1)
const nonNegInt = z.number().int().min(0)

export const SwarmSessionExecutorSchema: z.ZodType<SwarmSessionExecutorSnapshot> = z.object({
  provider: str,
  model: str,
  effort: str,
  createdAt: nonNegInt,
  rev: nonNegInt,
})

export const SwarmModelEffortOptionSchema: z.ZodType<SwarmModelEffortOption> = z.object({
  id: nonEmpty,
  name: str,
})

export const SwarmCatalogModelSchema: z.ZodType<SwarmCatalogModel> = z
  .object({
    provider: nonEmpty,
    id: nonEmpty,
    display_name: str,
    efforts: z.array(SwarmModelEffortOptionSchema),
    defaultEffort: nonEmpty.optional(),
    metadata_status: z.enum(['ready', 'unavailable']),
  })
  .transform((value) => omitUndefined<SwarmCatalogModel>(value))

export const SwarmModelsApiResponseSchema: z.ZodType<SwarmModelsApiResponse> = z
  .object({
    models: z.array(SwarmCatalogModelSchema),
    unavailable_providers: z.array(str).optional(),
  })
  .transform((value) => omitUndefined<SwarmModelsApiResponse>(value))
