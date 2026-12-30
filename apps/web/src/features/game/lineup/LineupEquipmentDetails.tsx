import { ChevronDown, LockKeyhole } from "lucide-react";
import { quenchPalette, type TeamSnapshot } from "@xyzw/contracts";
import { formatHeroLabel } from "@xyzw/shared";

export function LineupEquipmentDetails({
  snapshot,
}: {
  snapshot: TeamSnapshot;
}) {
  const heroes = snapshot.heroes.flatMap((hero) => {
    if (!hero.equipmentAnchors) return [];
    const palette = quenchPalette(hero.equipmentAnchors);
    const faces = Object.entries(hero.equipmentAnchors).flatMap(
      ([part, sides]) =>
        (["primary", "secondary"] as const).flatMap((side, index) => {
          const lines = sides[side];
          return lines?.length ? [{ part, index, lines }] : [];
        }),
    );
    const lines = faces.flatMap((face) => face.lines);
    return [
      {
        heroId: hero.heroId,
        faces,
        palette,
        red: lines.filter((l) => l.colorId >= palette.red).length,
        orange: lines.filter((l) => l.colorId === palette.orange).length,
      },
    ];
  });
  if (!heroes.length) return null;
  return (
    <details className="group min-w-0 rounded-[8px] bg-[var(--surface-tinted)] text-[12px] text-[var(--ink-secondary)]">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2">
        <span className="font-semibold text-[var(--ink-primary)]">
          装备洗练
        </span>
        <span className="ml-auto text-[var(--ink-muted)]">
          已记录 {heroes.length} 名武将
        </span>
        <ChevronDown
          aria-hidden
          className="h-3.5 w-3.5 group-open:rotate-180"
        />
      </summary>
      <div className="space-y-3 px-3 pb-3">
        <p className="text-[11px] text-[var(--ink-muted)]">
          按两面合计，仅用于辨认装备。替换不会重洗属性。
        </p>
        {heroes.map(({ heroId, faces, red, orange, palette }) => (
          <div
            key={heroId}
            className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-1">
              <strong>{formatHeroLabel(heroId)}</strong>
              <span className="tabular-nums">
                红 {red} 条 · 橙 {orange} 条
              </span>
            </div>
            {faces.map(({ part, index, lines }) => (
              <div
                className="flex flex-wrap gap-x-3 gap-y-0.5"
                key={part + "-" + index}
              >
                <span className="text-[var(--ink-muted)]">
                  部位 {part} · 第 {index + 1} 面
                </span>
                <div className="min-w-0 flex-1 basis-56 space-y-0.5">
                  {lines.map((line) => (
                    <p key={line.slot} className="flex flex-wrap items-center gap-x-2 tabular-nums">
                      <span>
                        槽 {line.slot} ·{" "}
                        {line.colorId >= palette.red
                          ? "红"
                          : line.colorId === palette.orange
                            ? "橙"
                            : `色阶 ${line.colorId}`}
                      </span>
                      {line.attrId !== undefined && <span>属性 #{line.attrId}</span>}
                      {line.isLocked && (
                        <LockKeyhole
                          aria-label="已锁定"
                          className="h-3 w-3"
                        />
                      )}
                      {line.attrNum !== undefined && (
                        <span className="ml-auto break-all">数值 {line.attrNum}</span>
                      )}
                    </p>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </details>
  );
}
