import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import './styles.css'

const rootElement = document.getElementById('root')
if (rootElement === null) {
  throw new Error('Missing #root element for playground mount')
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
