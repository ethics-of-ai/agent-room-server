import { LanguageServiceError } from "./errors";
import type { ServiceInstance } from "./hostTypes";
import type { LanguageServiceLimits } from "./limits";

/**
 * Checks the process caps before the host starts one more instance. An instance whose process
 * is still closing counts against the caps, so the live child processes never pass them.
 *
 * Returns undefined when there is room now. Otherwise it starts closing the least recently
 * used idle instance, or finds the closes already under way, and returns a promise that
 * settles when they finish. The caller checks again after it. It throws `process_limit` when
 * nothing idle or closing could make room.
 */
export function makeRoomForInstance(input: {
  workspaceId: string;
  limits: LanguageServiceLimits;
  live: Iterable<ServiceInstance>;
  closing: ReadonlyMap<ServiceInstance, Promise<void>>;
  dispose: (instance: ServiceInstance) => Promise<void>;
}): Promise<void> | undefined {
  const live = [...input.live];
  const counted = [...live, ...input.closing.keys()];
  const inWorkspace = counted.filter((instance) => instance.workspaceId === input.workspaceId);
  const overGlobal = counted.length >= input.limits.maxProcesses;
  const overWorkspace = inWorkspace.length >= input.limits.maxProcessesPerWorkspace;
  if (!overGlobal && !overWorkspace) return undefined;
  const scope = (instance: ServiceInstance): boolean =>
    !overWorkspace || instance.workspaceId === input.workspaceId;
  const victim = live
    .filter((instance) => scope(instance) && instance.documents.size === 0
      && instance.pendingDocuments === 0 && instance.outstanding.size === 0)
    .sort((left, right) => (left.idleSince ?? 0) - (right.idleSince ?? 0))[0];
  if (victim) return input.dispose(victim).catch(() => undefined);
  const waiting = [...input.closing].filter(([instance]) => scope(instance)).map(([, closed]) => closed);
  if (waiting.length === 0) throw new LanguageServiceError("process_limit", "Language-service process limit reached");
  return Promise.allSettled(waiting).then(() => undefined);
}
