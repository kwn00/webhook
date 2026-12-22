/**
 * Material layers, shading kinds and colour slots shared by the shader, the
 * scene builders and the Blender pipeline (tools/art/lib/spec.py mirrors this
 * file: change both).
 */

/** Tiling surface materials: layers of the two material texture arrays, in order. */
export const MATERIALS = [
  "concrete",
  "plaster",
  "tile",
  "brick",
  "panel",
  "corrugated",
  "steel",
  "rust",
  "roof",
  "asphalt",
  "paving",
  "plastic",
  "cloth",
  "grille",
  "leather",
  "wood",
] as const;
export type MaterialName = (typeof MATERIALS)[number];

/** World units covered by one repeat of each material, and its metalness. */
export const MATERIAL_SPEC: Record<MaterialName, { size: number; metal: number }> = {
  concrete: { size: 220, metal: 0 },
  plaster: { size: 200, metal: 0 },
  tile: { size: 120, metal: 0 },
  brick: { size: 130, metal: 0 },
  panel: { size: 180, metal: 0.55 },
  corrugated: { size: 120, metal: 0.6 },
  steel: { size: 110, metal: 0.6 },
  rust: { size: 120, metal: 0.12 },
  roof: { size: 260, metal: 0 },
  asphalt: { size: 260, metal: 0 },
  paving: { size: 170, metal: 0 },
  plastic: { size: 60, metal: 0 },
  cloth: { size: 18, metal: 0 },
  grille: { size: 36, metal: 0.7 },
  leather: { size: 22, metal: 0 },
  wood: { size: 120, metal: 0 },
};

/** Shading kinds (vertex material byte 1). */
export const Kind = {
  /** Lit PBR surface; box-mapped from object space, so it needs no uvs. strength > 0 adds emission. */
  SOLID: 0,
  /** Window pane with a room behind it. uv 0..1 over the pane. */
  WINDOW: 1,
  /** Textured from the sign atlas (uv = atlas uv). strength = how much of it is emitted. */
  ATLAS: 2,
  /** Animated LED screen. uv 0..1 over the screen; instance seed picks the content. */
  SCREEN: 3,
  /** Distant facade: uv counts window cells; windows are generated in the shader. */
  FACADE: 4,
} as const;

/** Colour slots (vertex material byte 2): what tints the albedo, or what colour the surface emits when strength > 0. */
export const Slot = {
  /** The vertex colour alone. */
  NONE: 0,
  /** Instance tint. */
  TINT: 1,
  /** Instance emissive colour. */
  GLOW: 2,
  PRIMARY: 3,
  SECONDARY: 4,
  ACCENT: 5,
  DANGER: 6,
  WARM: 7,
} as const;
export const SLOTS = 8;
