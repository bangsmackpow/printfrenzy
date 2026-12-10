import handler from "./.open-next/worker.js";
import { runScheduledMaintenance } from "./src/utils/maintenance";

export {
  DOQueueHandler,
  DOShardedTagCache,
  BucketCachePurge,
} from "./.open-next/worker.js";

const worker = {
  fetch: handler.fetch,
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduledMaintenance(controller, env));
  },
};

export default worker;
