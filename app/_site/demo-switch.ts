import { isDemoEnabled } from "@/lib/demo-path";

/** Whether Try the Demo shows (AC17), read once the request's search params are in: that makes it a request-time
 *  read, so DEMO_ENABLED is the running server's, never baked into a prerendered page. The pages pass the promise
 *  down; the button streams in behind its own Suspense. */
export function demoSwitch(request: Promise<unknown>) {
  return request.then(() => isDemoEnabled());
}
