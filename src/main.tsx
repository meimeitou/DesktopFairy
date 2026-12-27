import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './theme.css'
import App from './App.tsx'
import { observeReactMeasures } from './shared/reactMeasures'

if (import.meta.env.DEV) {
  const disconnect = observeReactMeasures()
  import.meta.hot?.dispose(disconnect)
}

document.documentElement.classList.add('dark')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
