"""The courier's scarf: a skinned ribbon whose 14 bones follow the simulated strand (see g3/hero.ts ScarfPose)."""
import numpy as np

from lib.model import M, Model

BONE = 14.4  # one bone, in the courier's modelling scale (4x world units)
N = 14
BONES = {
    "scarf": [
        {"name": f"s{i}", "parent": i - 1, "head": [i * BONE, 0, 0], "tail": [(i + 1) * BONE, 0, 0]} for i in range(N)
    ]
}


def build():
    rows = (N - 1) * 3 + 1
    cols = 7
    # Cross-section: a softly folded band with rounded edges (y = half width, z = fold).
    across = np.linspace(-1, 1, cols)
    ring = [(a, 0.9) for a in across] + [(a, -0.9) for a in across[::-1]]
    pts, uvs, weights, bones, cols_out = [], [], [], [], []
    for r in range(rows):
        u = r / (rows - 1)
        x = u * (N - 1) * BONE
        half = (11.5 - 4.5 * u) * (1 + 0.28 * np.sin(min(1, u * 3.2) * np.pi)) * (0.55 + 0.45 * min(1, u * 6))
        b = min(N - 2, int(u * (N - 1)))
        f = u * (N - 1) - b
        for a, side in ring:
            fold = 2.6 * np.sin(a * 5.2 + u * 9) * (0.4 + 0.6 * u)
            pts.append((x, a * half, fold + side * (1 - 0.7 * abs(a))))
            bones.append((b, b + 1, 0, 0))
            weights.append((1 - f, f, 0, 0))
            hem = 0.62 if abs(a) > 0.9 else 1.0
            cols_out.append(0.86 * hem * (1.0 - 0.12 * (r % 2)))
    n = len(ring)
    tris = []
    for r in range(rows - 1):
        for k in range(n):
            a, b = r * n + k, r * n + (k + 1) % n
            c, d = a + n, b + n
            tris += [(a, c, b), (b, c, d)]
    for base, flip in ((0, False), ((rows - 1) * n, True)):
        for k in range(1, n - 1):
            t = (base, base + k, base + k + 1)
            tris.append(t[::-1] if flip else t)
    P = np.array(pts, float)
    T = np.array(tris)
    # Smooth normals.
    fn = np.cross(P[T[:, 1]] - P[T[:, 0]], P[T[:, 2]] - P[T[:, 0]])
    vn = np.zeros_like(P)
    for k in range(3):
        np.add.at(vn, T[:, k], fn)
    centre = P.copy()
    centre[:, 1:] = 0
    if (np.sum(vn * (P - centre), 1)).mean() < 0:
        T = T[:, ::-1]
        vn = -vn
    vn /= np.maximum(np.linalg.norm(vn, axis=1, keepdims=True), 1e-9)
    idx = T.reshape(-1)
    m = Model("scarf")
    skinned(m, P[idx], vn[idx], np.array(cols_out)[idx], np.array(bones)[idx], np.array(weights)[idx])
    m.data = {"length": BONE}


def skinned(m, pos, nrm, shade, bone, weight):
    from lib.model import REGISTRY

    key = M("cloth", (0.8, 0.8, 0.8), slot="tint").key
    n = len(pos)
    m.parts.append({
        "pos": pos, "nrm": nrm, "uv": np.zeros((n, 2)), "key": key,
        "col": np.repeat(shade[:, None], 3, 1), "ao": np.ones(n),
        "bone": bone.astype(int), "weight": np.round(weight * 255).astype(int),
    })
    REGISTRY.append(m)
