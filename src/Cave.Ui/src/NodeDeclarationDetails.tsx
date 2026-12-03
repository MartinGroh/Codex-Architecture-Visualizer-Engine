import type { ArchitectureNode } from './types'

const visibleDeclarationCount = 3

export function NodeDeclarationDetails({ node }: { node: ArchitectureNode }) {
  const qualifiedName = node.qualifiedName?.trim()
  const declarations = [...new Set(node.sourceLocations.map(({ filePath, startLine }) => `${filePath}:${startLine}`))]
  const remaining = declarations.length - visibleDeclarationCount

  return <>
    {qualifiedName && qualifiedName !== node.name && <p className="detail-qualified-name"><code>{qualifiedName}</code></p>}
    {declarations.length > 0 && <section className="detail-declarations" aria-label="Source declarations">
      <h3>{declarations.length === 1 ? 'Declaration' : 'Declarations'}</h3>
      <ul>{declarations.slice(0, visibleDeclarationCount).map((location) => <li key={location}><code>{location}</code></li>)}</ul>
      {remaining > 0 && <details>
        <summary>{remaining} more {remaining === 1 ? 'declaration' : 'declarations'}</summary>
        <ul tabIndex={0} aria-label="Additional declarations">
          {declarations.slice(visibleDeclarationCount).map((location) => <li key={location}><code>{location}</code></li>)}
        </ul>
      </details>}
    </section>}
  </>
}
