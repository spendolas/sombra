/**
 * Centralized icon registry — all app icons in one place.
 * Icons are OWNED, generated from src/icons/svg/*.svg (sourced from lucide, MIT).
 * See docs/research/2026-08-15-owned-iconography-design.md. No runtime lucide dep.
 */

import { createIcon, type IconProps } from '@/icons/create-icon'
import * as nodes from '@/generated/icon-nodes'

export const icons = {
  arrowDown: createIcon('arrowDown', nodes.arrowDown),
  arrowDownLeft: createIcon('arrowDownLeft', nodes.arrowDownLeft),
  arrowDownRight: createIcon('arrowDownRight', nodes.arrowDownRight),
  arrowLeft: createIcon('arrowLeft', nodes.arrowLeft),
  arrowRight: createIcon('arrowRight', nodes.arrowRight),
  arrowUp: createIcon('arrowUp', nodes.arrowUp),
  arrowUpLeft: createIcon('arrowUpLeft', nodes.arrowUpLeft),
  arrowUpRight: createIcon('arrowUpRight', nodes.arrowUpRight),
  check: createIcon('check', nodes.check),
  chessKnight: createIcon('chessKnight', nodes.chessKnight),
  chevronDown: createIcon('chevronDown', nodes.chevronDown),
  code: createIcon('code', nodes.code),
  columns: createIcon('columns', nodes.columns),
  box: createIcon('box', nodes.box),
  copy: createIcon('copy', nodes.copy),
  crosshair: createIcon('crosshair', nodes.crosshair),
  globe: createIcon('globe', nodes.globe),
  gripVertical: createIcon('gripVertical', nodes.gripVertical),
  download: createIcon('download', nodes.download),
  eye: createIcon('eye', nodes.eye),
  eyeOff: createIcon('eyeOff', nodes.eyeOff),
  film: createIcon('film', nodes.film),
  folderOpen: createIcon('folderOpen', nodes.folderOpen),
  maximize: createIcon('maximize', nodes.maximize),
  minimize: createIcon('minimize', nodes.minimize),
  minus: createIcon('minus', nodes.minus),
  paintBucket: createIcon('paintBucket', nodes.paintBucket),
  pencil: createIcon('pencil', nodes.pencil),
  pin: createIcon('pin', nodes.pin),
  pip: createIcon('pip', nodes.pip),
  pipette: createIcon('pipette', nodes.pipette),
  plus: createIcon('plus', nodes.plus),
  questionMark: createIcon('questionMark', nodes.questionMark),
  redo: createIcon('redo', nodes.redo),
  reverse: createIcon('reverse', nodes.reverse),
  rows: createIcon('rows', nodes.rows),
  scan: createIcon('scan', nodes.scan),
  share: createIcon('share', nodes.share),
  shuffle: createIcon('shuffle', nodes.shuffle),
  spaceEvenly: createIcon('spaceEvenly', nodes.spaceEvenly),
  squareMousePointer: createIcon('squareMousePointer', nodes.squareMousePointer),
  trash: createIcon('trash', nodes.trash),
  triangleAlert: createIcon('triangleAlert', nodes.triangleAlert),
  undo: createIcon('undo', nodes.undo),
  wallpaper: createIcon('wallpaper', nodes.wallpaper),
} as const

export type IconName = keyof typeof icons
export type { IconProps }
