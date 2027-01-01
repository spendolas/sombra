import { nodeTexture } from '../utils/node-textures'
import type { Node, Edge } from '@xyflow/react'
import type { NodeData, EdgeData, UniformSpec } from '../nodes/types'
import { compileGraph } from '../compiler/glsl-generator'
import { compileGraphIR, toPlanWgsl } from '../compiler/ir-compiler'
import { topologicalSort } from '../compiler/topological-sort'
import { anchorToVec2 } from '../nodes/output/fragment-output'
import { buildManifestWithClashes, type KnobEntry, type KnobNameClash } from './manifest'
import { stripPlan, encodeArtifact, encodeArtifactBytes, type SceneArtifact, type ImageAsset, type HostImage, type KnobDescriptor } from './artifact'
import { normalizeNodeLabel } from '../nodes/node-label'
import { PLAYER_FILENAME, EMBED_VERSION } from './version'
import { PLAYER_INTEGRITY } from './integrity'

export interface PublishResult {
  sceneB64: string          // inline artifact (base64url) for data-sombra-scene
  sceneBytes: Uint8Array    // hosted .ombra file contents (compiled shader, deflated binary, no base64)
  manifest: KnobDescriptor[]
  /** Host-supplied Image nodes: the names handle.setImage() accepts. Editor-side mirror of the artifact field. */
  hostImages: HostImage[]
  /** Labelled nodes whose keys were numbered by a name clash. Editor-only: NOT in the artifact. */
  clashes: KnobNameClash[]
  /** Every knob incl. hidden ones, with its editor address (the knob table). Editor-only: NOT in the artifact. */
  knobs: KnobEntry[]
  sizeBytes: number         // inline base64 length (what a data-attribute costs)
  fileBytes: number         // hosted .ombra file size (~25-33% smaller — no base64)
  snippets: ReturnType<typeof buildSnippets>
}

/**
 * Bake image data URLs — but only for image nodes reachable from the output.
 * `reachable` is the same set the shader/manifest are built from, so we only ever
 * drop images no sampler references; a dead-ended/disconnected image node would
 * otherwise dump its (large) base64 blob into the artifact for nothing.
 */
function collectImages(nodes: Node<NodeData>[], reachable: Set<string>, pictures?: Map<string, string>): ImageAsset[] {
  const out: ImageAsset[] = []
  for (const n of nodes) {
    if (!reachable.has(n.id)) continue
    const texture = nodeTexture(n)
    if (!texture) continue
    const dataUrl = pictures?.get(texture.sampler) ?? (n.data.type === 'image' ? texture.key : undefined)
    if (!dataUrl) throw new Error('The drawing of a Shape node is not ready yet.')
    out.push({ sampler: texture.sampler, dataUrl })
  }
  return out
}

const slug = (s: string) => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

/**
 * Image nodes marked host-supplied (and reachable), with the public name the host passes to
 * handle.setImage(). The name is the node's label, slugged ("Hero" → "hero"); an unlabelled
 * node is "image". A repeated name is numbered in graph order ("hero", "hero-2").
 * Each needs a placeholder image — the sampler only exists in the shader when one is loaded.
 */
export function collectHostImages(
  nodes: Node<NodeData>[],
  reachable: Set<string>,
  userUniforms: Array<{ name: string; nodeId: string; paramId: string }>,
): HostImage[] {
  const out: HostImage[] = []
  const taken = new Set<string>()
  for (const n of nodes) {
    if (n.data.type !== 'image' || !reachable.has(n.id) || n.data.params?.hostSupplied !== true) continue
    if (!n.data.params?.imageData) {
      throw new Error(`Image node "${normalizeNodeLabel(n.data.label) ?? n.id}" is host-supplied but has no placeholder image — upload one (it is shown until the host calls setImage).`)
    }
    const base = slug(normalizeNodeLabel(n.data.label) ?? '') || 'image'
    let name = base
    for (let k = 2; taken.has(name); k++) name = `${base}-${k}`
    taken.add(name)
    out.push({
      name,
      nodeId: n.id,
      sampler: `u_${n.id.replace(/-/g, '_')}_image`,
      aspectUniform: userUniforms.find((u) => u.nodeId === n.id && u.paramId === 'imageAspect')?.name,
    })
  }
  return out
}

/**
 * Compile + serialize the current graph into a frozen scene artifact. `pictures`
 * (textureUrls) is needed when a Shape node has its own drawing.
 */
export function publishScene(
  nodes: Node<NodeData>[],
  edges: Edge<EdgeData>[],
  viewerHash?: string,
  pictures?: Map<string, string>,
  /** What the host sees instead of the compiled nodes (publish-document.ts). */
  shown?: { nodes: Node<NodeData>[]; uniforms: (all: UniformSpec[]) => UniformSpec[] },
): PublishResult {
  const plan = compileGraph(nodes, edges)
  if (!plan.success) throw new Error('Shader compilation failed: ' + plan.errors.map((e) => e.message).join('; '))
  if (typeof navigator !== 'undefined' && navigator.gpu) {
    const wgsl = compileGraphIR(nodes, edges)
    if (wgsl) plan.wgsl = toPlanWgsl(wgsl)
  }
  // NB: shader-source minification (strip comments/whitespace) was measured and
  // REJECTED here — it shrinks raw text ~6% but the artifact is deflated, and
  // stripping that highly-repetitive text removes redundancy deflate exploited,
  // making the final .ombra ~10% LARGER. Deflate already handles whitespace.

  // Same reachable set the shader + manifest use — prune baked images to it so
  // dead-ended / disconnected nodes leave no bytes in the artifact. Compilation
  // already succeeded above (which topo-sorts), so this won't throw.
  const reachable = new Set(topologicalSort(nodes, edges))

  // Random-node seed uniforms — re-seeded per load in the player/viewer so a
  // published Random node actually randomises (the baked value is editor-only).
  const randomIds = new Set(nodes.filter((n) => n.data.type === 'random').map((n) => n.id))
  const randomizeOnLoad = plan.userUniforms
    .filter((u) => u.paramId === 'seed' && randomIds.has(u.nodeId))
    .map((u) => u.name)

  const { manifest, clashes, entries } = buildManifestWithClashes(shown ? shown.uniforms(plan.userUniforms) : plan.userUniforms, shown?.nodes ?? nodes)
  const hostImages = collectHostImages(nodes, reachable, plan.userUniforms)
  const outputNode = nodes.find((n) => n.data.type === 'fragment_output')
  const timeNode = nodes.find((n) => n.data.type === 'time')
  const artifact: SceneArtifact = {
    v: 1,
    kind: 'frozen',
    plan: stripPlan(plan),
    manifest,
    images: collectImages(nodes, reachable, pictures),
    meta: {
      anchor: anchorToVec2((outputNode?.data.params?.anchor as string) ?? 'center'),
      timeSpeed: (timeNode?.data.params?.speed as number) ?? 1,
    },
    ...(randomizeOnLoad.length ? { randomizeOnLoad } : {}),
    ...(hostImages.length ? { hostImages } : {}),
  }

  const sceneB64 = encodeArtifact(artifact)
  const sceneBytes = encodeArtifactBytes(artifact)
  return {
    sceneB64,
    sceneBytes,
    manifest: artifact.manifest,
    hostImages,
    clashes,
    knobs: entries,
    sizeBytes: sceneB64.length,
    fileBytes: sceneBytes.length,
    snippets: buildSnippets(sceneB64, viewerHash),
  }
}

/** Build the snippet strings. One self-bootstrapping `embed` (auto-mounts AND is
 * controllable via the handle), an optional `control` add-on, and the isolated
 * `iframe` fallback. */
export const HOSTED_URL_PLACEHOLDER = 'REPLACE_WITH_YOUR_FILE_URL.ombra'

/**
 * Absolute base URL where this Sombra app — and, alongside it, the embed player
 * bundle (`<base>embed/…`) and the standalone viewer (`<base>viewer.html`) — is
 * served. Derived from the running origin so snippets point at whatever domain
 * hosts the editor (sombra.sh in prod, localhost in dev) rather than a baked-in
 * URL. Always ends in a slash. Returns '' in non-browser contexts (e.g. the
 * offline snippet-verification script), which only structural-check the output.
 */
export function embedHostBase(): string {
  if (typeof location === 'undefined') return ''
  const path = import.meta.env?.BASE_URL ?? '/'
  return `${location.origin}${path}` // e.g. https://sombra.sh/
}

export function buildSnippets(sceneB64: string, viewerHash?: string) {
  const host = embedHostBase()
  const playerUrl = `${host}embed/${PLAYER_FILENAME}`

  // Player loader: loads the UMD once (cached across sites) then auto-mounts.
  // Subresource Integrity: the browser refuses the file unless its bytes hash to the
  // value below, so a snippet copied before any compromise of the host keeps running
  // only the player it was generated with. Needs crossOrigin (the player is served
  // with Access-Control-Allow-Origin: *). Every released version has a registry entry
  // (verify:embed-integrity); only an unreleased dev build can lack one, and then the
  // attributes are simply omitted.
  const integrity = PLAYER_INTEGRITY[EMBED_VERSION]
  const sriAttrs = integrity ? `i.integrity="${integrity}";i.crossOrigin="anonymous";` : ''
  const loader =
`<script>!function(){var s=window.Sombra;if(s&&s.init){s.init()}else{var i=document.createElement("script");` +
`i.src="${playerUrl}";${sriAttrs}i.onload=function(){Sombra.init()};` +
`i.onerror=function(){console.error("Sombra player failed to load (integrity check or network error)")};` +
`(document.head||document.body).appendChild(i)}}();</script>`

  // Hosted: reference a compiled .ombra file you host anywhere; tiny snippet, and
  // the container is addressable (id) for optional live control. The primary path.
  // (.ombra = compiled shader for the player; .sombra = editable graph for the editor.)
  const hosted =
`${loader}\n<div id="sombra-shader" data-sombra-src="${HOSTED_URL_PLACEHOLDER}" style="width:100%;height:100%"></div>`

  // Inline: the whole (base64) scene lives in the attribute — self-contained, no
  // hosting, but a big string. Good for small scenes / paste-and-forget.
  const embed =
`${loader}\n<div id="sombra-shader" data-sombra-scene="${sceneB64}" style="width:100%;height:100%"></div>`

  // Optional: grab the handle to drive the shader. Works with the same embed —
  // no second mount. Fires once the scene is live.
  const control =
`<script>\n` +
`  document.getElementById('sombra-shader').addEventListener('sombra:load', function (e) {\n` +
`    var shader = e.detail.handle;              // or: Sombra.get('sombra-shader')\n` +
`    // shader.set('noise-scale', 3);           // flat key\n` +
`    // shader.set(shader.nodes()[0].id, 'scale', 3);  // stable, node-directed\n` +
`  });\n` +
`</script>`

  const iframe = viewerHash
    ? `<iframe src="${host}viewer.html#g=${viewerHash}" style="width:100%;height:100%;border:0" allowfullscreen></iframe>`
    : '<!-- iframe fallback unavailable: no viewer hash provided -->'

  return { hosted, embed, control, iframe }
}
