import { useState } from 'react'
import { useIsAdmin } from '../catalog/api'
import { ErrorState, LoadingState } from '../components/StateViews'
import { useReference } from '../reference/api'
import { CompositionPanel } from '../reference/CompositionPanel'
import { GROUPS, TABLES } from '../reference/config'
import { MeasurementsGrid } from '../reference/MeasurementsGrid'
import { ResourceEditor } from '../reference/ResourceEditor'
import { InfoTip } from '../components/InfoTip'

const EXTRA: Record<string, string> = { measurements: 'Measurements', composition: 'Composition' }
/** an extra screen sits right after the list it belongs to */
const AFTER: Record<string, string> = { composition: 'fabrics', measurements: 'measurement_types' }

export function ReferenceDataPage() {
  const q = useReference()
  const isAdmin = useIsAdmin()
  const [group, setGroup] = useState<(typeof GROUPS)[number]>('Catalogue')
  const [tableId, setTableId] = useState<string>('products')
  const tabs = [...GROUPS]
  const inGroup = TABLES.filter((t) => t.group === group)
  const activeId = inGroup.some((t) => t.id === tableId) || tableId in EXTRA ? tableId : inGroup[0]?.id ?? ''
  const subtabs = inGroup.flatMap((t) => [{ id: t.id, label: t.title },
    ...Object.entries(AFTER).filter(([, after]) => after === t.id).map(([id]) => ({ id, label: EXTRA[id]! }))])

  return (
    <>
      <div className="page-head"><h1>Reference data <InfoTip label="About reference data">Every option and price used on orders is managed here. {isAdmin ? 'Deactivate an entry instead of deleting it: past orders keep working.' : 'You can view everything; only an admin can change it.'}</InfoTip></h1></div>
      {q.isPending ? <LoadingState label="Loading reference data…" />
        : q.isError ? <ErrorState message={(q.error as Error).message} onRetry={() => void q.refetch()} />
        : (
          <>
            <nav aria-label="Reference data groups"><ul className="tabs">
              {tabs.map((g) => <li key={g}><button type="button" className="btn" aria-pressed={group === g} onClick={() => { setGroup(g); setTableId('') }}>{g}</button></li>)}
            </ul></nav>
            {subtabs.length > 1 && (
              <nav aria-label={`${group} lists`}><ul className="tabs">
                {subtabs.map((s) => <li key={s.id}><button type="button" className="btn" aria-pressed={activeId === s.id} onClick={() => setTableId(s.id)}>{s.label}</button></li>)}
              </ul></nav>
            )}
            {activeId === 'composition' && <CompositionPanel data={q.data} isAdmin={isAdmin} />}
            {activeId === 'measurements' && <MeasurementsGrid data={q.data} isAdmin={isAdmin} />}
            {TABLES.filter((t) => t.id === activeId).map((t) => <ResourceEditor key={t.id} cfg={t} data={q.data} isAdmin={isAdmin} />)}
          </>
        )}
    </>
  )
}
