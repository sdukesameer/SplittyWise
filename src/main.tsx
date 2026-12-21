import './lib/legacy-links' // first: it reads the URL before anything else can change it
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './index.css'
import { App } from './App'
import { AuthProvider } from './lib/auth'
import { initPwa } from './lib/pwa'
import { applyTheme } from './lib/theme'
import { readDevicePref } from './lib/settings'

applyTheme(readDevicePref('theme', 'system'))
initPwa()

const queryClient = new QueryClient({
  defaultOptions: {
    // 'always': by default queries wait for a connection, but the ledger has
    // its own answer to being offline (the last good copy plus the outbox).
    queries: { retry: 1, refetchOnWindowFocus: true, staleTime: 30_000, networkMode: 'always' },
    mutations: { networkMode: 'always' },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <App />
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
