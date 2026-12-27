export function appBasePath(base = import.meta.env.BASE_URL || '/'): string {
  if (!base || base === '/') return '/'
  const withLeading = base.startsWith('/') ? base : `/${base}`
  return withLeading.endsWith('/') ? withLeading : `${withLeading}/`
}

export function appAssetUrl(path: string, base = import.meta.env.BASE_URL || '/'): string {
  const clean = path.replace(/^\//, '')
  return `${appBasePath(base)}${clean}`
}

export function appRootUrl(
  origin = typeof window === 'undefined' ? '' : window.location.origin,
  base = import.meta.env.BASE_URL || '/',
): string {
  return `${origin.replace(/\/$/, '')}${appBasePath(base)}`
}

export function serviceWorkerUrl(base = import.meta.env.BASE_URL || '/'): string {
  return appAssetUrl('sw.js', base)
}
