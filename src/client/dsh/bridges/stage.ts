import {
  JsonTree,
  MarkdownText,
  type JsonTreeLabels,
  type MarkdownLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement, type ReactNode } from 'react'
import type { SwarmLocaleKey } from '@client/domain/locales'
import type {
  StageCodeRendererInput,
  StageCodeScrollNavigation,
  StageDocumentRenderers,
} from '@client/features/stage/viewers/StageDocumentViewer'

export type { StageCodeScrollNavigation }

export interface DshCodeViewerInput {
  readonly code: string
  readonly path?: string | undefined
  readonly wrap?: boolean | undefined
  readonly partial?: boolean | undefined
  readonly scrollportRef?:
    ((scrollport: HTMLElement | null, navigation?: StageCodeScrollNavigation) => void) | undefined
  readonly onLoadFailure: () => void
}

export interface DshCodeViewerFactoryOptions {
  readonly fallback?: ReactNode | undefined
}

export interface DshStageDocumentRenderersOptions {
  readonly renderFactorySlot?: unknown
}

type FactorySlotCaller = (
  name: string,
  props: DshCodeViewerInput,
  options?: DshCodeViewerFactoryOptions,
) => ReactNode

const CODE_VIEWER_FACTORY = 'code.viewer'
const NOOP = (): void => undefined

function isRenderableComponent(value: unknown): boolean {
  return typeof value === 'function' || (typeof value === 'object' && value !== null)
}

export function createDshStageDocumentRenderers(
  t: Translate<SwarmLocaleKey>,
  options?: DshStageDocumentRenderersOptions,
): StageDocumentRenderers {
  const markdownLabels: MarkdownLabels = {
    code: {
      copyLabel: t('stage.copy'),
      copiedLabel: t('stage.copied'),
      toolbarLabels: {
        codeLabel: t('stage.codeLabel'),
        wrapLabel: t('stage.codeWrap'),
        unwrapLabel: t('stage.codeUnwrap'),
      },
    },
    footnotes: t('stage.footnotes'),
  }
  const jsonLabels: JsonTreeLabels = {
    copyValue: t('stage.jsonCopyValue'),
    copyJson: t('stage.jsonCopyJson'),
    copyPath: t('stage.jsonCopyPath'),
    copyPrettyJson: t('stage.jsonCopyPretty'),
    copyCompactJson: t('stage.jsonCopyCompact'),
    copied: t('stage.copied'),
    copyFailed: t('stage.copyFailed'),
    collapseNode: t('stage.jsonCollapse'),
    expandNode: t('stage.jsonExpand'),
    copyButtonTitle: (action) => action,
  }
  const callFactory =
    typeof options?.renderFactorySlot === 'function'
      ? (options.renderFactorySlot as FactorySlotCaller)
      : null
  const renderCode =
    callFactory !== null
      ? (input: StageCodeRendererInput): ReactNode | null => {
          const onLoadFailure = input.onLoadFailure ?? NOOP
          return (
            callFactory(
              CODE_VIEWER_FACTORY,
              {
                code: input.code,
                path: input.path,
                wrap: input.wrap,
                partial: input.partial,
                scrollportRef: input.scrollportRef,
                onLoadFailure,
              },
              input.fallback !== undefined ? { fallback: input.fallback } : undefined,
            ) ?? null
          )
        }
      : undefined
  return {
    renderMarkdown: isRenderableComponent(MarkdownText)
      ? (text) =>
          createElement(MarkdownText, {
            text,
            streaming: false,
            labels: markdownLabels,
          })
      : undefined,
    renderJson: isRenderableComponent(JsonTree)
      ? (data, label) =>
          createElement(JsonTree, {
            data,
            label,
            copyable: true,
            expandTopLevel: true,
            labels: jsonLabels,
          })
      : undefined,
    renderCode,
  }
}
