import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { ThemeProvider } from '@ui5/webcomponents-react/ThemeProvider'
import '@ui5/webcomponents-react/dist/Assets.js'
import { CsvDataProvider } from './context/CsvDataContext.jsx'
import { HarDataProvider } from './context/HarDataContext.jsx'

// Fonts — self-hosted via fontsource, no external requests.
// Geist (default) and IBM Plex are available; swap the --font-sans var
// in index.css to try a different one.
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import '@fontsource-variable/ibm-plex-sans'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'

import './index.css'
import App from './App.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter>
      <CsvDataProvider>
        <HarDataProvider>
          <ThemeProvider>
            <App />
          </ThemeProvider>
        </HarDataProvider>
      </CsvDataProvider>
    </BrowserRouter>
  </StrictMode>,
)
