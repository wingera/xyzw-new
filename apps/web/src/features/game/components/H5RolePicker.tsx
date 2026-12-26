import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { useRolesQuery } from "@/features/tokens/api";
import { H5LaunchModalContent } from "@/features/tokens/components/quick-actions/H5LaunchModalContent";
import type { H5WindowState } from "../h5Window";

export function H5RolePicker({
  sessions,
  close,
}: {
  sessions: H5WindowState[];
  close: () => void;
}) {
  const roles = useRolesQuery();
  const [search, setSearch] = useState("");
  const [selected, select] = useState<string[]>([]);
  const [queue, setQueue] = useState<string[]>([]);
  const list = roles.data?.items ?? [];
  const role = list.find((r) => r.id === queue[0]);
  const filtered = list.filter((r) =>
    (r.name + " " + r.server)
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const advance = () => {
    if (queue.length > 1) setQueue(queue.slice(1));
    else close();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={role ? "启动 H5 · " + role.name : "添加角色"}
      description={
        role
          ? "勾选要启用的 H5 脚本并启动，剩余 " + queue.length + " 个角色"
          : "从当前账号选择要打开的游戏角色"
      }
    >
      {role ? (
        <H5LaunchModalContent role={role} key={role.id} onClose={advance} />
      ) : (
        <div className="space-y-3">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索角色名称或区服"
            aria-label="搜索角色名称或区服"
          />
          {roles.isError && (
            <Button variant="secondary" onClick={() => void roles.refetch()}>
              重新加载角色
            </Button>
          )}
          <div className="max-h-80 divide-y divide-[var(--border-subtle)] overflow-y-auto">
            {filtered.map((item) => {
              const opened = sessions.some((s) => s.roleId === item.id);
              return (
                <label
                  key={item.id}
                  className="flex min-h-12 items-center gap-3 text-sm"
                >
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--accent-primary)]"
                    disabled={opened}
                    checked={opened || selected.includes(item.id)}
                    onChange={(e) =>
                      select(
                        e.target.checked
                          ? [...selected, item.id]
                          : selected.filter((id) => id !== item.id),
                      )
                    }
                  />
                  <span className="min-w-0 flex-1 truncate">
                    {item.name} · {item.server}
                  </span>
                  {opened && (
                    <span className="text-xs text-[var(--ink-muted)]">
                      已打开
                    </span>
                  )}
                </label>
              );
            })}
            {!filtered.length && (
              <p className="py-3 text-sm">
                {roles.isPending ? "正在读取角色…" : "没有匹配的角色"}
              </p>
            )}
          </div>
          <Button
            className="w-full"
            disabled={!selected.length}
            onClick={() => setQueue(selected)}
          >
            打开 {selected.length} 个角色
          </Button>
        </div>
      )}
    </Dialog>
  );
}
