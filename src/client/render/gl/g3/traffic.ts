/** Life in the city: cars on the street behind and in front of the course, flying traffic between the towers. */
import { STREET_Y } from "@/game/constants";
import type { FrameCtx } from "../frame";
import { ROAD_FAR, ROAD_NEAR } from "./city";
import type { Scene3 } from "./scene";

interface Lane {
  y: number;
  z: number;
  /** World units per second; negative drives towards -x. */
  speed: number;
  spacing: number;
  kinds: string[];
  scale: number;
  /** Slow vertical drift of flying lanes. */
  drift: number;
}

const GROUND_CARS = ["car_a", "car_b", "taxi", "van", "car_a", "truck", "bus", "taxi", "car_b", "scooter"];
const FLYERS = ["flyer_a", "flyer_b"];
const W = (ROAD_NEAR - ROAD_FAR) / 4;

const LANES: Lane[] = [
  { y: STREET_Y, z: ROAD_FAR + W * 0.5, speed: -330, spacing: 520, kinds: GROUND_CARS, scale: 0.62, drift: 0 },
  { y: STREET_Y, z: ROAD_FAR + W * 1.5, speed: -430, spacing: 640, kinds: GROUND_CARS, scale: 0.62, drift: 0 },
  { y: STREET_Y, z: ROAD_FAR + W * 2.5, speed: 460, spacing: 600, kinds: GROUND_CARS, scale: 0.62, drift: 0 },
  { y: STREET_Y, z: ROAD_FAR + W * 3.5, speed: 350, spacing: 500, kinds: GROUND_CARS, scale: 0.62, drift: 0 },
  { y: STREET_Y, z: 135, speed: 420, spacing: 700, kinds: GROUND_CARS, scale: 0.8, drift: 0 },
  { y: STREET_Y, z: 215, speed: -520, spacing: 820, kinds: GROUND_CARS, scale: 0.8, drift: 0 },
  { y: 560, z: -900, speed: 300, spacing: 900, kinds: FLYERS, scale: 0.9, drift: 14 },
  { y: 330, z: -1350, speed: -360, spacing: 900, kinds: FLYERS, scale: 1.1, drift: 20 },
  { y: 800, z: -1500, speed: 280, spacing: 760, kinds: FLYERS, scale: 1.1, drift: 16 },
  { y: 60, z: -2300, speed: 420, spacing: 1100, kinds: FLYERS, scale: 1.7, drift: 30 },
];

/** Paint colours, dark enough that lamps and reflections carry the shape. */
const PAINTS = [0xd8dce2, 0x5a6472, 0x8c2f3a, 0x2f5d8a, 0xc9a24a, 0x3c4048, 0x6f8f86, 0xb4b8c4];

export class Traffic {
  private readonly ids: number[][];

  constructor(private readonly scene: Scene3) {
    this.ids = LANES.map((l) => l.kinds.map((k) => scene.pack.find(k)));
  }

  update(f: FrameCtx): void {
    const sc = this.scene;
    const cam = sc.cam;
    const high = f.quality === "high";
    // The street is out of sight while the camera is high above it.
    const bottom = cam.cy + cam.halfH;
    for (let l = 0; l < LANES.length; l++) {
      const lane = LANES[l];
      if (!high && l % 2 === 1) continue;
      if (lane.drift === 0 && cam.planeY(lane.y - 120, lane.z) > bottom + 20) continue;
      const shift = lane.speed * f.time;
      const n0 = Math.floor((cam.minX(lane.z, 220) - shift) / lane.spacing) - 1;
      const n1 = Math.ceil((cam.maxX(lane.z, 220) - shift) / lane.spacing) + 1;
      for (let n = n0; n <= n1; n++) {
        const h = Math.imul(n * 31 + l * 7 + 11, 0x9e3779b1) >>> 0;
        if ((h & 7) < 2) continue;
        const x = n * lane.spacing + shift + ((h >>> 8) % 1000) * 0.0006 * lane.spacing;
        const ids = this.ids[l];
        const id = ids[(h >>> 4) % ids.length];
        const seed = ((h >>> 12) & 1023) / 1023;
        const dy = lane.drift > 0 ? Math.sin(f.time * 0.5 + seed * 40) * lane.drift + (seed - 0.5) * 120 : 0;
        const yaw = lane.speed > 0 ? 0 : Math.PI;
        const paint = PAINTS[(h >>> 18) % PAINTS.length];
        sc.instance(id, x, lane.y + dy, lane.z, lane.scale, yaw, 0, 0, seed < 0.5 ? f.theme.primary.hex : f.theme.secondary.hex, 1, paint, seed);
      }
    }
  }
}
