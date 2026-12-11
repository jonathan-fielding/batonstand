import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { keepPageStill } from './scroll.ts'
import { startTheme } from './themes.ts'
import './styles.css'

const root = document.getElementById('root')
if (!root) throw new Error('Missing #root element')

startTheme()
keepPageStill()

const queryClient = new QueryClient({
  // The backend is local: there's no network to retry or to refetch on reconnect for.
  defaultOptions: { queries: { retry: 1, refetchOnReconnect: false } },
})

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
)
