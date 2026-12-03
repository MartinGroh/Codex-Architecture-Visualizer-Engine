/** Explains why an exact detail link cannot currently resolve. */
export function UnavailableDetail({ kind, pending, onClear }: {
  kind: 'agent' | 'chat'
  pending: boolean
  onClear?: () => void
}) {
  return <div className="dashboard-empty machine-activity-empty" role="status">
    <strong>{pending ? `Finding the linked ${kind}…` : `This ${kind} is no longer available in CAVE.`}</strong>
    {!pending && onClear && <button type="button" onClick={onClear}>Clear selection</button>}
  </div>
}
