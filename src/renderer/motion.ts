import type React from 'react'
import { DEFAULT_DURATION, type Direction, type Easing, type Interaction, type OverlayPosition, type Transition } from '../shared/types'
import type { IconName } from './icons'

/**
 * How prototype screens and overlays animate (#24). Shared by Present and the inspector's
 * Preview, so what you try in the inspector is exactly what Present plays.
 */

/** How a screen arrives (and, reversed, how Back leaves it). */
export interface Spec {
  transition: Transition
  direction: Direction
  duration: number
  easing: Easing
}
export const INSTANT: Spec = { transition: 'instant', direction: 'right', duration: 0, easing: 'ease-out' }
export const DISSOLVE: Spec = { transition: 'dissolve', direction: 'right', duration: DEFAULT_DURATION, easing: 'ease-out' }
export const pushFrom = (direction: Direction): Spec => ({ transition: 'push', direction, duration: DEFAULT_DURATION, easing: 'ease-out' })
export const OPPOSITE: Record<Direction, Direction> = { right: 'left', left: 'right', bottom: 'top', top: 'bottom' }

/** The animation of a layer's interaction. */
export const specOf = (m: Interaction): Spec => ({
  transition: m.transition,
  direction: m.direction,
  duration: m.transition === 'instant' ? 0 : m.duration,
  easing: m.easing
})

export const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches
/** Reduced motion turns animations into short dissolves. */
export const motionSafe = (s: Spec): Spec => (reduceMotion() && s.transition !== 'instant' ? { ...s, transition: 'dissolve', duration: 200 } : s)

/** CSS easing curves; "spring" overshoots a little and settles. */
export const EASE: Record<Easing, string> = {
  'ease-out': 'cubic-bezier(0.22, 1, 0.36, 1)',
  'ease-in-out': 'cubic-bezier(0.65, 0, 0.35, 1)',
  'ease-in': 'cubic-bezier(0.55, 0, 1, 0.45)',
  linear: 'linear',
  spring:
    'linear(0, 0.009, 0.035 2.1%, 0.141, 0.281 6.7%, 0.723 12.9%, 0.938 16.7%, 1.017, 1.077, 1.121, 1.149 24.3%, 1.159, 1.163, 1.161, 1.154 29.9%, 1.129 32.8%, 1.051 39.6%, 1.017 43.1%, 0.991, 0.977 51%, 0.974 53.8%, 0.975 57.1%, 0.997 69.8%, 1.003 76.9%, 1.004 83.8%, 1)'
}
export const OFFSET: Record<Direction, string> = { right: 'translateX(100%)', left: 'translateX(-100%)', bottom: 'translateY(100%)', top: 'translateY(-100%)' }

/** A screen in the stack: how it arrived, whether it's on show, and whether it's leaving. */
export interface Pane {
  spec: Spec
  shown: boolean
  /** Leaving towards this side, with the animation of the screen that replaces it */
  out?: { to: Direction; spec: Spec }
}

/** How a screen moves in or out. */
export function paneStyle(l: Pane): React.CSSProperties {
  const t = (s: Spec) => `${s.duration}ms ${EASE[s.easing]}`
  const tr = l.spec.transition
  const slides = tr === 'push' || tr === 'move-in'
  // Screens that are leaving or still loading don't take clicks meant for the one on show.
  if (l.out) return { transform: OFFSET[l.out.to], transition: `transform ${t(l.out.spec)}`, pointerEvents: 'none' }
  if (!l.shown) return slides ? { transform: OFFSET[l.spec.direction], visibility: 'hidden', transition: 'none', pointerEvents: 'none' } : { opacity: 0, transition: 'none', pointerEvents: 'none' }
  if (slides) return { transform: 'none', transition: `transform ${t(l.spec)}` }
  return { opacity: 1, transition: tr === 'dissolve' ? `opacity ${t(l.spec)}` : 'none' }
}

/** An open overlay (modal, sheet, side panel). */
export interface OverlayPane {
  position: OverlayPosition
  spec: Spec
  shown: boolean
  leaving: boolean
}

/** Where an overlay frame of `size` sits in the visible part (visTop, visH) of a screen `w` wide. */
export function overlayBox(position: OverlayPosition, size: { width: number; height: number }, w: number, visTop: number, visH: number) {
  const width = Math.min(size.width, w)
  const height = Math.min(size.height, visH)
  const left = position === 'left' ? 0 : position === 'right' ? w - width : (w - width) / 2
  const top = position === 'center' ? visTop + (visH - height) / 2 : position === 'bottom' ? visTop + visH - height : visTop
  return { left, top, width, height }
}

/** How an overlay comes in and goes away: centred ones fade and grow, the others slide in from their edge. */
export function overlayStyle(o: OverlayPane): React.CSSProperties {
  const hidden = !o.shown || o.leaving
  const ot = o.spec.transition
  const tt = `${o.spec.duration}ms ${EASE[o.spec.easing]}`
  const from = o.position === 'center' ? 'scale(0.96)' : OFFSET[o.position]
  if (ot === 'instant') return { opacity: hidden ? 0 : 1 }
  if (ot === 'dissolve' || o.position === 'center')
    return { opacity: hidden ? 0 : 1, transform: hidden && ot !== 'dissolve' ? from : 'none', transition: `opacity ${tt}, transform ${tt}` }
  return { transform: hidden ? from : 'none', visibility: !o.shown ? 'hidden' : undefined, transition: `transform ${tt}` }
}

/**
 * Layouts a frame is built for, from its width. Phones and tablets are shown in a device-shaped
 * screen (taller frames scroll inside it); desktop frames use the window as the screen.
 */
export type Layout = 'desktop' | 'tablet' | 'phone'
export interface Device {
  id: Layout
  label: string
  icon: IconName
  /** Device screen proportions */
  w: number
  h: number
  bezel: number
  radius: number
}
export const DEVICES: Device[] = [
  { id: 'desktop', label: 'Desktop', icon: 'desktop', w: 1440, h: 900, bezel: 0, radius: 0 },
  { id: 'tablet', label: 'Tablet', icon: 'tablet', w: 834, h: 1194, bezel: 18, radius: 40 },
  { id: 'phone', label: 'Phone', icon: 'phone', w: 393, h: 852, bezel: 13, radius: 66 }
]
export const layoutOf = (f: { width: number }): Layout => (f.width < 600 ? 'phone' : f.width < 1100 ? 'tablet' : 'desktop')
export const deviceOf = (f: { width: number }) => DEVICES.find((d) => d.id === layoutOf(f))!
/** The part of a frame a device screen shows at once (its width, at most the device's height). */
export const screenSize = (f: { width: number; height: number }) => {
  const d = deviceOf(f)
  return { w: f.width, h: Math.min(f.height, Math.round((f.width * d.h) / d.w)) }
}
