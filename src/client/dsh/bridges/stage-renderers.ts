import {
  JsonTree,
  MarkdownText,
  type JsonTreeLabels,
  type MarkdownLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '@deepseek-ai/dsh-client-ui-slots/client'
import { createElement } from 'react'
import type { SwarmLocaleKey } from '@client/domain/locales'
import type { StageDocumentRenderers } from '@client/features/stage/viewers/StageDocumentViewer'

function isRenderableComponent(value: unknown): boolean {
  return typeof value === 'function' || (typeof value === 'object' && value !== null)
}

export function createDshStageDocumentRenderers(
  t: Translate<SwarmLocaleKey>,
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
  }
}
