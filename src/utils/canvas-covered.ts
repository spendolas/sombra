/** Something covers the canvas (a modal, or the preview in full window). */
export const canvasCovered = () => document.querySelector('[data-covers-canvas], [aria-modal="true"]') !== null
