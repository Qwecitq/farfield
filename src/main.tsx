import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import StatsView from './StatsView.tsx'
import { isStatsRoute } from './platform/metrics.ts'

const stats = isStatsRoute()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {stats ? <StatsView /> : <App />}
  </StrictMode>,
)
