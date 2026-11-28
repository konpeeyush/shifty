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
  Tick02Icon,
  TextIcon,
  Image02Icon,
  SparklesIcon,
  ArrowUp02Icon,
  Delete02Icon,
  Copy01Icon,
  PencilEdit02Icon,
  Folder01Icon,
  Search01Icon,
  Clock01Icon,
  GridViewIcon,
  ListViewIcon,
  DashboardSquare01Icon,
  File01Icon,
  ClaudeIcon,
  ChatGptIcon,
  GoogleGeminiIcon,
  CommandLineIcon,
  ComputerTerminal01Icon,
  Cancel01Icon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  ArrowDown02Icon,
  ArrowRight02Icon,
  AlignVerticalDistributeCenterIcon,
  BorderBottomIcon,
  BorderLeftIcon,
  BorderRightIcon,
  BorderTopIcon,
  LetterSpacingIcon,
  ParagraphSpacingIcon,
  Rotate01Icon,
  StrokeCenterIcon,
  TextAlignCenterIcon,
  TextAlignJustifyLeftIcon,
  TextAlignLeftIcon,
  TextAlignRightIcon,
  TextSmallcapsIcon,
  TextWrapIcon,
  TokenSquareIcon,
  TransparencyIcon,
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
  layerVector: DiamondIcon,
  token: TokenSquareIcon,
  rotate: Rotate01Icon,
  arrowDown: ArrowDown02Icon,
  arrowRightLong: ArrowRight02Icon,
  wrap: TextWrapIcon,
  gap: AlignVerticalDistributeCenterIcon,
  padLeft: BorderLeftIcon,
  padTop: BorderTopIcon,
  padRight: BorderRightIcon,
  padBottom: BorderBottomIcon,
  opacity: TransparencyIcon,
  fontSize: TextSmallcapsIcon,
  lineHeight: ParagraphSpacingIcon,
  letterSpacing: LetterSpacingIcon,
  align_left: TextAlignLeftIcon,
  align_center: TextAlignCenterIcon,
  align_right: TextAlignRightIcon,
  align_justify: TextAlignJustifyLeftIcon,
  strokeWidth: StrokeCenterIcon,
  check: Tick02Icon,
  rectTool: SquareIcon,
  textTool: TextIcon,
  imageTool: Image02Icon,
  sparkles: SparklesIcon,
  arrowUp: ArrowUp02Icon,
  trash: Delete02Icon,
  copy: Copy01Icon,
  rename: PencilEdit02Icon,
  finder: Folder01Icon,
  search: Search01Icon,
  clock: Clock01Icon,
  grid: GridViewIcon,
  list: ListViewIcon,
  home: DashboardSquare01Icon,
  file: File01Icon,
  claude: ClaudeIcon,
  chatgpt: ChatGptIcon,
  gemini: GoogleGeminiIcon,
  commandLine: CommandLineIcon,
  terminal: ComputerTerminal01Icon,
  close: Cancel01Icon,
  panelClose: PanelRightCloseIcon,
  panelOpen: PanelRightOpenIcon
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
