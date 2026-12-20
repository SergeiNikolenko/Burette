import { useState } from "react";
import type { CifChoice } from "../../lib/molecular-workbench/cif-disorder";
import type { CrystalDocument } from "../../lib/molecular-workbench/crystal-io";
import { Button } from "../ui/button";
import { CollapsibleSection } from "../ui/collapsible-section";
import { NativeSelect, NativeSelectOption } from "../ui/native-select";

const percent = (value: number) => value.toLocaleString("en-US", { style: "percent", maximumFractionDigits: 3 });

export function CrystalSiteChoices({ value, disabled, resolve }: {
  value: CrystalDocument; disabled: boolean; resolve: (choice: CifChoice) => Promise<boolean>;
}) {
  const [hallNumber, setHallNumber] = useState<number>();
  const [groups, setGroups] = useState(new Map<string, string>());
  const { settings, disorder } = value;
  const incomplete = (settings && !hallNumber) || disorder?.options.some(option => !groups.has(option.assembly));
  return (
    <CollapsibleSection title={disorder ? "Disorder" : "Space group"} detail="Asymmetric unit">
      <div className="workbench-form">
        {settings ? (
          <label className="workbench-field">
            <span>Hall setting</span>
            <NativeSelect size="sm" aria-label="Hall setting" value={hallNumber ?? ""} disabled={disabled}
              onChange={event => setHallNumber(Number(event.target.value))}>
              <NativeSelectOption value="" disabled>Choose setting</NativeSelectOption>
              {settings.map(setting => <NativeSelectOption key={setting.hallNumber} value={setting.hallNumber}>
                {`${setting.hallNumber} · ${setting.fullSymbol.replaceAll("_", "")} (${setting.setting})`}
              </NativeSelectOption>)}
            </NativeSelect>
          </label>
        ) : null}
        {disorder?.options.map(({ assembly, groups: choices }) => {
          const label = assembly ? `Assembly ${assembly}` : "Conformer";
          return (
            <label key={assembly} className="workbench-field">
              <span>{label}</span>
              <NativeSelect size="sm" aria-label={label} disabled={disabled} value={groups.get(assembly) ?? ""}
                onChange={event => setGroups(new Map(groups).set(assembly, event.target.value))}>
                <NativeSelectOption value="" disabled>Choose group</NativeSelectOption>
                {choices.map(({ group, min, max }) => <NativeSelectOption key={group} value={group}>
                  {`Group ${group} (${percent(min)}${min === max ? "" : "–" + percent(max)})`}
                </NativeSelectOption>)}
              </NativeSelect>
            </label>
          );
        })}
        {disorder?.partialCount ? (
          <>
            <p className="workbench-status">Read only. Resolve these sites in the CIF before building a full cell.</p>
            <dl className="workbench-properties">
              {disorder.partial.map(({ label, occupancy }, index) => (
                <div key={index}><dt>{label}</dt><dd>{percent(occupancy)}</dd></div>
              ))}
            </dl>
            {disorder.partialCount > disorder.partial.length ? <span>Showing {disorder.partial.length} of {disorder.partialCount} sites</span> : null}
          </>
        ) : (
          <>
            <span>Creates a full-occupancy P1 draft. Undo restores the original CIF.</span>
            <Button type="button" size="xs" disabled={disabled || incomplete}
              onClick={() => void resolve({ hallNumber, groups: Array.from(groups) })}>Create ordered cell</Button>
          </>
        )}
      </div>
    </CollapsibleSection>
  );
}
