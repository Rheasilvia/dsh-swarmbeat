import traces from './traces.json' with { type: 'json' }

type Row = {
  index: number
  batch: string
  revision: number
  state: string
  gross: number
  refund: number
}

type Charge = (gross: number, refund: number) => number

export function close() {
  const winners = new Map<string, Row>()
  for (const [index, [batch, id, revision, state, gross, refund]] of traces.entries()) {
    if (
      typeof batch !== 'string' ||
      typeof id !== 'number' ||
      typeof revision !== 'number' ||
      typeof state !== 'string' ||
      typeof gross !== 'number' ||
      typeof refund !== 'number'
    )
      throw new TypeError('Invalid trace')
    const key = JSON.stringify([batch, id])
    if ((winners.get(key)?.revision ?? -1) <= revision) {
      winners.set(key, { batch, index, revision, state, gross, refund })
    }
  }
  const posted = [...winners.values()].filter((row) => row.state === 'posted')
  return Map.groupBy(
    posted.sort((a, b) => a.index - b.index),
    (row) => row.batch,
  )
}

export function replay(online: Charge, bulk: Charge) {
  for (const [batch, rows] of close()) {
    const left = rows.reduce((sum, row) => sum + online(row.gross, row.refund), 0)
    const gross = rows.reduce((sum, row) => sum + row.gross, 0)
    const refund = rows.reduce((sum, row) => sum + row.refund, 0)
    const right = bulk(gross, refund)
    console.log(JSON.stringify({ batch, left, right }))
  }
}
