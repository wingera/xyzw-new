import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { Play, RefreshCw } from "lucide-react";
import type { RoleSummary } from "@xyzw/contracts";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { checkH5Client } from "@/features/game/h5Client";
import {
  checkH5FeatureAdditionConflicts,
  findH5PresetConflicts,
  formatH5ConflictLabel,
  missingH5Requirements,
  type H5ConflictPair,
} from "@/features/game/h5Features";
import { H5ScriptPicker } from "@/features/game/h5/H5ScriptPicker";
import {
  closeGameWindow,
  focusGameWindow,
  openGameWindow,
  useH5Window,
} from "@/features/game/h5Window";
import { useBinFilesQuery, useUpdateBinRoleMutation } from "@/features/tokens/api";
import { formatBinSourceLabel } from "@/features/tokens/binDisplay";
import { formatShanghaiDateTime } from "@/features/game/warAnalytics";
import { ApiClientError } from "@/lib/api-client";
import {
  useH5FeaturesQuery,
  useH5IdentityQuery,
  useH5PresetQuery,
  useH5StatusQuery,
  useSaveH5PresetMutation,
} from "@/features/game/api";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

interface Props {
  role: RoleSummary;
  onClose: () => void;
  closeOnLaunch?: boolean;
}

export function H5LaunchModalContent({
  role,
  onClose,
  closeOnLaunch = true,
}: Props) {
  const status = useH5StatusQuery(role.id);
  const binsQuery = useBinFilesQuery();
  const presetQuery = useH5PresetQuery(role.id);
  const featuresQuery = useH5FeaturesQuery(true);
  const savePresetMutation = useSaveH5PresetMutation(role.id);
  const linkFile = useUpdateBinRoleMutation();

  const [presetError, setPresetError] = useState<string | null>(null);
  const [pendingConflicts, setPendingConflicts] = useState<H5ConflictPair[]>([]);
  const [selectedBinId, setSelectedBinId] = useState("");
  const [notice, setNotice] = useState<{
    tone: "ok" | "info" | "danger";
    message: string;
  } | null>(null);

  const files = binsQuery.data?.items ?? [];
  const scannedRolesWithoutBin = binsQuery.data?.scannedRolesWithoutBin ?? [];
  const isScannedRoleWithoutBin = scannedRolesWithoutBin.some(
    (item) => item.roleId === role.id
  );

  // Automatically prefer the newest WeChat-direct-scanned BIN when multiple files exist
  // so users never have to confirm BINs manually before launching H5.
  const roleBins = useMemo(() => {
    const owned = files.filter((bin) => bin.roleId === role.id);
    return [...owned].sort((a, b) => {
      const aDirect = a.source === "wechat_direct_scan" ? 1 : 0;
      const bDirect = b.source === "wechat_direct_scan" ? 1 : 0;
      if (aDirect !== bDirect) return bDirect - aDirect;
      return Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt);
    });
  }, [files, role.id]);

  const unlinked = useMemo(
    () => files.filter((bin) => bin.roleId === null),
    [files]
  );
  const singleUnlinked = roleBins.length === 0 && unlinked.length === 1 ? unlinked[0] : undefined;

  const effectiveBinId = useMemo(() => {
    if (roleBins.length === 0) return undefined;
    if (selectedBinId && roleBins.some((bin) => bin.id === selectedBinId)) {
      return selectedBinId;
    }
    return roleBins[0]?.id;
  }, [roleBins, selectedBinId]);

  const client = useQuery({
    queryKey: ["game", "h5", "client"],
    queryFn: ({ signal }) => checkH5Client(signal),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const clientReady = client.isSuccess && !client.isFetching && client.data === null;

  const identity = useH5IdentityQuery(
    role.id,
    singleUnlinked ? { candidateId: singleUnlinked.id } : { binId: effectiveBinId },
    binsQuery.isSuccess && !binsQuery.isFetching
  );
  const account = identity.data;
  const gameWindow = useH5Window(role.id);

  const verified =
    !!effectiveBinId &&
    account?.state === "matched" &&
    account.binId === effectiveBinId &&
    !identity.isFetching &&
    !identity.isError &&
    binsQuery.isSuccess &&
    !binsQuery.isFetching;

  const canLinkSingle =
    Boolean(singleUnlinked) &&
    account?.state === "matched" &&
    account.binId === singleUnlinked?.id &&
    !identity.isFetching &&
    !identity.isError &&
    !binsQuery.isFetching &&
    !gameWindow?.active &&
    !linkFile.isPending;

  async function linkSingleUnlinked() {
    if (!canLinkSingle || !singleUnlinked) return;
    setNotice(null);
    try {
      await linkFile.mutateAsync({
        binId: singleUnlinked.id,
        roleId: role.id,
        requireH5Match: true,
      });
      setSelectedBinId(singleUnlinked.id);
    } catch (error) {
      setNotice({
        tone: "danger",
        message:
          error instanceof ApiClientError
            ? error.message
            : "关联启动文件失败，请重试。",
      });
      void binsQuery.refetch();
    }
  }

  const blocked = status.isError
    ? "无法读取 H5 启动状态。"
    : status.data
      ? {
          paused: "角色已暂停或处于防顶号时段。",
          busy: "角色正在执行任务或已开启游戏画面。",
          ready: "",
        }[status.data.state]
      : "正在检查 H5 启动状态…";

  const savedPresetIds = presetQuery.data?.enabled ?? [];
  const allFeatures = featuresQuery.data?.items ?? [];
  const missingRequirements = missingH5Requirements(savedPresetIds, allFeatures);
  const existingConflicts = findH5PresetConflicts(savedPresetIds, allFeatures);

  const preparing =
    binsQuery.isPending ||
    binsQuery.isFetching ||
    (Boolean(effectiveBinId) && identity.isFetching) ||
    status.isFetching ||
    client.isFetching ||
    presetQuery.isPending;

  const canLaunch =
    verified &&
    !blocked &&
    missingRequirements.length === 0 &&
    existingConflicts.length === 0 &&
    clientReady &&
    !savePresetMutation.isPending;

  function handleLaunch() {
    if (!canLaunch || !effectiveBinId) return;
    setNotice(null);
    openGameWindow(role.id, effectiveBinId, {
      name: role.name,
      server: role.server,
      enabled: presetQuery.data?.enabled,
    });
    if (closeOnLaunch) {
      onClose();
    }
  }

  async function saveNextPresetIds(next: string[]) {
    const missing = missingH5Requirements(next, allFeatures);
    if (missing.length) {
      setPresetError(missing.join("；"));
      return false;
    }
    try {
      await savePresetMutation.mutateAsync({ enabled: next });
      setPendingConflicts([]);
      return true;
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 409) {
        void featuresQuery.refetch();
        void presetQuery.refetch();
        setPresetError(
          `扩展配置有变化（409）：${error.message}。已刷新服务端清单和当前预设，请核对后再试。`
        );
        return false;
      }
      setPresetError(
        error instanceof ApiClientError
          ? error.message
          : "更新 H5 预设失败，请稍后重试。"
      );
      return false;
    }
  }

  async function handleToggleFeatureId(id: string) {
    setPresetError(null);
    setPendingConflicts([]);
    const exists = savedPresetIds.includes(id);
    if (!exists) {
      const conflicts = checkH5FeatureAdditionConflicts(
        id,
        savedPresetIds,
        allFeatures
      );
      if (conflicts.length > 0) {
        setPendingConflicts(conflicts);
        setPresetError(
          `无法同时启用：${conflicts.map(formatH5ConflictLabel).join("；")}。请先取消已选冲突项。`
        );
        return;
      }
    }
    const next = exists
      ? savedPresetIds.filter((item) => item !== id)
      : [...savedPresetIds, id];
    await saveNextPresetIds(next);
  }

  async function handleAddCustomId(id: string) {
    setPresetError(null);
    setPendingConflicts([]);
    const conflicts = checkH5FeatureAdditionConflicts(
      id,
      savedPresetIds,
      allFeatures
    );
    if (conflicts.length > 0) {
      setPendingConflicts(conflicts);
      setPresetError(
        `手填编号存在互斥冲突：${conflicts.map(formatH5ConflictLabel).join("；")}。`
      );
      return false;
    }
    return saveNextPresetIds([...savedPresetIds, id]);
  }

  async function handleRemovePresetId(id: string) {
    setPresetError(null);
    setPendingConflicts([]);
    await saveNextPresetIds(savedPresetIds.filter((item) => item !== id));
  }

  const refreshAllH5State = () => {
    setNotice(null);
    void binsQuery.refetch();
    void status.refetch();
    void identity.refetch();
    void client.refetch();
    void presetQuery.refetch();
    void featuresQuery.refetch();
  };

  return (
    <div className="space-y-3.5">
      {notice && <Alert tone={notice.tone}>{notice.message}</Alert>}

      {gameWindow?.active ? (
        <Alert tone="info" title="工作台内嵌游戏">
          {gameWindow.message} 收起面板或切换工作台页面时游戏会继续运行。
        </Alert>
      ) : (
        <>
          {gameWindow?.message && <Alert tone="info">{gameWindow.message}</Alert>}
          {blocked && <Alert tone="info">{blocked}</Alert>}
        </>
      )}

      {!clientReady && !client.isFetching && (
        <Alert tone="warn" title={client.data ?? "无法检查游戏入口。"}>
          <Button size="sm" variant="secondary" onClick={() => void client.refetch()}>
            重新检查
          </Button>
        </Alert>
      )}

      {/* Only surface BIN warnings when the role lacks a valid BIN or identity mismatches */}
      {binsQuery.isError ? (
        <Alert tone="danger">
          无法读取角色启动文件。
          <Button size="sm" variant="ghost" onClick={() => void binsQuery.refetch()}>
            重试
          </Button>
        </Alert>
      ) : !binsQuery.isFetching && roleBins.length === 0 ? (
        <Alert tone="warn" title="当前角色缺少可用启动文件（BIN）">
          <div className="mt-1.5 space-y-2 text-[12px]">
            <p>
              请先通过微信扫码或前往 BIN 仓库为「{role.name}」上传/关联启动文件后再启动。
            </p>
            <div className="flex flex-wrap gap-2">
              {canLinkSingle && (
                <Button
                  size="sm"
                  disabled={linkFile.isPending}
                  onClick={() => void linkSingleUnlinked()}
                >
                  {linkFile.isPending ? "正在关联…" : "一键关联已匹配 BIN"}
                </Button>
              )}
              <Button size="sm" variant="secondary" asChild>
                <Link to={`/workspace/tokens?tab=bins&roleId=${encodeURIComponent(role.id)}`}>
                  {isScannedRoleWithoutBin ? "去 BIN 仓库补传" : "打开 BIN 仓库"}
                </Link>
              </Button>
              <Button size="sm" variant="ghost" onClick={refreshAllH5State}>
                <RefreshCw className="h-3.5 w-3.5" />
                刷新
              </Button>
            </div>
          </div>
        </Alert>
      ) : (
        effectiveBinId &&
        !identity.isFetching &&
        (identity.isError || (account && account.state !== "matched")) && (
          <Alert tone="warn" title="当前关联的 BIN 与角色身份不匹配">
            <div className="mt-1.5 space-y-2 text-[12px]">
              {roleBins.length > 1 && (
                <select
                  aria-label="切换备用启动文件"
                  value={effectiveBinId}
                  disabled={gameWindow?.active}
                  onChange={(event) => setSelectedBinId(event.target.value)}
                  className="h-9 w-full rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-panel)] px-3 text-[13px] text-[var(--ink-primary)]"
                >
                  {roleBins.map((bin) => (
                    <option key={bin.id} value={bin.id}>
                      {formatBinSourceLabel(bin.source)
                        ? `[${formatBinSourceLabel(bin.source)}] `
                        : ""}
                      {bin.filename} ({formatBytes(bin.sizeBytes)} ·{" "}
                      {formatShanghaiDateTime(bin.uploadedAt)})
                    </option>
                  ))}
                </select>
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" asChild>
                  <Link to={`/workspace/tokens?tab=bins&roleId=${encodeURIComponent(role.id)}`}>
                    前往 BIN 仓库核对
                  </Link>
                </Button>
                <Button size="sm" variant="ghost" onClick={refreshAllH5State}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  重新检测
                </Button>
              </div>
            </div>
          </Alert>
        )
      )}

      <H5ScriptPicker
        features={allFeatures}
        enabledIds={savedPresetIds}
        disabled={savePresetMutation.isPending || gameWindow?.active}
        isLoading={featuresQuery.isPending}
        isError={presetQuery.isError}
        featuresError={featuresQuery.isError}
        presetError={presetError}
        existingConflicts={existingConflicts}
        pendingConflicts={pendingConflicts}
        missingRequirements={missingRequirements}
        onToggleFeature={(id) => void handleToggleFeatureId(id)}
        onAddCustomId={handleAddCustomId}
        onRemoveId={(id) => void handleRemovePresetId(id)}
        onClearAll={() => {
          setPresetError(null);
          setPendingConflicts([]);
          void saveNextPresetIds([]);
        }}
      />

      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
        {closeOnLaunch && !gameWindow?.active && (
          <Button asChild variant="secondary" className="hidden sm:inline-flex">
            <Link
              to={`/workspace/game/${encodeURIComponent(role.id)}?display=window`}
              target="_blank"
              rel="noopener noreferrer"
            >
              新窗口打开
            </Link>
          </Button>
        )}
        <Button variant="secondary" onClick={onClose}>
          {closeOnLaunch ? (gameWindow?.active ? "收起" : "取消") : "返回角色列表"}
        </Button>
        {gameWindow?.active ? (
          <>
            <Button variant="secondary" onClick={() => closeGameWindow(role.id)}>
              结束游戏
            </Button>
            <Button
              onClick={() => {
                focusGameWindow(role.id);
                if (closeOnLaunch) onClose();
              }}
            >
              展开游戏画面
            </Button>
          </>
        ) : (
          <Button disabled={!canLaunch} onClick={handleLaunch}>
            <Play className="h-4 w-4" />
            {preparing ? "准备中…" : "启动游戏"}
          </Button>
        )}
      </div>
    </div>
  );
}
