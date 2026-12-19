import { useState } from 'react'
import { createStaticBoardSyncState, IDLE_BOARD_SYNC_STATE } from '@client/sync'
import { SwarmBoardTab, SwarmGlyph, SwarmSessionSection, SwarmStatusBar } from '@client/ui'
import { SWARM_SCENARIO_FIXTURES } from '@fixtures/swarm-scenarios'
import css from './BrandPreview.module.css'
import { createClientTranslator } from './locales.ts'

const t = createClientTranslator('en')

export function BrandPreview({ icon }: { readonly icon: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={css['root']}>
      <p className={css['iconRow']}>
        <SwarmGlyph size={14} />
        14 px
        <SwarmGlyph size={16} />
        16 px
        <img src={icon} width={36} height={36} alt="" />
        36 px
      </p>
      <h2>Empty board</h2>
      <SwarmBoardTab syncState={IDLE_BOARD_SYNC_STATE} t={t} />
      <h2>Active</h2>
      <SwarmStatusBar
        snapshot={SWARM_SCENARIO_FIXTURES.stall.snapshot}
        t={t}
        onOpenBoard={() => setOpen((previous) => !previous)}
      />
      {open && (
        <div className={css['expandedBoard']}>
          <SwarmBoardTab
            syncState={createStaticBoardSyncState(SWARM_SCENARIO_FIXTURES.stall)}
            t={t}
          />
        </div>
      )}
      <h2>Finished</h2>
      <SwarmSessionSection snapshot={SWARM_SCENARIO_FIXTURES.default.snapshot} t={t} />
    </div>
  )
}
