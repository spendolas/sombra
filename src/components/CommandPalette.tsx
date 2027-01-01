/**
 * CommandPalette - Cmd+K node search and placement overlay
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { useReactFlow } from '@xyflow/react'
import type { Node } from '@xyflow/react'
import type { NodeData } from '../nodes/types'
import { nodeRegistry } from '../nodes/registry'
import { defaultParams as defaultParamsOf } from '../nodes/default-params'
import { useGraphStore } from '../stores/graphStore'
import { placeMade } from '../stores/myNodesStore'
import { useMyNodeList } from '../stores/my-node-list'
import { documentOf } from '../made/level'
import { madeIdOf } from '../made/types'
import { makeNodeId } from '../utils/node-id'
import { ModalScrim } from './ModalShell'
import { modalPanelClass } from './modal-shell-class'
import { searchNodes, groupByCategory, type SearchResult } from '../utils/fuzzy-search'

/** Node types that can only exist once on the graph */
const SINGLETON_TYPES = new Set(['fragment_output'])

const RECENTS_KEY = 'sombra-recent-nodes'
const MAX_RECENTS = 3

function loadRecents(): string[] {
  try { return JSON.parse(localStorage.getItem(RECENTS_KEY) || '[]') }
  catch { return [] }
}

function saveRecents(recents: string[]) {
  localStorage.setItem(RECENTS_KEY, JSON.stringify(recents))
}

interface CommandPaletteProps {
  onClose: () => void
  mousePosition: { x: number; y: number }
}

export function CommandPalette({ onClose, mousePosition }: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [shaking, setShaking] = useState(false)
  const [recents, setRecents] = useState(loadRecents)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const { screenToFlowPosition } = useReactFlow()
  const addNode = useGraphStore((s) => s.addNode)
  const graphNodes = useGraphStore((s) => documentOf(s).nodes)

  const mine = useMyNodeList()
  const allNodes = useMemo(() => [...mine.map((n) => n.definition), ...nodeRegistry.getOffered()], [mine])
  const inside = useGraphStore((s) => s.path.length > 0)
  const recentsSet = useMemo(() => new Set(recents), [recents])

  // Ranked purely by match quality (searchNodes already encodes field priority
  // + quality tier in the score). Recency is only a tiebreaker between
  // comparable matches — when two results are within one quality tier of each
  // other, the recently-used one wins. It never lifts a weaker match above a
  // clearly stronger one (e.g. a recent mid-word match can't beat a prefix).
  const results = useMemo(() => {
    const raw = searchNodes(query, allNodes)
    if (!query.trim() || recentsSet.size === 0) return raw
    const COMPARABLE = 0.9 // < the 1.0 gap between adjacent quality tiers
    return [...raw].sort((a, b) => {
      if (Math.abs(a.score - b.score) >= COMPARABLE) return a.score - b.score
      const ra = recentsSet.has(a.definition.type) ? 0 : 1
      const rb = recentsSet.has(b.definition.type) ? 0 : 1
      if (ra !== rb) return ra - rb
      return a.score - b.score
    })
  }, [query, allNodes, recentsSet])

  // Build recent items for empty-query display
  const recentResults = useMemo<SearchResult[]>(() => {
    if (query.trim()) return []
    return recents
      .map(type => nodeRegistry.get(type))
      .filter(def => def && !def.retired)
      .map(def => ({ definition: def!, score: -1, matchField: 'label' as const }))
  }, [query, recents])

  const grouped = useMemo(() => {
    const groups = groupByCategory(results)
    return groups
  }, [results])

  // Track which singleton types are already on the graph
  const existingSingletons = useMemo(
    () => new Set(graphNodes.filter(n => SINGLETON_TYPES.has(n.data.type)).map(n => n.data.type)),
    [graphNodes],
  )

  const isDisabled = useCallback(
    (type: string) => SINGLETON_TYPES.has(type) && (inside || existingSingletons.has(type)),
    [existingSingletons, inside],
  )

  // Flat list for keyboard navigation: recents first, then grouped results
  const flatResults = useMemo(() => [...recentResults, ...results], [recentResults, results])

  // Reset selection when results change
  useEffect(() => {
    setSelectedIndex(0)
  }, [query])

  // Auto-focus input on mount
  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // Scroll selected item into view
  useEffect(() => {
    const item = listRef.current?.querySelector('[data-selected="true"]')
    item?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex])

  const triggerShake = useCallback(() => {
    setShaking(true)
    setTimeout(() => setShaking(false), 500)
  }, [])

  const placeNode = useCallback(
    (nodeType: string) => {
      if (isDisabled(nodeType)) {
        triggerShake()
        return
      }

      const position = screenToFlowPosition(mousePosition)
      const made = madeIdOf(nodeType)
      if (made !== null) {
        placeMade(made, position)
        onClose()
        return
      }

      const def = nodeRegistry.get(nodeType)
      if (!def) return

      const defaultParams = defaultParamsOf(def)

      const newNode: Node<NodeData> = {
        id: makeNodeId(nodeType),
        type: 'shaderNode',
        position,
        selected: true,
        data: {
          type: nodeType,
          params: defaultParams,
        },
      }

      // Deselect all existing nodes before adding the new one
      const currentNodes = useGraphStore.getState().nodes
      if (currentNodes.some(n => n.selected)) {
        useGraphStore.getState().setNodes(currentNodes.map(n => n.selected ? { ...n, selected: false } : n))
      }
      addNode(newNode)

      // Update recents
      const updated = [nodeType, ...recents.filter(t => t !== nodeType)].slice(0, MAX_RECENTS)
      setRecents(updated)
      saveRecents(updated)

      onClose()
    },
    [screenToFlowPosition, mousePosition, addNode, onClose, isDisabled, triggerShake, recents],
  )

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault()
          setSelectedIndex((i) => Math.min(i + 1, flatResults.length - 1))
          break
        case 'ArrowUp':
          e.preventDefault()
          setSelectedIndex((i) => Math.max(i - 1, 0))
          break
        case 'Enter':
          e.preventDefault()
          if (flatResults[selectedIndex]) {
            placeNode(flatResults[selectedIndex].definition.type)
          }
          break
        case 'Escape':
          e.preventDefault()
          onClose()
          break
      }
    },
    [flatResults, selectedIndex, placeNode, onClose]
  )

  // Render a result row
  const renderItem = (result: SearchResult, idx: number) => {
    const isSelected = idx === selectedIndex
    const disabled = isDisabled(result.definition.type)
    return (
      <div
        key={`${result.definition.type}-${idx}`}
        data-selected={isSelected}
        className={`px-4 py-1.5 flex items-center justify-between ${
          disabled
            ? 'opacity-[var(--disabled-opacity)] cursor-not-allowed'
            : `cursor-pointer ${isSelected ? 'bg-highlight' : 'hover:bg-hover'}`
        }`}
        onClick={() => placeNode(result.definition.type)}
        onMouseEnter={() => setSelectedIndex(idx)}
      >
        <span className={`text-sm ${disabled ? 'text-fg-muted' : 'text-fg'}`}>
          {result.definition.label}
        </span>
        {disabled ? (
          <span className="text-fg-muted text-xs italic ml-4">
            {inside && !existingSingletons.has(result.definition.type) ? 'only on the main canvas' : 'already in graph'}
          </span>
        ) : result.definition.description ? (
          <span className="text-fg-muted text-xs truncate ml-4 max-w-[55%] text-right">
            {result.definition.description}
          </span>
        ) : null}
      </div>
    )
  }

  // Track flat index for keyboard navigation
  let flatIndex = -1

  return (
    <ModalScrim onClose={onClose} align="items-start pt-[20vh]">
      {/* Dialog */}
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Search nodes"
        className={modalPanelClass('w-[420px] max-h-[50vh] overflow-hidden flex flex-col')}
        style={shaking ? {
          animation: 'cmd-palette-shake 0.4s ease-in-out',
        } : undefined}
        onKeyDown={onKeyDown}
      >
        {/* Search input */}
        <div className="flex items-center px-4 py-3 border-b border-edge">
          <svg
            className="w-4 h-4 text-fg-muted mr-3 shrink-0"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
            />
          </svg>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search nodes..."
            className="w-full bg-transparent text-fg outline-none placeholder:text-fg-muted text-sm"
          />
        </div>

        {/* Results list */}
        <div ref={listRef} className="overflow-y-auto flex-1 py-1">
          {flatResults.length === 0 ? (
            <div className="px-4 py-8 text-center text-fg-muted text-sm">
              No matching nodes
            </div>
          ) : (
            <>
              {/* Recent section */}
              {recentResults.length > 0 && (
                <div>
                  <div className="px-4 py-1.5 text-[11px] text-fg-subtle uppercase tracking-wider">
                    Recent
                  </div>
                  {recentResults.map((result) => {
                    flatIndex++
                    return renderItem(result, flatIndex)
                  })}
                </div>
              )}

              {/* Category sections */}
              {Array.from(grouped.entries()).map(([category, items]) => (
                <div key={category}>
                  <div className="px-4 py-1.5 text-[11px] text-fg-subtle uppercase tracking-wider">
                    {category}
                  </div>
                  {items.map((result) => {
                    flatIndex++
                    return renderItem(result, flatIndex)
                  })}
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </ModalScrim>
  )
}
