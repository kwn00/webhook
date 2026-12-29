/**
 * Simulation constants. Everything in src/game is shared between the browser
 * and the link previews of the server, so it must stay deterministic:
 * only + - * / Math.sqrt Math.abs Math.min Math.max Math.floor Math.round,
 * never Math.sin/cos/pow/hypot/exp/random or Date in the simulation path.
 *
 * Changing any value that affects physics or generation MUST bump SIM_VERSION,
 * otherwise stored ghosts stop replaying correctly.
 */

export const SIM_VERSION = 3;

/** Fixed simulation rate. */
export const TICK_RATE = 120;
export const DT = 1 / TICK_RATE;

/** Hard cap on a single run: 3 minutes. */
export const MAX_RUN_TICKS = TICK_RATE * 180;
/** Hard cap on recorded input events per run. */
export const MAX_EVENTS = 6000;

// World layout (units ~ pixels at zoom 1, y grows downward).
export const STREET_Y = 1500; // falling below this = fall / respawn
export const BUILDING_BOTTOM = 2200; // buildings extend down past the street
export const COURSE_LENGTH = 26000; // approx finish gate x

// Player
export const PLAYER_RADIUS = 11;
export const GRAVITY = 1900;
/** Quadratic air drag coefficient (a = -k * v * |v|). */
export const AIR_DRAG = 0.00011;
export const MAX_SPEED = 2600;
/** Rooftop friction: fraction of horizontal speed kept per second (applied per tick). */
export const GROUND_FRICTION_PER_TICK = 0.985;
/**
 * Tops of floating structures are slick and tilt gently forward: whoever comes
 * to rest there slides off the right end (at most this fast, units / s) instead
 * of getting stranded.
 */
export const SLICK_SLIDE_SPEED = 200;
export const SLICK_SLIDE_ACCEL = 400;

// Grapple
export const HOOK_RANGE = 640;
/** Anchors (drones) are easier to hit: the ray counts as a hit within this distance. */
export const ANCHOR_HIT_RADIUS = 36;
export const ANCHOR_RADIUS = 14;
/** Rope reels in while held (units / s). */
export const REEL_SPEED = 170;
export const MIN_ROPE = 90;
/** Hooks that catch a roof edge (top face or wall within this of the top) become ledge zips. */
export const LEDGE_GRAB = 140;
/** Ledge zips reel fast and vault you onto the roof. */
export const LEDGE_REEL_SPEED = 720;
export const LEDGE_VAULT_DIST = 30;
/** Side hits this close to a roof top are corrected into landings. */
export const MANTLE = 16;
/** Max tangential speed gain per tick from reeling (angular momentum). */
export const MAX_REEL_GAIN_PER_TICK = 1.012;
/**
 * Kick toward the hook for a shot fired while touching a roof or a floating
 * top, at any speed: from a standstill it gets you going, and brushing a roof
 * in full flight and hooking again at once is a deliberate speed technique.
 */
export const GROUND_YANK = 640;
/** Ticks before another shot after a miss. */
export const MISS_COOLDOWN = 9;
/** Auto-aim re-fire delay while held and not attached (counted after the miss cooldown). */
export const AUTO_REFIRE_TICKS = 6;

// Boost rings
export const RING_RADIUS = 58;
export const RING_BOOST_MULT = 1.18;
export const RING_BOOST_ADD = 140;

// Falls
/** Frozen ticks after a fall before respawning at the last roof passed. */
export const RESPAWN_TICKS = 48;

/** Max manual aim offset per axis in recorded inputs. */
export const AIM_CLAMP = 4000;
