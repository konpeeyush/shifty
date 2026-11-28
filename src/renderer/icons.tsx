import { HugeiconsIcon } from '@hugeicons/react'
import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  Cursor02Icon,
  DiamondIcon,
  FitToScreenIcon,
  FolderOpenIcon,
  FrameIcon,
  HandGrabIcon,
  Image01Icon,
  MinusSignIcon,
  PlusSignIcon,
  Refresh01Icon,
  SentIcon,
  SquareIcon,
  TextFontIcon
} from '@hugeicons/core-free-icons'

/** App UI icons — Hugeicons (free set), one place to swap them. */
export const icons = {
  move: Cursor02Icon,
  hand: HandGrabIcon,
  frame: FrameIcon,
  caret: ArrowDown01Icon,
  chevron: ArrowRight01Icon,
  add: Add01Icon,
  plus: PlusSignIcon,
  minus: MinusSignIcon,
  fit: FitToScreenIcon,
  refresh: Refresh01Icon,
  send: SentIcon,
  folder: FolderOpenIcon,
  layerBox: SquareIcon,
  layerText: TextFontIcon,
  layerImage: Image01Icon,
  layerVector: DiamondIcon
}

export type IconName = keyof typeof icons

export function Icon({
  name,
  size = 16,
  strokeWidth = 1.5,
  className
}: {
  name: IconName
  size?: number
  strokeWidth?: number
  className?: string
}) {
  return (
    <HugeiconsIcon
      icon={icons[name]}
      size={size}
      strokeWidth={strokeWidth}
      color="currentColor"
      className={className}
    />
  )
}
