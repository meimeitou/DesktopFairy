import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './theme.css'
import { getSettingsSnapshot, subscribeSettings } from './shared/settingsStore'
import App from './App.tsx'
import { observeReactMeasures } from './shared/reactMeasures'

if (import.meta.env.DEV) {
  const disconnect = observeReactMeasures()
  import.meta.hot?.dispose(disconnect)
}

const applyTheme = () => {
  document.documentElement.classList.toggle('dark', getSettingsSnapshot().uiTheme === 'dark')
}
applyTheme()
const unsubscribeTheme = subscribeSettings(applyTheme)
import.meta.hot?.dispose(unsubscribeTheme)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
