import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { DEVICE_META, DEVICE_ORDER } from "../../../data";
import { Icon } from "../../../icons";
import type { Device } from "../../../types";

interface DeviceSwitcherProps {
  device: Device;
  /** 变化时收起菜单（项目 / 设备 / 视图模式变化） */
  resetKey: string;
  onSelect: (device: Device) => void;
  /** 草稿项目（尚未生成完成）不支持切换设备 */
  disabled?: boolean;
}

/** 设备下拉：自己管理展开状态、外部点击收起与键盘导航 */
export function DeviceSwitcher({ device, resetKey, onSelect, disabled = false }: DeviceSwitcherProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const pickRef = useRef<HTMLButtonElement>(null);
  const devMeta = DEVICE_META[device] || DEVICE_META.desktop;

  useEffect(() => {
    setMenuOpen(false);
  }, [resetKey]);

  // 点击菜单与触发按钮以外的区域时收起
  useEffect(() => {
    if (!menuOpen) return;
    const handleDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || pickRef.current?.contains(target)) return;
      setMenuOpen(false);
    };
    document.addEventListener("click", handleDocClick);
    return () => document.removeEventListener("click", handleDocClick);
  }, [menuOpen]);

  const handleMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(".dev-menu__item") ?? [],
    );
    const idx = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = (idx + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      items[e.key === "Home" ? 0 : items.length - 1]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setMenuOpen(false);
      pickRef.current?.focus();
    }
  };

  const handlePick = (key: Device) => {
    onSelect(key);
    setMenuOpen(false);
    pickRef.current?.focus();
  };

  return (
    <span className="relative inline-flex flex-none">
      <button
        id="devicePick"
        ref={pickRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={menuOpen}
        aria-controls="deviceMenu"
        disabled={disabled}
        title={disabled ? "生成完成后可切换设备" : "切换设备"}
        onClick={() => setMenuOpen((v) => !v)}
        className={`inline-flex h-[30px] flex-none items-center gap-1.5 rounded-lg border-0 px-1.5 text-md font-medium text-fg2 transition-[background-color] duration-[180ms] ease-out hover:bg-surface-warm disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent ${
          menuOpen ? "bg-surface-warm" : "bg-transparent"
        }`}
      >
        <Icon name={devMeta.ico} size={14} className="text-muted" />
        <span id="devicePickLabel">{devMeta.label}</span>
        <Icon name="chevron-down" size={13} className="text-muted" />
      </button>

      <div
        id="deviceMenu"
        ref={menuRef}
        role="listbox"
        aria-label="选择设备"
        onKeyDown={handleMenuKeyDown}
        className={`absolute left-0 top-[calc(100%+6px)] z-30 min-w-[172px] rounded-xl border border-border bg-white p-1 shadow-raised ${
          menuOpen ? "block" : "hidden"
        }`}
      >
        {DEVICE_ORDER.map((key) => {
          const d = DEVICE_META[key];
          const selected = key === device;
          return (
            <button
              key={key}
              type="button"
              role="option"
              data-device={key}
              aria-selected={selected}
              onClick={() => handlePick(key)}
              className={`dev-menu__item flex h-[34px] w-full cursor-pointer items-center gap-2 rounded-lg border-0 px-2.5 text-left text-md font-medium transition-[background-color] duration-[180ms] ease-out focus-visible:shadow-[0_0_0_3px_rgba(26,115,232,.22)] focus-visible:outline-none ${
                selected ? "bg-accent-soft font-semibold text-accent" : "bg-transparent text-fg2 hover:bg-surface-warm"
              }`}
            >
              <Icon name={d.ico} size={15} className={selected ? "text-accent" : "text-muted"} />
              <span>{d.label}</span>
              <span aria-hidden="true" className={`ml-auto ${selected ? "opacity-100" : "opacity-0"}`}>
                <Icon name="check" size={14} />
              </span>
            </button>
          );
        })}
      </div>
    </span>
  );
}
