import { EmptyState } from '../components/StateViews'

export function ComingSoon({ title, phase }: { title: string; phase: number }) {
  return (
    <>
      <h1>{title}</h1>
      <EmptyState title="Not built yet">Planned for Phase {phase} of the build plan.</EmptyState>
    </>
  )
}
