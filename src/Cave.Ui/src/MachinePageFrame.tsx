import { useEffect, useState, type MouseEventHandler, type ReactNode } from 'react'
import { Moon, Settings, Sun } from 'lucide-react'
import { CaveLogoMark } from './CaveLogoMark'
import { HostCpu } from './HostCpu'
import { InfoPanel } from './InfoPanel'
import { UsageSpotlight } from './UsageSpotlight'
import { useCaveInfo } from './useCaveInfo'
import {
  caveThemeOptions,
  readTheme,
  readThemePreference,
  subscribeTheme,
  themeColorScheme,
  themeLabel,
  writeThemePreference,
  type ThemePreference,
} from './theme'

interface MachinePageFrameProps {
  className: string
  children: ReactNode
  navigation?: ReactNode
  fullViewLink?: { href: string; onClick: MouseEventHandler<HTMLAnchorElement> }
}

/** Owns the shared machine-page brand and browser theme presentation. */
export function MachinePageFrame({ className, children, navigation, fullViewLink }: MachinePageFrameProps) {
  const compact = fullViewLink !== undefined
  const [themePreference, setThemePreference] = useState<ThemePreference>(readThemePreference)
  const [themeState, setThemeState] = useState(() => readTheme(themePreference))
  const { info, infoError } = useCaveInfo(!compact)
  const [infoOpen, setInfoOpen] = useState(false)
  const automaticTheme = readTheme('auto')

  useEffect(() => {
    writeThemePreference(themePreference)
    setThemeState(readTheme(themePreference))
    return subscribeTheme(setThemeState, themePreference)
  }, [themePreference])

  return (
    <main className={className} data-theme={themeState.theme}>
      <header className="dashboard-topbar">
        <a className="dashboard-brand" href="/" aria-label="Open CAVE workspace overview">
          <span className="brand-glyph"><CaveLogoMark size={24} /></span>
          <span><strong>CAVE</strong>{!compact && <small>Machine workspace map</small>}</span>
        </a>
        {navigation}
        {fullViewLink ? <a className="agent-follow-full" {...fullViewLink}>Full view</a> : <div className="dashboard-topbar__actions">
          <UsageSpotlight info={info} error={infoError} onOpen={() => setInfoOpen(true)} />
          <HostCpu />
          <a
            className={`dashboard-settings-link ${window.location.pathname.startsWith('/settings') ? 'is-active' : ''}`}
            href="/settings/service-probes"
            aria-label="Open machine settings"
            aria-current={window.location.pathname.startsWith('/settings') ? 'page' : undefined}
          >
            <Settings size={16} /> <span>Settings</span>
          </a>
          <label className="theme-control" title="Auto follows the system color scheme in a browser.">
            {themeColorScheme(themeState.theme) === 'dark' ? <Moon size={14} /> : <Sun size={14} />}
            <select
              aria-label={`Color theme. Currently ${themeState.source} ${themeLabel(themeState.theme)}.`}
              value={themePreference}
              onChange={(event) => setThemePreference(event.target.value as ThemePreference)}
            >
              <option value="auto">Auto · {themeLabel(automaticTheme.theme)}</option>
              {caveThemeOptions.map((theme) => (
                <option key={theme.id} value={theme.id}>{theme.label}</option>
              ))}
            </select>
          </label>
        </div>}
      </header>
      {children}
      {!compact && infoOpen && <InfoPanel info={info} error={infoError} onClose={() => setInfoOpen(false)} />}
    </main>
  )
}
