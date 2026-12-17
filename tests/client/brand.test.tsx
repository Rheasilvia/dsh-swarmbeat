import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { SwarmGlyph } from '@client/ui'

function readArtwork(file: string) {
  const source = readFileSync(resolve(file), 'utf8')
  const svg = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement
  expect(svg.localName).toBe('svg')
  expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg')
  expect(svg.querySelector('title')?.textContent).toBe('SwarmBeat')
  expect(svg.querySelector('image, text, script, foreignObject, style, [href]')).toBeNull()
  expect(source).not.toMatch(/url\(|\bon\w+\s*=|xlink:href/i)
  return svg
}

describe('SwarmBeat artwork', () => {
  it('keeps the flight silhouette in sync across the plugin, command badges and both wordmarks', () => {
    const paths = (element: Element) =>
      Array.from(element.querySelectorAll('path'), (path) => path.getAttribute('d'))
    const icon = paths(readArtwork('assets/icon.svg'))
    expect(icon).toHaveLength(3)
    const { container } = render(<SwarmGlyph />)
    expect(paths(container)).toEqual(icon)
    for (const theme of ['light', 'dark', 'banner']) {
      const logo = readArtwork(`docs/brand/swarmbeat-${theme}.svg`)
      expect(paths(logo).slice(0, icon.length)).toEqual(icon)
    }
  })

  it('provides a dark rounded hero banner canvas around the light wordmark', () => {
    const banner = readArtwork('docs/brand/swarmbeat-banner.svg')
    const canvas = banner.querySelector('rect')
    expect(canvas).not.toBeNull()
    expect(canvas?.getAttribute('fill')).toBe('#13161E')
    expect(canvas?.getAttribute('stroke')).toBe('#2A3040')
    expect(canvas?.getAttribute('rx')).toBe('24')
  })

  it('gives the coordinator and five workers distinct body colors in the banner', () => {
    const icon = readArtwork('assets/icon.svg')
    const body = icon.querySelector('path[fill-rule="evenodd"]')?.getAttribute('d')
    const banner = readArtwork('docs/brand/swarmbeat-banner.svg')
    const bodies = Array.from(banner.querySelectorAll('path')).filter(
      (path) => path.getAttribute('d') === body,
    )
    const colors = bodies.map((path) => path.closest('[fill]')?.getAttribute('fill'))
    expect(colors).toHaveLength(6)
    for (const color of colors) expect(color).toMatch(/^#[0-9a-f]{6}$/i)
    expect(new Set(colors).size).toBe(6)
  })

  it('provides a self-contained icon for the bundle and both plugin rows', () => {
    const manifest = z
      .object({
        icon: z.string(),
        exports: z.object({ './tools/icon': z.string(), './commands/icon': z.string() }),
      })
      .parse(JSON.parse(readFileSync('package.json', 'utf8')))
    for (const file of [manifest.icon, ...Object.values(manifest.exports)]) {
      const svg = readArtwork(file)
      expect(svg.getAttribute('width')).toBe('36')
      expect(svg.getAttribute('height')).toBe('36')
    }
  })

  it.each(['light', 'dark', 'banner'])('offers scalable standalone %s lettering', (theme) => {
    const svg = readArtwork(`docs/brand/swarmbeat-${theme}.svg`)
    expect(svg.getAttribute('width')).toBe('720')
    expect(svg.hasAttribute('viewBox')).toBe(true)
  })

  it('provides a 180 pixel square marketplace PNG', () => {
    const png = readFileSync('docs/brand/market.png')
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(png.readUInt32BE(16)).toBe(180)
    expect(png.readUInt32BE(20)).toBe(180)
  })
})
