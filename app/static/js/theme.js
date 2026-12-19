(function () {
  const STORAGE_KEY = "2bconnect_theme";

  function getPreferredTheme() {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
    return "dark";
  }

  function applyTheme(theme) {
    const root = document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
      root.dataset.theme = "dark";
    } else {
      root.classList.remove("dark");
      root.dataset.theme = "light";
    }
    localStorage.setItem(STORAGE_KEY, theme);
    window.dispatchEvent(new CustomEvent("tobe:theme-changed", { detail: { theme } }));
  }

  applyTheme(getPreferredTheme());

  window.TobeTheme = {
    get: getPreferredTheme,
    set: applyTheme,
    toggle: function () {
      const next = getPreferredTheme() === "dark" ? "light" : "dark";
      applyTheme(next);
      return next;
    },
  };
})();
