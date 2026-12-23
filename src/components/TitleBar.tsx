export function isFramelessWindowsDesktop(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.podologiaAPI) && /win/i.test(navigator.platform || navigator.userAgent);
}

export function TitleBar() {
  if (!isFramelessWindowsDesktop()) return null;

  return (
    <div
      className="app-titlebar titlebar-drag fixed inset-x-0 top-0 z-[70] flex h-9 select-none items-center justify-between border-b pl-3.5 pr-[144px] backdrop-blur-md transition-colors duration-200"
      aria-label="Barra de título"
    >
      <div className="flex min-w-0 items-center gap-2">
        <img
          src="./assets/logo.png"
          alt="Cuidando Tus Pies"
          className="keep-circle h-5 w-5 shrink-0 rounded-full object-cover ring-1 ring-emerald-500/40"
        />
        <span className="app-titlebar-title truncate text-[11px] font-extrabold tracking-tight">
          Cuidando Tus Pies
        </span>
        <span className="app-titlebar-sub hidden text-[10px] font-semibold sm:inline">
          · Podología Clínica Integral
        </span>
      </div>
    </div>
  );
}
