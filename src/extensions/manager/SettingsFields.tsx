import type { ThemeSettings, SettingValue } from "../contracts/package";
import type { PluginSettingField } from "../contracts/plugin";

type SettingField = PluginSettingField | {
  id: string;
  type: "color";
  label: Readonly<Record<string, string>>;
};

export const themeText = (
  value: Readonly<Record<string, string>> | undefined,
  language: string,
) => value?.[language] ?? value?.en ?? Object.values(value ?? {})[0] ?? "";

export function SettingsFields({ fields, values, onChange, language }: {
  fields: readonly SettingField[];
  values: ThemeSettings;
  onChange: (values: ThemeSettings) => void;
  language: string;
}) {
  return (
    <div className="theme-fields">
      {fields.map((field) => (
        <label key={field.id}>
          <span>{themeText(field.label, language)}</span>
          {field.type === "boolean" ? (
            <input
              type="checkbox"
              checked={Boolean(values[field.id])}
              onChange={(e) =>
                onChange({ ...values, [field.id]: e.target.checked })
              }
            />
          ) : field.type === "enum" ? (
            <select
              value={String(values[field.id])}
              onChange={(e) =>
                onChange({ ...values, [field.id]: e.target.value })
              }
            >
              {field.options.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          ) : (
            <input
              type={field.type === "color" ? "color" : "number"}
              value={values[field.id] as string | number}
              min={field.type === "number" ? field.min : undefined}
              max={field.type === "number" ? field.max : undefined}
              step={field.type === "number" ? ("step" in field && typeof field.step === "number" ? field.step : "any") : undefined}
              required={field.type === "number"}
              onChange={(e) =>
                onChange({
                  ...values,
                  [field.id]: (field.type === "number" && e.target.value !== ""
                    ? Number(e.target.value)
                    : e.target.value) as SettingValue,
                })
              }
            />
          )}
        </label>
      ))}
    </div>
  );
}
