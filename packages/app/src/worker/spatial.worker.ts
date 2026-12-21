/// <reference lib="webworker" />

import init, {
  contourPolygonsFromGrid,
  isolinesFromGrid,
  lerpGridFrames,
  sampleGridBilinear,
  spatialCoreVersion,
} from "@cosmkiwi/edge-spatial-wasm/web";
import type { WorkerRequest, WorkerResponse } from "./protocol.ts";
import { createSpatialWorkerController } from "./spatial-controller.ts";

const controller = createSpatialWorkerController(
  {
    init,
    spatialCoreVersion,
    lerpGridFrames,
    sampleGridBilinear,
    isolinesFromGrid,
    contourPolygonsFromGrid,
  },
  (msg: WorkerResponse, transfers: Transferable[] = []) => {
    self.postMessage(msg, transfers);
  },
);

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  void controller.enqueue(event.data);
};
