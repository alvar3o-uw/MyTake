import { initBotId } from "botid/client/core";
import { demoMethod, demoPath } from "./lib/demo-path";

initBotId({ protect: [{ path: demoPath, method: demoMethod }] });
