import { useEffect } from 'react'
import { logoUrl, useBranding } from './api'

/** The text shown in the browser tab: the title chosen in Settings, else the business name. */
export const tabTitleFor = (b: { tab_title: string | null; business_name: string }): string => b.tab_title?.trim() || b.business_name

const DEFAULT_ICON = '/favicon.svg'

function setIcon(href: string) {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!link) { link = document.createElement('link'); link.rel = 'icon'; document.head.appendChild(link) }
  if (link.getAttribute('href') !== href) link.setAttribute('href', href)
  link.removeAttribute('type')   // the browser sniffs the real type; an old type="image/svg+xml" would otherwise reject the new picture
}

/** Puts the tab title and the favicon from Settings on the page. It renders nothing, and covers the sign-in page too. */
export function BrandingHead() {
  const b = useBranding().data
  const title = b ? tabTitleFor(b) : null
  const icon = b?.favicon_path ?? null
  useEffect(() => { if (title) document.title = title }, [title])
  useEffect(() => {
    let href = DEFAULT_ICON
    try { href = logoUrl(icon) ?? DEFAULT_ICON } catch { /* no connection details: keep the default icon */ }
    setIcon(href)
  }, [icon])
  return null
}
