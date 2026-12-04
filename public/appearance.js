(() => {
  const storageKey = 'feishu-relay-appearance'
  const root = document.documentElement
  const themeColor = document.querySelector('meta[name="theme-color"]')
  const systemDark = matchMedia('(prefers-color-scheme: dark)')
  const canvas = { forest: { light: '#f4f7f5', dark: '#121815' }, mono: { light: '#f5f5f5', dark: '#141414' } }

  function validate(value) {
    return {
      palette: value?.palette === 'forest' ? 'forest' : 'mono',
      mode: ['light', 'dark'].includes(value?.mode) ? value.mode : 'system',
    }
  }

  let settings = validate(null)
  try {
    settings = validate(JSON.parse(localStorage.getItem(storageKey)))
  } catch {
    // The appearance can still be changed for this page if storage is unavailable.
  }

  function apply() {
    const { palette, mode } = settings
    const effectiveMode = mode === 'system' ? (systemDark.matches ? 'dark' : 'light') : mode
    root.dataset.palette = palette
    root.dataset.mode = effectiveMode
    themeColor.content = canvas[palette][effectiveMode]
  }

  window.relayAppearance = {
    get: () => ({ ...settings }),
    set(value) {
      settings = validate(value)
      apply()
      try {
        localStorage.setItem(storageKey, JSON.stringify(settings))
      } catch {
        // Storage is optional for applying the current selection.
      }
    },
  }
  systemDark.addEventListener('change', apply)
  apply()
})()
