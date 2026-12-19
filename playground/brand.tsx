import { createRoot } from 'react-dom/client'
import { BrandPreview } from './src/BrandPreview.tsx'
import './src/styles.css'

const dark = new URLSearchParams(location.search).get('theme') === 'dark'
document.documentElement.dataset['theme'] = dark ? 'dark' : 'light'
const logo = dark
  ? new URL('../docs/brand/swarmbeat-dark.svg', import.meta.url)
  : new URL('../docs/brand/swarmbeat-light.svg', import.meta.url)
const icon = new URL('../assets/icon.svg', import.meta.url)
const root = document.getElementById('root')
if (root === null) throw new Error('Missing visual review root')
createRoot(root).render(
  <>
    <h1 className="brandHeading">
      <img src={logo.href} alt="SwarmBeat" width={720} className="brandLogo" />
    </h1>
    <BrandPreview icon={icon.href} />
  </>,
)
