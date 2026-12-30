import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import type { CreateLineupPayload } from "../api";
import type { TeamsData } from "../cloudLineupReview";
import { TeamFormationGrid } from "../components/LineupFormationBoard";
import { LineupEquipmentDetails } from "./LineupEquipmentDetails";

const SCENARIO_OPTIONS = ["推图", "爬塔", "盐场", "竞技场", "Boss"] as const;
export type CaptureSlot = Extract<CreateLineupPayload, { teamId: number }>;

interface Props {
  currentTeams: TeamsData;
  busy: boolean;
  saving: boolean;
  onSave: (input: CaptureSlot) => void;
}

export function LineupSaveForm({ currentTeams, busy, saving, onSave }: Props) {
  const [saveSlot, setSaveSlot] = useState(currentTeams.active);
  const [newName, setNewName] = useState("");
  const [scenario, setScenario] = useState<CaptureSlot["scenario"]>("推图");
  const saveTarget = currentTeams.items.find((t) => t.teamId === saveSlot);
  const disabled = busy || saving;
  const submit = () => {
    if (disabled || !saveTarget?.heroes.length) return;
    const name = newName.trim() || `${saveSlot}号槽-${scenario}`;
    onSave({ name, scenario, teamId: saveSlot });
  };

  return (
    <div className="space-y-2.5 rounded-[10px] border border-[var(--border-subtle)] bg-[var(--surface-tinted)] p-3 dark:border-[var(--border-subtle)] dark:bg-[var(--surface-canvas)]">
      <div className="grid grid-cols-6 gap-1">
        {[1, 2, 3, 4, 5, 6].map((slot) => {
          const isSelectedSlot = saveSlot === slot;
          return (
            <button
              key={slot}
              type="button"
              aria-pressed={isSelectedSlot}
              disabled={disabled}
              onClick={() => setSaveSlot(slot)}
              className={`h-8 rounded-[7px] border text-[11px] font-semibold transition-colors cursor-pointer ${
                isSelectedSlot
                  ? "border-[var(--status-ok)] bg-[var(--accent-primary-soft)] text-[var(--status-ok)]"
                  : "border-[var(--border-subtle)] bg-white text-[var(--ink-secondary)] hover:bg-[var(--surface-tinted)]"
              }`}
            >
              {slot}号槽
            </button>
          );
        })}
      </div>
      {!saveTarget?.heroes.length ? (
        <p className="text-xs text-[var(--ink-muted)]">
          该槽位没有可保存的阵容。
        </p>
      ) : (
        saveSlot !== currentTeams.active && (
          <div className="space-y-2">
            <p className="text-xs text-[var(--ink-secondary)]">
              待保存的 {saveSlot} 号槽
            </p>
            <TeamFormationGrid snapshot={saveTarget} compact />
          <LineupEquipmentDetails snapshot={saveTarget} />
          </div>
        )
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          value={newName}
          disabled={disabled}
          onChange={(e) => setNewName(e.target.value)}
          aria-label="阵容名称"
          placeholder={`输入 ${saveSlot} 号槽阵容名称（可选）`}
          className="flex-1 min-w-[140px] bg-white"
        />
        <select
          aria-label="阵容场景"
          disabled={disabled}
          value={scenario}
          onChange={(e) =>
            setScenario(e.target.value as (typeof SCENARIO_OPTIONS)[number])
          }
          className="h-9 rounded-[8px] border border-[var(--border-strong)] bg-white px-2.5 text-[12px] text-[var(--ink-primary)]"
        >
          {SCENARIO_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
        <Button
          type="button"
          size="sm"
          disabled={!saveTarget?.heroes.length || disabled}
          onClick={submit}
        >
          {saving ? "采集中..." : "确认保存"}
        </Button>
      </div>
    </div>
  );
}
