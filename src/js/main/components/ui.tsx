import React, { ReactNode } from "react";

/** Kontrolki w stylu Spectrum 2 (Premiere Pro 2026). */

export const Chevron = ({ open }: { open: boolean }) => (
  <svg className={`uc-chevron${open ? " is-open" : ""}`} width="10" height="10" viewBox="0 0 10 10" aria-hidden>
    <path d="M3.5 2 L6.5 5 L3.5 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const RefreshIcon = () => (
  <svg width="14" height="14" viewBox="0 0 18 18" aria-hidden>
    <path
      d="M14.5 9a5.5 5.5 0 1 1-1.6-3.9M14.5 2.5v3.6h-3.6"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const AlertIcon = () => (
  <svg width="14" height="14" viewBox="0 0 18 18" aria-hidden>
    <path d="M9 1.8 17 15.8H1Z" fill="currentColor" />
    <path d="M9 7v4" stroke="var(--uc-bg)" strokeWidth="1.7" strokeLinecap="round" />
    <circle cx="9" cy="13.4" r="1" fill="var(--uc-bg)" />
  </svg>
);

export const CheckCircleIcon = () => (
  <svg width="14" height="14" viewBox="0 0 18 18" aria-hidden>
    <circle cx="9" cy="9" r="8" fill="currentColor" />
    <path d="M5.3 9.2 7.8 11.6 12.7 6.5" fill="none" stroke="var(--uc-bg)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const Section = ({
  title,
  open,
  onToggle,
  children,
}: {
  title: string;
  open?: boolean;
  onToggle?: () => void;
  children: ReactNode;
}) => {
  const collapsible = typeof onToggle === "function";
  const isOpen = collapsible ? !!open : true;
  return (
    <section className="uc-section">
      {collapsible ? (
        <button type="button" className="uc-section__header is-collapsible" onClick={onToggle} aria-expanded={isOpen}>
          <Chevron open={isOpen} />
          <span>{title}</span>
        </button>
      ) : (
        <div className="uc-section__header">
          <span>{title}</span>
        </div>
      )}
      {isOpen && <div className="uc-section__body">{children}</div>}
    </section>
  );
};

export const Field = ({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) => (
  <label className="uc-field">
    <span className="uc-field__label">{label}</span>
    {children}
    {hint && <span className="uc-field__hint">{hint}</span>}
  </label>
);

export const Row = ({ children }: { children: ReactNode }) => <div className="uc-row">{children}</div>;

export const Select = <T extends string>({
  value,
  options,
  onChange,
  disabled,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) => (
  <div className="uc-picker">
    <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
    <svg className="uc-picker__icon" width="10" height="10" viewBox="0 0 10 10" aria-hidden>
      <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </div>
);

export const NumberField = ({
  value,
  onChange,
  min,
  max,
  step = 1,
  unit,
  disabled,
}: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
}) => {
  const [draft, setDraft] = React.useState(String(value));
  React.useEffect(() => setDraft(String(value)), [value]);
  const commit = (raw: string) => {
    let n = parseFloat(raw.replace(",", "."));
    if (isNaN(n)) n = value;
    if (min !== undefined) n = Math.max(min, n);
    if (max !== undefined) n = Math.min(max, n);
    n = Math.round(n / step) * step;
    n = parseFloat(n.toFixed(3));
    setDraft(String(n));
    if (n !== value) onChange(n);
  };
  return (
    <div className={`uc-number${disabled ? " is-disabled" : ""}`}>
      <input
        type="text"
        inputMode="decimal"
        value={draft}
        disabled={disabled}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit((e.target as HTMLInputElement).value);
          if (e.key === "ArrowUp") {
            e.preventDefault();
            commit(String(value + step));
          }
          if (e.key === "ArrowDown") {
            e.preventDefault();
            commit(String(value - step));
          }
        }}
      />
      {unit && <span className="uc-number__unit">{unit}</span>}
      <div className="uc-number__steppers">
        <button type="button" tabIndex={-1} disabled={disabled} onClick={() => commit(String(value + step))} aria-label="Więcej">
          <svg width="8" height="8" viewBox="0 0 10 10"><path d="M2 6.5 5 3.5 8 6.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <button type="button" tabIndex={-1} disabled={disabled} onClick={() => commit(String(value - step))} aria-label="Mniej">
          <svg width="8" height="8" viewBox="0 0 10 10"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </div>
    </div>
  );
};

export const TextField = ({
  value,
  onChange,
  placeholder,
  multiline,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  multiline?: boolean;
  disabled?: boolean;
}) =>
  multiline ? (
    <textarea
      className="uc-textfield uc-textfield--area"
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      rows={3}
      onChange={(e) => onChange(e.target.value)}
    />
  ) : (
    <input
      className="uc-textfield"
      type="text"
      value={value}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    />
  );

export const Checkbox = ({
  checked,
  onChange,
  children,
  disabled,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
}) => (
  <label className={`uc-checkbox${disabled ? " is-disabled" : ""}`}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    <span className="uc-checkbox__box" aria-hidden>
      <svg width="10" height="10" viewBox="0 0 10 10">
        <path d="M2 5.2 4.1 7.3 8 3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
    <span className="uc-checkbox__label">{children}</span>
  </label>
);

export const Segmented = <T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
}) => (
  <div className="uc-segmented" role="radiogroup">
    {options.map((o) => (
      <button
        key={o.value}
        type="button"
        role="radio"
        aria-checked={value === o.value}
        disabled={o.disabled}
        className={`uc-segmented__item${value === o.value ? " is-selected" : ""}`}
        onClick={() => onChange(o.value)}
      >
        {o.label}
      </button>
    ))}
  </div>
);

export const ToggleChip = ({
  selected,
  onClick,
  children,
  title,
  muted,
}: {
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
  title?: string;
  muted?: boolean;
}) => (
  <button
    type="button"
    title={title}
    className={`uc-chip${selected ? " is-selected" : ""}${muted ? " is-muted" : ""}`}
    aria-pressed={selected}
    onClick={onClick}
  >
    {children}
  </button>
);

export const Button = ({
  variant = "accent",
  onClick,
  disabled,
  children,
  wide,
}: {
  variant?: "accent" | "secondary" | "quiet";
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
  wide?: boolean;
}) => (
  <button
    type="button"
    className={`uc-button uc-button--${variant}${wide ? " uc-button--wide" : ""}`}
    disabled={disabled}
    onClick={onClick}
  >
    {children}
  </button>
);

export const ActionButton = ({ onClick, title, children, disabled }: { onClick: () => void; title: string; children: ReactNode; disabled?: boolean }) => (
  <button type="button" className="uc-action" title={title} aria-label={title} onClick={onClick} disabled={disabled}>
    {children}
  </button>
);

export const ProgressBar = ({ value }: { value: number }) => (
  <div className="uc-progress" role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
    <div className="uc-progress__fill" style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
  </div>
);
