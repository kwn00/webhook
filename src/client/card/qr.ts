/** The QR code of the story card. */
import { encode } from "uqr";
import type { Ctx } from "./canvas";

/** Side of the code with its quiet zone, in pixels of the card. */
export const QR_BOX = 400;
/** Free squares around the code. */
const QUIET = 3;
/** Smaller squares are not read reliably off a phone's screen, least of all after a chat has shrunk the picture. */
const MIN_SQUARE = 5;

export interface QrPlan {
  /** Whether it carries the run, or only leads to the city. */
  run: boolean;
  /** Squares per side, without the quiet zone. */
  size: number;
  /** Pixels per square. */
  square: number;
  data: boolean[][];
}

function plan(address: string, run: boolean): QrPlan {
  const { size, data } = encode(address, { ecc: "L", border: 0 });
  return { run, size, square: Math.floor(QR_BOX / (size + 2 * QUIET)), data };
}

/** The address of the run if its code can be scanned, or else the one of the city. */
export function planQr(runAddress: string | null, cityAddress: string): QrPlan {
  if (runAddress !== null) {
    try {
      const code = plan(runAddress, true);
      if (code.square >= MIN_SQUARE) return code;
    } catch {
      // Too long for any code.
    }
  }
  return plan(cityAddress, false);
}

/** Returns the side it took: whole pixels per square, so a little less than QR_BOX. */
export function drawQr(c: Ctx, code: QrPlan, x: number, y: number): number {
  const { square, size, data } = code;
  const side = (size + 2 * QUIET) * square;
  c.fillStyle = "#ffffff";
  c.beginPath();
  c.roundRect(x, y, side, side, square * 2);
  c.fill();
  c.fillStyle = "#0a0618";
  data.forEach((row, i) =>
    row.forEach((dark, j) => {
      if (dark) c.fillRect(x + (j + QUIET) * square, y + (i + QUIET) * square, square, square);
    }),
  );
  return side;
}
