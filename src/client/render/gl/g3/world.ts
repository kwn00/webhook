/**
 * The 3D world of a level: owns the scene, builds the city, and poses
 * everything that moves. The renderer calls it once the asset files are
 * there; until then (or if they never arrive) the 2D layers draw the city.
 *
 *   setLevel(level, theme)     static city, structures, lights
 *   update(f, actors)          after the 2D layers updated (it reads their rigs)
 *   renderShadows / beginTarget / draw / resolve    see scene.ts
 */
import { STREET_Y } from "@/game/constants";
import type { Level } from "@/game/level";
import type { Quality } from "../../../types";
import type { FrameCtx, RenderCtx } from "../frame";
import type { Actors } from "../layers/actors";
import type { GLTheme } from "../theme";
import type { GfxAssets } from "./assets";
import { buildCity } from "./city";
import { CourseActors, buildStructures } from "./course";
import { HeroPose, ScarfPose } from "./hero";
import { LightSet } from "./lights";
import { applyLook, lin3 } from "./look";
import { Scene3 } from "./scene";
import { Traffic } from "./traffic";

const MAX_GHOST_MODELS = 6;

export class World3 {
  readonly scene: Scene3;
  readonly hero: HeroPose;
  private readonly scarf: ScarfPose;
  private readonly ghosts: HeroPose[] = [];
  private readonly course: CourseActors;
  private readonly traffic: Traffic;
  private fixed = new LightSet();
  private swayX = 0;
  private swayY = 0;

  constructor(rc: RenderCtx, assets: GfxAssets) {
    this.scene = new Scene3(rc, assets);
    const pack = this.scene.pack;
    this.hero = new HeroPose(pack, "hero");
    if (!this.hero.ready) throw new Error("the mesh pack has no courier");
    this.scarf = new ScarfPose(pack);
    const lod = pack.find("hero_lod") >= 0 ? "hero_lod" : "hero";
    for (let i = 0; i < MAX_GHOST_MODELS; i++) this.ghosts.push(new HeroPose(pack, lod));
    this.course = new CourseActors(this.scene);
    this.traffic = new Traffic(this.scene);
  }

  setQuality(q: Quality): void {
    this.scene.setQuality(q);
  }

  setLevel(level: Level, theme: GLTheme): void {
    const sc = this.scene;
    sc.clearStatic();
    this.fixed = new LightSet();
    applyLook(sc.look, theme);
    const sets = buildCity({ level, theme, pack: sc.pack, lights: this.fixed });
    sc.addStatic(buildStructures(level, theme, sc.pack, this.fixed));
    for (const s of sets) sc.addStatic(s);
    this.fixed.finish();
    this.course.setLevel(level);
    this.swayX = this.swayY = 0;
  }

  update(f: FrameCtx, actors: Actors): void {
    const sc = this.scene;
    const p = f.frame.player;
    const th = f.theme;
    // The eye drifts against the motion: the layers of the city slide past each other a little more at speed.
    const k = 1 - Math.exp(-f.dt * 2.2);
    this.swayX += (-Math.max(-1, Math.min(1, p.vx / 2200)) * 70 - this.swayX) * k;
    this.swayY += (Math.max(-1, Math.min(1, p.vy / 2200)) * 34 - this.swayY) * k;
    sc.look.lightning = f.env.lightning;
    sc.begin(f, this.swayX, this.swayY);
    const lights = sc.lights;
    const v = f.view;

    if (!p.respawning) {
      const rig = actors.player;
      if (this.hero.ready && rig.live) {
        this.hero.pose(rig, sc.cam);
        const c = lin3(th.primary);
        const spawn = actors.spawnGlow;
        const h = this.hero.draw;
        h.tint[0] = h.tint[1] = h.tint[2] = 1;
        // Alpha above 1 is the strength of the rim that separates the courier from the city.
        h.tint[3] = 1.7 + 2.5 * spawn;
        h.glow[0] = c[0];
        h.glow[1] = c[1];
        h.glow[2] = c[2];
        h.glow[3] = 1 + spawn;
        // Never thinner than about 0.8 CSS px, so the figure holds up on a phone without turning into a blob of light.
        h.outline = Math.max(0.6, 0.8 / v.zoom);
        h.outlineColor[0] = 0.12 + 0.88 * th.primary.r;
        h.outlineColor[1] = 0.12 + 0.88 * th.primary.g;
        h.outlineColor[2] = 0.12 + 0.88 * th.primary.b;
        h.outlineColor[3] = 1.15 + 2 * spawn;
        sc.skin(h);
        if (this.scarf.ready) {
          this.scarf.pose(rig.scarf, sc.cam, this.hero.knotX, this.hero.knotY, this.hero.knotZ, f.t, 0.25);
          const s = lin3(th.secondary);
          const d = this.scarf.draw;
          d.tint[0] = c[0] * 0.2 + s[0] * 0.8;
          d.tint[1] = c[1] * 0.2 + s[1] * 0.8;
          d.tint[2] = c[2] * 0.2 + s[2] * 0.8;
          d.tint[3] = 1.4;
          d.glow[0] = s[0];
          d.glow[1] = s[1];
          d.glow[2] = s[2];
          d.glow[3] = 1;
          sc.skin(d);
        }
      }
      // Lights the surroundings more than the courier: it sits low and in front, away from the body.
      lights.point(p.x, p.y + 46, 74, 190 + 110 * f.speedSmooth, th.primary, 0.5 + 0.4 * f.speedSmooth + 2 * actors.spawnGlow);
      if (p.hooked) lights.point(p.hookX, p.hookY + 6, 30, 170, p.ledge ? th.accent : th.primary, 1.8);
    }
    // The laser over the street.
    lights.line(v.x0 - 300, STREET_Y - 6, 4, v.x1 + 300, STREET_Y - 6, 4, 330 + 150 * f.danger, th.danger, 2.4 + 2 * f.danger);

    this.course.update(f);
    let used = 0;
    const list = f.frame.ghosts;
    for (let i = 0; i < list.length && used < this.ghosts.length; i++) {
      const g = actors.ghostRig(list[i].id);
      if (!g || !g.drawn || !this.ghosts[used].ready) continue;
      const a = list[i].alpha * actors.clearance(f, list[i].x, list[i].y);
      if (a < 0.03) continue;
      const m = this.ghosts[used++];
      m.pose(g.rig, sc.cam);
      const d = m.draw;
      const r = Math.pow(((g.color >> 16) & 255) / 255, 2.2);
      const gr = Math.pow(((g.color >> 8) & 255) / 255, 2.2);
      const b = Math.pow((g.color & 255) / 255, 2.2);
      d.tint[0] = r;
      d.tint[1] = gr;
      d.tint[2] = b;
      d.tint[3] = Math.min(0.9, a * 0.9);
      d.glow[0] = r;
      d.glow[1] = gr;
      d.glow[2] = b;
      d.glow[3] = 1;
      sc.skin(d);
    }
    this.traffic.update(f);
    lights.addSet(this.fixed, sc.cam, f.time);
    sc.finish(f);
  }

  dispose(): void {
    this.scene.dispose();
  }
}
