/** Works out the contour GeoJSON (lib/heat-contours) off the main thread. */
import { heatContours, paletteColorOf, type BandPalette, type HeatContourInput } from "./heat-contours";

self.onmessage = (e: MessageEvent<{ id: number; input: HeatContourInput; palette: BandPalette }>) => {
  const { id, input, palette } = e.data;
  try {
    (self as unknown as Worker).postMessage({ id, result: heatContours(input, paletteColorOf(palette)) });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: String(err) });
  }
};
