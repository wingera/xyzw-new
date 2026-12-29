import {
  getResourceBatchReasonMeta,
  isActiveResourceBatchStatus,
  isResourceBatchStartLocked,
  type ResourceBatchController,
  type ResourceBatchViewState,
} from "../resourceBatches";

export function arenaCooldownText(until: number, now: number): string | null {
  const seconds = Math.ceil((until - now) / 1000);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return [Math.floor(seconds / 60), seconds % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

export function arenaBatchStatus(
  state: ResourceBatchViewState,
  roleId: string,
) {
  const current =
    state.roleId === roleId && state.batch?.roleId === roleId
      ? state.batch
      : null;
  const batch = current?.action.actionId === "arena" ? current : null;
  const running = !!batch && isActiveResourceBatchStatus(batch.status);
  const stopping = running && (state.stopping || batch.status === "stopping");
  const otherActive =
    !!current && !batch && isActiveResourceBatchStatus(current.status);
  const reason = batch && getResourceBatchReasonMeta(batch);
  const line = batch?.lines[0];
  const result =
    !running && line && reason
      ? `${reason.title}。已确认 ${line.completed} 场，待核对 ${line.unconfirmed} 场，未发送 ${line.remaining} 场。` +
        (batch.reason === "lineup_unconfirmed"
          ? "请先检查当前阵容。"
          : line.unconfirmed
            ? "请先核对战报，剩余场次不会自动补打。"
            : "")
      : null;
  return {
    running,
    stopping,
    otherActive,
    result,
    locked: state.roleId !== roleId || isResourceBatchStartLocked(state),
    // When reopening an interrupted run, don't log back into the game
    // just to populate the overview. The player can refresh explicitly.
    canAutoRefresh:
      !isResourceBatchStartLocked(state) &&
      !state.error &&
      (!batch || batch.status === "completed"),
  };
}

export async function stopArenaBatch(
  controller: ResourceBatchController,
  roleId: string,
) {
  const before = controller.getState();
  const status = arenaBatchStatus(before, roleId);
  if (!status.running || status.stopping) return;
  // While a stop POST is outstanding the shared controller suspends
  // polling. A stalled connection must not leave both controls locked.
  const timeout = setTimeout(() => {
    const live = controller.getState();
    if (
      live.roleId === roleId &&
      live.batch?.batchId === before.batch?.batchId &&
      live.stopping
    )
      void controller.loadLatest();
  }, 10_000);
  const accepted = await controller
    .stopCurrentBatch()
    .finally(() => clearTimeout(timeout));
  const after = controller.getState();
  if (
    accepted ||
    after.roleId !== roleId ||
    after.batch?.batchId !== before.batch?.batchId
  )
    return;
  // A conflict can mean the worker already exited. Read the same batch,
  // without sending another write or abandoning an unresolved start.
  if (after.errorStatus === 409 && !after.stopping) await controller.pollNow();
  else if (after.stopping) await controller.loadLatest();
}
