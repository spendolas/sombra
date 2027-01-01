/**
 * Graph store - manages nodes and edges for the shader graph
 * Every edit is undoable; edit-history.ts says what makes one undo step.
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { Node, Edge, OnNodesChange, OnEdgesChange } from '@xyflow/react'
import { applyNodeChanges, applyEdgeChanges } from '@xyflow/react'
import type { NodeData, EdgeData, NodeDefinition } from '../nodes/types'
import { nodeRegistry } from '../nodes/registry'
import { resolveParams, userInputs } from '../nodes/resolve-dynamic'
import { dedupeNodeIds } from '../utils/node-id'
import { rewiredEdges } from '../utils/rewire'
import { worldOffsetToNode } from '../compiler/ir/srt'
import { migrateOffsetSpace, resetInertStretchTransform } from '../utils/srt-migration'
import { anchorToVec2 } from '../nodes/output/fragment-output'
import { REFERENCE_SIZE } from '../renderer/constants'
import { previewCanvasSize } from '../utils/preview-canvas-size'
import { applyStackEdit, type StackEdit } from '../nodes/color/stack-edit'
import { applyKnobOverride, normalizeKnobOverrides, type KnobOverridePatch } from '../nodes/knob-overrides'
import { normalizeNodeLabel } from '../nodes/node-label'
import { convertFbmNodes } from '../utils/convert-fbm'
import { withSectionCollapsed } from '../nodes/node-ui'
import {
  editKey, joinsLastStep, pushHistory, restoreEntry, sameDocument, sameValue, type HistoryEntry,
} from './edit-history'
import { closeLevel, documentOf, dropUnused, mapLevels, openAt, openDefId, type OpenLevel } from '../made/level'
import { docDefinitions } from '../made/definitions'
import { isEndType, madeIdOf, type GraphDoc, type Level, type MadeDefs, type MadeInput } from '../made/types'
import {
  connectNewEnd, holdsOpen, keepValues, makeNode, makeSeparate, mergeMade, moveEndUp, newCopy, removeEnd, renameEnd,
  renameMade, setOutsideValue, tidyEnds, togglePin, unpack, updateMade, type MadeBundle,
} from '../made/edit'
import type { ConnectionCandidate } from '../nodes/connection-validity'

/** Schema version — bump when persisted shape changes.
 *  v4: one-time dedupe of duplicate node ids left by the old
 *  `${type}-${Date.now()}` mint scheme (see src/utils/node-id.ts).
 *  v5: Gradient's Transform works in Stretch (resetInertStretchTransform). */
const GRAPH_SCHEMA_VERSION = 5

/**
 * The set of handle ids valid on a node instance: inputs, outputs, connectable
 * params, and dynamic inputs. Params and inputs must be resolved through the
 * node instance's own params — a connectable param or input that exists only
 * through dynamicParams/dynamicInputs is still a real handle, and treating it
 * as invalid deletes the user's wire.
 */
export function buildValidHandles(def: NodeDefinition, nodeParams: Record<string, unknown> | undefined): Set<string> {
  // Internal ports (wired only by multi-pass expansion) are never valid
  // targets for a stored edge.
  return new Set([
    ...def.inputs.filter(i => !i.internal).map(i => i.id),
    ...def.outputs.map(o => o.id),
    ...resolveParams(def, nodeParams).filter(p => p.connectable).map(p => p.id),
    ...userInputs(def, nodeParams).map(i => i.id),
  ])
}

/** Renamed node types — applied on localStorage load */
const TYPE_RENAMES: Record<string, string> = {
  'warp_uv': 'warp',
  'domain_warp': 'warp',
  'quantize_uv': 'pixelate',
  'quantize': 'pixelate',
}

/**
 * Graph state interface
 */
interface GraphState {
  // React Flow nodes and edges: the level on screen, which is the main canvas
  // unless a made node is open. `documentOf(state)` is the whole shader.
  nodes: Node<NodeData>[]
  edges: Edge<EdgeData>[]
  /** What is inside each made node the shader uses (src/made). */
  made: MadeDefs
  /** The copies the open made node was reached through; empty on the main canvas. */
  path: string[]
  /** The main canvas while a made node is open. */
  root: Level | null

  // Selection
  selectedNodeIds: string[]
  selectedEdgeIds: string[]

  // Undo/redo
  _past: HistoryEntry[]
  _future: HistoryEntry[]
  /** The last edit's key (edit-history.ts) and time, for joining a drag into one step */
  _lastActionKey: string | null
  _lastActionTime: number
  canUndo: boolean
  canRedo: boolean
  undo: () => void
  redo: () => void

  // Actions
  setNodes: (nodes: Node<NodeData>[]) => void
  setEdges: (edges: Edge<EdgeData>[]) => void
  onNodesChange: OnNodesChange<Node<NodeData>>
  onEdgesChange: OnEdgesChange<Edge<EdgeData>>

  addNode: (node: Node<NodeData>) => void
  /** Add a batch as one undoable operation (used by multi-image file drops). */
  addNodes: (nodes: Node<NodeData>[]) => void
  /** Insert copied nodes with the wires into them (duplicate / paste) as ONE undoable
   *  operation, and make them the selection. */
  insertPart: (part: { nodes: Node<NodeData>[]; edges: Edge<EdgeData>[]; made?: MadeDefs }) => void

  // Made nodes (src/made/edit.ts). Each edit is one undo step; opening and closing are not edits.
  /** Fold nodes into one made node and select it. Returns its id, or null when nothing could be folded. */
  makeNode: (nodeIds: string[]) => string | null
  unpackNode: (nodeId: string) => void
  /** Open made node `nodeId` of the level on screen. */
  openNode: (nodeId: string) => void
  /** Go back up until `depth` made nodes are open (0 = the main canvas). */
  closeTo: (depth: number) => void
  /** Show a setting of an inner node outside, or take it back in. */
  togglePin: (nodeId: string, paramId: string) => void
  /** A wire from, or to, the circle that adds an input or output. */
  connectNewEnd: (connection: ConnectionCandidate, oldEdgeId?: string) => void
  /** Set one of the open copy's outside settings. */
  setOutsideValue: (inputId: string, value: unknown) => void
  renameEnd: (id: string, label: string) => void
  moveEndUp: (id: string) => void
  removeEnd: (id: string) => void
  makeSeparate: (nodeId: string) => void
  /** Add a copy of a made node, from this shader or from My nodes. Returns its id, or null when it would hold itself. */
  addMade: (bundle: MadeBundle, position: { x: number; y: number }) => string | null
  /** Replace a made node with its newer saved version, in every copy. */
  updateMade: (bundle: MadeBundle) => void
  renameMade: (defId: string, name: string) => void
  /** Note which saved version a made node is, and what new copies start with. Not an edit. */
  setMadeSaved: (defId: string, rev: number, inputs: MadeInput[]) => void
  removeNode: (nodeId: string) => void
  /** Atomic multi-element delete (node + connected edges = ONE history entry).
   *  Wires that ran through a deleted node are joined up again (see rewire.ts). */
  removeElements: (nodeIds: string[], edgeIds: string[]) => void
  /** `dropEdgeIds`: wires that go away with the change (a removed input), in the same undo step. */
  updateNodeData: (nodeId: string, data: Partial<NodeData>, dropEdgeIds?: string[]) => void
  /** Set the Output node anchor AND compensate pinned gradients' p0/p1 in a
   *  SINGLE commit, so they hold their on-screen position (no jump) while still
   *  pinning to the anchor on resize. Atomic = one render = no intermediate jump. */
  setOutputAnchor: (nodeId: string, anchor: string) => void
  /** Every Stack layer mutation (add, remove, reorder, visibility, blend): the
   *  node's params AND its edges in ONE set, ONE history entry — so one undo
   *  restores a removed layer together with its wires. */
  editStackLayers: (nodeId: string, edit: StackEdit) => void
  /** Set (or clear, with '' / undefined) a node's custom label — the name an
   *  embed host binds knob keys to. Trimmed, silently capped at 120
   *  chars (normalizeNodeLabel). One history entry, never coalesced; a no-op when
   *  the normalised label is unchanged. Not part of any compile key, so a
   *  rename never recompiles. */
  renameNode: (nodeId: string, label: string | undefined) => void
  /** Turn every retired FBM node into a Noise node (convert-fbm.ts). One undo step. */
  convertFbmNodes: () => void
  /** Rename or hide one embed knob (`data.knobs[paramId]`, see knob-overrides.ts).
   *  Same rules as renameNode: normalised, one history entry, never coalesced, a
   *  no-op when nothing changes, and in no compile key (never recompiles). */
  setKnobOverride: (nodeId: string, paramId: string, patch: KnobOverridePatch) => void
  /** Open / collapse a section of a node's body (`'transform'`). View state,
   *  stored on the node (`data.ui`) so it survives reloads and `.sombra` files,
   *  but NOT an edit: no history entry, and undo/redo carry it over unchanged.
   *  Not in any compile key. A no-op when the state is unchanged. */
  setSectionCollapsed: (nodeId: string, section: string, collapsed: boolean) => void

  addEdge: (edge: Edge<EdgeData>) => void
  removeEdge: (edgeId: string) => void
  /** Wire up `newEdge`, dropping `oldEdgeId` (null: a new wire) and whatever was
   *  in the target handle, as ONE undoable operation. A no-op for a wire that is already there. */
  replaceEdge: (oldEdgeId: string | null, newEdge: Edge<EdgeData>) => void

  setSelectedNodes: (nodeIds: string[]) => void
  setSelectedEdges: (edgeIds: string[]) => void
  clearSelection: () => void

  // Graph loading
  loadGraph: (nodes: Node<NodeData>[], edges: Edge<EdgeData>[], made?: MadeDefs) => void

  // Utility
  getNode: (nodeId: string) => Node<NodeData> | undefined
  getEdge: (edgeId: string) => Edge<EdgeData> | undefined
  clear: () => void
}

/** Snapshot current graph state for undo stack */
function snapshot(state: GraphState): HistoryEntry {
  return levelOf(state)
}

const levelOf = ({ nodes, edges, made, path, root }: OpenLevel): OpenLevel => ({ nodes, edges, made, path, root })

/** `next` after an edit of the open level: outside sliders that lost their wire go, and made nodes nobody uses. */
function settled(state: GraphState, next: Partial<Level>): Partial<GraphState> {
  if (state.path.length === 0 && Object.keys(state.made).length === 0) return next
  const level = tidyEnds({ ...levelOf(state), ...next })
  return openAt(dropUnused(documentOf(level)), state.path)
}

/** A node that may not stand on the open level: a second Output, or a made node inside itself. */
function misplaced(state: GraphState, type: string): boolean {
  return state.path.length > 0 && (type === 'fragment_output' || holdsOpen(levelOf(state), type))
}

const NO_SELECTION = { selectedNodeIds: [] as string[], selectedEdgeIds: [] as string[] }

/** The history half of an edit: a new undo step, or none when the edit
 *  continues the last one (`key`, see edit-history.ts). No key = its own step. */
function step(state: GraphState, key: string | null = null) {
  const now = Date.now()
  const last = { _lastActionKey: key, _lastActionTime: now }
  if (key !== null && joinsLastStep(key, state._lastActionKey, state._lastActionTime, now)) return last
  return {
    ...last,
    _past: pushHistory(state._past, snapshot(state)),
    _future: [],
    canUndo: true,
    canRedo: false,
  }
}

/** React Flow owns this DOM measurement. Restoring it makes a freshly mounted
 * graph look initialized before its node elements have actually been measured. */
function withoutPersistedMeasurement(node: Node<NodeData>): Node<NodeData> {
  const { measured: _measured, ...rest } = node
  return rest
}

/**
 * Graph store - manages the shader node graph
 */
export const useGraphStore = create<GraphState>()(
  persist(
    (set, get) => {
      /** One undo step for an edit from src/made/edit.ts, or nothing when it does not apply. */
      const change = (edit: (s: OpenLevel) => OpenLevel | null, key: string | null = null) => {
        const state = get()
        const next = edit(levelOf(state))
        if (next) set({ ...next, ...step(state, key) })
      }
      return {
      nodes: [],
      edges: [],
      made: {},
      path: [],
      root: null,
      selectedNodeIds: [],
      selectedEdgeIds: [],

      _past: [],
      _future: [],
      _lastActionKey: null,
      _lastActionTime: 0,
      canUndo: false,
      canRedo: false,

      undo: () => {
        const { _past, _future } = get()
        const current = levelOf(get())
        // An edit that ended where it began (a drag there and back) is no step.
        let i = _past.length - 1
        while (i >= 0 && sameDocument(_past[i], current)) i--
        const past = _past.slice(0, Math.max(i, 0))
        set({
          ...(i < 0 ? {} : { ...restoreEntry(_past[i], current), _future: [..._future, current], canRedo: true }),
          _past: past,
          _lastActionKey: null,
          canUndo: past.length > 0,
        })
      },

      redo: () => {
        const { _past, _future } = get()
        if (_future.length === 0) return
        const current = levelOf(get())
        set({
          ...restoreEntry(_future[_future.length - 1], current),
          _past: pushHistory(_past, current),
          _future: _future.slice(0, -1),
          _lastActionKey: null,
          canUndo: true,
          canRedo: _future.length > 1,
        })
      },

      setNodes: (nodes) => set({ nodes }),
      setEdges: (edges) => set({ edges }),

      onNodesChange: (changes) => {
        const state = get()
        const at = new Map(state.nodes.map((n) => [n.id, n.position]))
        const moved = changes.flatMap((c) =>
          c.type === 'position' && c.position && at.has(c.id) && !sameValue(c.position, at.get(c.id)) ? [c.id] : [])
        set({
          nodes: applyNodeChanges(changes, state.nodes),
          ...(changes.some((c) => c.type === 'remove') ? step(state)
            : moved.length > 0 ? step(state, editKey('move', moved.sort().join())) : {}),
        })
      },

      onEdgesChange: (changes) => {
        const state = get()
        set({
          edges: applyEdgeChanges(changes, state.edges),
          ...(changes.some((c) => c.type === 'remove') ? step(state) : {}),
        })
      },

      addNode: (node) => {
        const state = get()
        if (misplaced(state, node.data.type)) return
        set({
          nodes: [...state.nodes, node],
          ...step(state),
        })
      },

      addNodes: (nodes) => {
        if (nodes.length === 0) return
        const state = get()
        set({
          nodes: [...state.nodes, ...nodes],
          ...step(state),
        })
      },

      insertPart: (part) => {
        const state = get()
        // A made node that is already in the shader is shared, not copied again.
        const made = part.made && Object.keys(part.made).length > 0 ? { ...part.made, ...documentOf(state).made } : state.made
        if (part.nodes.length === 0 || part.nodes.some((n) => misplaced({ ...state, made }, n.data.type))) return
        set({
          made,
          nodes: [...state.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), ...part.nodes],
          edges: [...state.edges.map((e) => (e.selected ? { ...e, selected: false } : e)), ...part.edges],
          ...step(state),
        })
      },

      removeNode: (nodeId) => {
        const state = get()
        if (isEndType(state.nodes.find((n) => n.id === nodeId)?.data.type ?? '')) return
        set({
          ...settled(state, {
            nodes: state.nodes.filter((n) => n.id !== nodeId),
            edges: state.edges.filter((e) => e.source !== nodeId && e.target !== nodeId),
          }),
          selectedNodeIds: state.selectedNodeIds.filter((id) => id !== nodeId),
          ...step(state),
        })
      },

      removeElements: (nodeIds, edgeIds) => {
        // Atomic delete: React Flow's default deletion emits node removes and
        // connected-edge removes as SEPARATE change events → two history
        // entries → one undo restored the node without its edges. FlowCanvas
        // routes deletion here instead (one snapshot).
        const state = get()
        // Inputs and Output always stay, and so does a wire that only went because they were asked to go.
        const ends = new Set(state.nodes.filter((n) => isEndType(n.data.type)).map((n) => n.id))
        const removedNodes = new Set(nodeIds.filter((id) => !ends.has(id)))
        const removedEdges = new Set(edgeIds)
        if (removedNodes.size === 0 && removedEdges.size === 0) return
        set({
          ...settled(state, {
            nodes: state.nodes.filter((n) => !removedNodes.has(n.id)),
            edges: [
              ...state.edges.filter(
                (e) =>
                  !removedEdges.has(e.id) &&
                  !removedNodes.has(e.source) &&
                  !removedNodes.has(e.target)
              ),
              ...rewiredEdges(state.nodes, state.edges, removedNodes),
            ],
          }),
          selectedNodeIds: state.selectedNodeIds.filter((id) => !removedNodes.has(id)),
          selectedEdgeIds: state.selectedEdgeIds.filter((id) => !removedEdges.has(id)),
          ...step(state),
        })
      },

      updateNodeData: (nodeId, data, dropEdgeIds = []) => {
        const state = get()
        const node = state.nodes.find((n) => n.id === nodeId)
        if (!node) return
        // Which params (or other fields) change; a write that changes nothing is no edit.
        const changedIn = (next: object, now: object) => Object.keys({ ...now, ...next }).filter((k) =>
          !sameValue((next as Record<string, unknown>)[k], (now as Record<string, unknown>)[k]))
        const { params, ...rest } = data
        const changed = [
          ...(params ? changedIn(params, node.data.params ?? {}) : []),
          ...changedIn(rest, node.data).filter((k) => k in rest),
        ]
        if (changed.length === 0 && dropEdgeIds.length === 0) return
        const dropped = new Set(dropEdgeIds)
        const nodes = state.nodes.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, ...data } } : n))
        set(dropped.size > 0
          ? { ...settled(state, { nodes, edges: state.edges.filter((e) => !dropped.has(e.id)) }), ...step(state) }
          : { nodes, ...step(state, editKey(`param:${nodeId}`, changed.sort().join())) })
      },

      editStackLayers: (nodeId, edit) => {
        const state = get()
        const node = state.nodes.find((n) => n.id === nodeId)
        if (!node) return
        const result = applyStackEdit(nodeId, node.data.params ?? {}, state.edges, edit)
        if (!result.changed) return
        // Modelled on removeElements: one snapshot, and `_lastActionKey`
        // cleared so a following slider drag on this node cannot coalesce into
        // (and so be undone together with) this structural edit.
        set({
          ...settled(state, {
            nodes: state.nodes.map((n) =>
              n.id === nodeId ? { ...n, data: { ...n.data, params: result.params } } : n),
            edges: result.edges,
          }),
          ...step(state),
        })
      },

      convertFbmNodes: () => {
        const state = get()
        const doc = documentOf(state)
        const next = mapLevels(doc, (l) => ({ nodes: convertFbmNodes(l.nodes, l.edges), edges: l.edges }))
        if (next.nodes !== doc.nodes || next.made !== doc.made) set({ ...openAt(next, state.path), ...step(state) })
      },

      renameNode: (nodeId, label) => {
        const state = get()
        const node = state.nodes.find((n) => n.id === nodeId)
        if (!node || isEndType(node.data.type)) return
        // A made node's name belongs to what it is made from, so every copy follows.
        const made = madeIdOf(node.data.type)
        if (made !== null) return change((s) => renameMade(s, made, label))
        const next = normalizeNodeLabel(label)
        if (next === normalizeNodeLabel(node.data.label) && (next !== undefined || !('label' in node.data))) return
        // Clearing removes the key rather than storing '' / undefined, so a
        // cleared node serialises exactly like one that was never named.
        const { label: _old, ...rest } = node.data
        const data: NodeData = next === undefined ? rest : { ...rest, label: next }
        set({
          nodes: state.nodes.map((n) => (n.id === nodeId ? { ...n, data } : n)),
          ...step(state),
        })
      },

      setKnobOverride: (nodeId, paramId, patch) => {
        const state = get()
        // Knobs belong to the main canvas, whatever is open.
        const doc = documentOf(state)
        const node = doc.nodes.find((n) => n.id === nodeId)
        if (!node) return
        const before = normalizeKnobOverrides(node.data.knobs)
        const next = applyKnobOverride(node.data.knobs, paramId, patch)
        if (JSON.stringify(before) === JSON.stringify(next) && (next !== undefined || !('knobs' in node.data))) return
        // No overrides left removes the key, so the node serialises as if never edited.
        const { knobs: _old, ...rest } = node.data
        const data: NodeData = next === undefined ? rest : { ...rest, knobs: next }
        set({
          ...openAt({ ...doc, nodes: doc.nodes.map((n) => (n.id === nodeId ? { ...n, data } : n)) }, state.path),
          ...step(state),
        })
      },

      setSectionCollapsed: (nodeId, section, collapsed) => {
        const state = get()
        const node = state.nodes.find((n) => n.id === nodeId)
        if (!node) return
        const data = withSectionCollapsed(node.data, section, collapsed)
        if (data === node.data) return
        // Deliberately no _past / _future / _lastActionKey: toggling a section
        // is not an undoable edit (and must not split a param-drag coalesce).
        set({ nodes: state.nodes.map((n) => (n.id === nodeId ? { ...n, data } : n)) })
      },

      setOutputAnchor: (nodeId, anchor) => {
        const state = get()
        const target = state.nodes.find((n) => n.id === nodeId)
        if (target?.data.params?.anchor === anchor) return
        const prevA = anchorToVec2((target?.data.params?.anchor as string) ?? 'center')
        const curA = anchorToVec2(anchor)
        const { width, height } = previewCanvasSize
        // Inverse of the gizmo's pxOriginFrac: hold the on-screen centre while the
        // shader re-pins to the new anchor. Measured vs the live canvas so it
        // holds at any size. p0y/p1y are Y-up, hence the flipped sign on dpy.
        const compensate =
          (prevA[0] !== curA[0] || prevA[1] !== curA[1]) && width > 0 && height > 0
        // The Transform turns and scales about the anchor, so the canvas part of the
        // move is taken through it: back at the old spot, whatever the Transform.
        const heldShift = (p: Record<string, number>) => {
          const s = p.srt_scale ?? 1
          const canvas = worldOffsetToNode(
            (prevA[0] - curA[0]) * width, (curA[1] - prevA[1]) * height, p.srt_rotate ?? 0, s, s)
          return {
            dpx: canvas.tx - (prevA[0] - curA[0]) * REFERENCE_SIZE,
            dpy: canvas.ty - (curA[1] - prevA[1]) * REFERENCE_SIZE,
          }
        }
        const hold = (node: Node<NodeData>) => {
            if (compensate && node.data.type === 'gradient' && node.data.params?.drawMode === 'pinned') {
              const p = node.data.params as Record<string, number>
              const { dpx, dpy } = heldShift(p)
              return {
                ...node,
                data: {
                  ...node.data,
                  params: {
                    ...node.data.params,
                    p0x: (p.p0x ?? 0) + dpx, p1x: (p.p1x ?? 150) + dpx,
                    p0y: (p.p0y ?? 0) + dpy, p1y: (p.p1y ?? 0) + dpy,
                  },
                },
              }
            }
            return node
        }
        // A gradient inside a made node moves with the picture too.
        const doc = mapLevels(documentOf(state), (l) => {
          const nodes = l.nodes.map(hold)
          return nodes.every((n, i) => n === l.nodes[i]) ? l : { nodes, edges: l.edges }
        })
        const open = openAt(doc, state.path)
        set({
          ...open,
          nodes: open.nodes.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, params: { ...n.data.params, anchor } } } : n)),
          ...step(state),
        })
      },

      makeNode: (nodeIds) => {
        const state = get()
        const made = makeNode(levelOf(state), nodeIds)
        if (!made) return null
        set({ ...made.level, ...NO_SELECTION, ...step(state) })
        return made.id
      },
      unpackNode: (nodeId) => change((s) => unpack(s, nodeId)),
      openNode: (nodeId) => {
        const state = get()
        const defId = madeIdOf(state.nodes.find((n) => n.id === nodeId)?.data.type ?? '')
        if (defId === null || !state.made[defId]) return
        set({ ...openAt(closeLevel(documentOf(state)), [...state.path, nodeId]), ...NO_SELECTION })
      },
      closeTo: (depth) => {
        const state = get()
        if (depth >= state.path.length) return
        set({ ...openAt(closeLevel(documentOf(state)), state.path.slice(0, depth)), ...NO_SELECTION })
      },
      togglePin: (nodeId, paramId) => change((s) => togglePin(s, nodeId, paramId)),
      connectNewEnd: (connection, oldEdgeId) => change((s) => connectNewEnd({ ...s, edges: s.edges.filter((e) => e.id !== oldEdgeId) }, connection)),
      setOutsideValue: (inputId, value) => change((s) => setOutsideValue(s, inputId, value), editKey(`outside:${inputId}`, inputId)),
      renameEnd: (id, label) => change((s) => renameEnd(s, id, label)),
      moveEndUp: (id) => change((s) => moveEndUp(s, id)),
      removeEnd: (id) => change((s) => removeEnd(s, id)),
      makeSeparate: (nodeId) => change((s) => makeSeparate(s, nodeId)),
      addMade: (bundle, position) => {
        const state = get()
        const { made, top } = mergeMade(documentOf(state).made, bundle)
        const node = { ...newCopy(made[top], position), selected: true }
        if (holdsOpen(levelOf(state), node.data.type, made)) return null
        set({ made, nodes: [...state.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), node], ...step(state) })
        return node.id
      },
      updateMade: (bundle) => change((s) => updateMade(s, bundle)),
      renameMade: (defId, name) => change((s) => renameMade(s, defId, name)),
      setMadeSaved: (defId, rev, inputs) => {
        const state = get()
        if (!state.made[defId]) return
        const doc = keepValues(documentOf(state), [defId])
        set(openAt({ ...doc, made: { ...doc.made, [defId]: { ...doc.made[defId], rev, inputs } } }, state.path))
      },

      addEdge: (edge) => {
        const state = get()
        set({
          edges: [...state.edges, edge],
          ...step(state),
        })
      },

      removeEdge: (edgeId) => {
        const state = get()
        set({
          ...settled(state, { edges: state.edges.filter((e) => e.id !== edgeId) }),
          selectedEdgeIds: state.selectedEdgeIds.filter((id) => id !== edgeId),
          ...step(state),
        })
      },

      replaceEdge: (oldEdgeId, newEdge) => {
        // Atomic reconnect: drop the old edge AND any edge already occupying
        // the new target handle (single-wire-per-input rule), then add the new
        // one — a single history entry, so one undo restores pre-reconnect
        // wiring exactly.
        const state = get()
        const { source, sourceHandle, target, targetHandle } = newEdge
        if (state.edges.some((e) => e.source === source && e.sourceHandle === sourceHandle &&
          e.target === target && e.targetHandle === targetHandle && (oldEdgeId === null || e.id === oldEdgeId))) return
        set({
          ...settled(state, {
            edges: [
              ...state.edges.filter(
                (e) =>
                  e.id !== oldEdgeId &&
                  !(e.target === newEdge.target && e.targetHandle === newEdge.targetHandle),
              ),
              newEdge,
            ],
          }),
          selectedEdgeIds: [],
          ...step(state),
        })
      },

      setSelectedNodes: (nodeIds) => set({ selectedNodeIds: nodeIds }),
      setSelectedEdges: (edgeIds) => set({ selectedEdgeIds: edgeIds }),
      clearSelection: () => set({ selectedNodeIds: [], selectedEdgeIds: [] }),

      loadGraph: (nodes, edges, made = {}) => {
        const state = get()
        // A loaded graph (.sombra file, share URL, import) may predate the uuid
        // id scheme and carry duplicate node ids — repair them before they
        // collapse in the compiler / preview store.
        const repaired = dedupeNodeIds(nodes, edges)
        if (repaired.repaired > 0) {
          console.warn(`[graph] loadGraph: reassigned ${repaired.repaired} duplicate node id(s)`)
        }
        // One-storage Offset Space: convert pre-one-storage offsets to the
        // world frame so old saves render identically (srt-migration.ts).
        const spaceMigrated = migrateOffsetSpace(repaired.nodes, 'convert')
        if (spaceMigrated.migrated > 0) {
          console.warn(`[graph] loadGraph: migrated Offset Space storage on ${spaceMigrated.migrated} node(s)`)
        }
        set({
          nodes: spaceMigrated.nodes,
          edges: repaired.edges,
          made: mapLevels({ nodes: [], edges: [], made }, (l) => ({ nodes: migrateOffsetSpace(l.nodes, 'convert').nodes, edges: l.edges })).made,
          path: [],
          root: null,
          selectedNodeIds: [],
          selectedEdgeIds: [],
          ...step(state),
        })
      },

      getNode: (nodeId) => get().nodes.find((n) => n.id === nodeId),
      getEdge: (edgeId) => get().edges.find((e) => e.id === edgeId),

      clear: () => {
        const state = get()
        set({
          nodes: [],
          edges: [],
          made: {},
          path: [],
          root: null,
          selectedNodeIds: [],
          selectedEdgeIds: [],
          ...step(state),
        })
      },
      }
    },
    {
      name: 'sombra-graph',
      version: GRAPH_SCHEMA_VERSION,
      migrate: (persisted: unknown) => {
        const state = persisted as { nodes?: Node<NodeData>[]; edges?: Edge<EdgeData>[] }
        if (state.nodes) {
          for (const node of state.nodes) {
            if (node.data.type in TYPE_RENAMES) {
              node.data.type = TYPE_RENAMES[node.data.type]
            }
          }
        }
        // Strip edges targeting handles that no longer exist on their target node.
        // Handles removed param renames/removals (e.g. boxFreq → removed "frequency").
        if (state.nodes && state.edges) {
          const nodeMap = new Map(state.nodes.map(n => [n.id, n]))
          state.edges = state.edges.filter(edge => {
            const targetNode = nodeMap.get(edge.target)
            if (!targetNode) return true // orphan edge — let React Flow handle it
            const def = nodeRegistry.get(targetNode.data.type)
            if (!def) return true // unknown type — keep edge, node will error separately
            const validHandles = buildValidHandles(def, targetNode.data.params)
            if (edge.targetHandle && !validHandles.has(edge.targetHandle)) return false
            if (edge.sourceHandle) {
              const sourceNode = nodeMap.get(edge.source)
              if (sourceNode) {
                const sourceDef = nodeRegistry.get(sourceNode.data.type)
                if (sourceDef) {
                  const sourceHandles = new Set([
                    ...sourceDef.outputs.map(o => o.id),
                    ...sourceDef.inputs.map(i => i.id),
                  ])
                  if (!sourceHandles.has(edge.sourceHandle)) return false
                }
              }
            }
            return true
          })
        }
        // Repair duplicate node ids left by the old `${type}-${Date.now()}`
        // mint scheme (v4). Idempotent: a no-op once ids are unique.
        if (state.nodes) {
          const repaired = dedupeNodeIds(state.nodes, state.edges ?? [])
          if (repaired.repaired > 0) {
            console.warn(`[graph] migrate: reassigned ${repaired.repaired} duplicate node id(s)`)
          }
          state.nodes = repaired.nodes
          state.edges = repaired.edges
          // One-storage Offset Space: stamp-only for localStorage — the working
          // graph has rendered under world semantics on this branch already, so
          // values are kept and only the view marker is stamped.
          const spaceMigrated = migrateOffsetSpace(state.nodes, 'stamp-only')
          if (spaceMigrated.migrated > 0) {
            console.warn(`[graph] migrate: migrated Offset Space storage on ${spaceMigrated.migrated} node(s)`)
          }
          state.nodes = resetInertStretchTransform(spaceMigrated.nodes)
        }
        return state
      },
      partialize: (state) => {
        // Persist image nodes' data so loaded images survive a reload — feasible
        // now that images are downsized + re-encoded at import (ImageUploader →
        // processImageFile, typically tens of KB). A budget still caps the total
        // so a rare large image (e.g. an alpha PNG) can't overflow the ~5MB
        // localStorage quota (which would throw and drop the whole save); any
        // image past the budget is stripped, dropped on reload as before.
        const IMAGE_PERSIST_BUDGET = 2_000_000 // data-URL chars (~4MB UTF-16)
        let used = 0
        const kept = (nodes: Node<NodeData>[]) => nodes.map((persistedNode) => {
          const n = withoutPersistedMeasurement(persistedNode)
          // An Image's picture, or a Shape's own drawing (SVG text).
          const { imageData, svg, ...restParams } = (n.data.params ?? {}) as Record<string, unknown>
          const size = [imageData, svg].reduce<number>((sum, v) => sum + (typeof v === 'string' ? v.length : 0), 0)
          if (size === 0) return n
          if (used + size <= IMAGE_PERSIST_BUDGET) {
            used += size
            return n
          }
          return { ...n, data: { ...n.data, params: restParams } }
        })
        // Always reopen on the main canvas.
        const doc = documentOf(state)
        const nodes = kept(doc.nodes)
        const made = Object.fromEntries(Object.entries(doc.made).map(([id, d]) => [id, { ...d, nodes: kept(d.nodes) }]))
        return { nodes, edges: doc.edges, ...(Object.keys(made).length > 0 ? { made } : {}) }
      },
      // Existing localStorage entries already contain React Flow's `measured`
      // field. Strip it during hydration as well as from all future writes so
      // useNodesInitialized reflects the current DOM, not a previous session.
      merge: (persisted, current) => {
        const saved = persisted as Partial<GraphState>
        return {
          ...current,
          ...saved,
          nodes: (saved.nodes ?? current.nodes).map(withoutPersistedMeasurement),
        }
      },
    }
  )
)

/** The whole shader: the main canvas and the inside of every made node. */
export const graphDocument = (): GraphDoc => documentOf(useGraphStore.getState())

/**
 * Keep the node registry's entries for made nodes in step with the document.
 * Subscribed here, before any component, so a render always finds them.
 */
let synced: Pick<GraphState, 'made' | 'path'> | null = null
function syncDefinitions(state: GraphState) {
  if (synced?.made === state.made && synced.path === state.path) return
  synced = { made: state.made, path: state.path }
  nodeRegistry.setMade(docDefinitions(documentOf(state).made, openDefId(state)))
}
useGraphStore.subscribe(syncDefinitions)
syncDefinitions(useGraphStore.getState())
