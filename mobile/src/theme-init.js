try {
  const choice = localStorage.getItem('voyra-theme') || 'system'
  const isLight = choice === 'light' || (choice === 'system' && !matchMedia('(prefers-color-scheme: dark)').matches)
  const theme = isLight ? 'light' : 'dark'
  document.documentElement.dataset.theme = theme
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme)
} catch {
  document.documentElement.dataset.theme = 'dark'
}
