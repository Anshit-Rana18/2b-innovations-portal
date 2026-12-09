(function () {
  const cfg = window.AUTH_CONFIG || { mode: "login", emailSuffix: ".tob@tobe.internal" };
  let activeMode = cfg.mode === "register" ? "register" : "login";
  let usernameTouched = false;

  const loginForm = document.getElementById("login-form");
  const registerForm = document.getElementById("register-form");
  const alertBox = document.getElementById("auth-alert");
  const alertText = document.getElementById("auth-alert-text");
  const tabButtons = document.querySelectorAll("[data-auth-tab]");

  function refreshIcons() {
    if (window.lucide) window.lucide.createIcons();
  }

  function showAlert(message, type = "error") {
    alertBox.classList.remove(
      "hidden",
      "animate-shake",
      "bg-rose-500/10",
      "text-rose-600",
      "dark:text-rose-300",
      "border-rose-500/30",
      "bg-emerald-500/10",
      "text-emerald-600",
      "dark:text-emerald-300",
      "border-emerald-500/30"
    );
    if (type === "success") {
      alertBox.classList.add("bg-emerald-500/10", "text-emerald-600", "dark:text-emerald-300", "border-emerald-500/30");
    } else {
      alertBox.classList.add("bg-rose-500/10", "text-rose-600", "dark:text-rose-300", "border-rose-500/30", "animate-shake");
    }
    alertText.textContent = message;
  }

  function hideAlert() {
    alertBox.classList.add("hidden");
  }

  function setMode(mode) {
    activeMode = mode;
    hideAlert();
    tabButtons.forEach((btn) => {
      const isCurrent = btn.dataset.authTab === mode;
      btn.classList.toggle("bg-white", isCurrent);
      btn.classList.toggle("dark:bg-white/10", isCurrent);
      btn.classList.toggle("text-slate-900", isCurrent);
      btn.classList.toggle("dark:text-white", isCurrent);
      btn.classList.toggle("shadow-sm", isCurrent);
      btn.classList.toggle("text-slate-500", !isCurrent);
      btn.classList.toggle("dark:text-slate-400", !isCurrent);
    });
    loginForm.classList.toggle("hidden", mode !== "login");
    registerForm.classList.toggle("hidden", mode !== "register");
    const targetUrl = mode === "register" ? "/register" : "/login";
    if (window.location.pathname !== targetUrl) {
      window.history.replaceState(null, "", targetUrl);
    }
  }

  tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => setMode(btn.dataset.authTab));
  });

  document.getElementById("auth-theme-toggle")?.addEventListener("click", () => {
    window.TobeTheme.toggle();
    refreshIcons();
  });

  // Password visibility toggles
  document.querySelectorAll("[data-toggle-password]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const input = document.getElementById(btn.dataset.togglePassword);
      if (!input) return;
      input.type = input.type === "password" ? "text" : "password";
    });
  });

  // Demo quick fill
  document.querySelectorAll("[data-demo-fill]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.getElementById("login-email").value = btn.dataset.demoFill;
      document.getElementById("login-password").value = "Password@123";
      hideAlert();
    });
  });

  // Role preset chips
  document.querySelectorAll("[data-role-chip]").forEach((chip) => {
    chip.addEventListener("click", () => {
      document.getElementById("reg-role").value = chip.dataset.roleChip;
    });
  });

  // Auto-suggest username from full name & live preview
  const fullNameInput = document.getElementById("reg-fullname");
  const usernameInput = document.getElementById("reg-username");
  const emailPreview = document.getElementById("reg-email-preview");

  function sanitizeSlug(raw) {
    return raw
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, "")
      .replace(/\.{2,}/g, ".")
      .replace(/^\.+/, "");
  }

  function updateEmailPreview() {
    const val = sanitizeSlug(usernameInput.value.trim());
    emailPreview.textContent = (val || "username") + cfg.emailSuffix;
  }

  usernameInput?.addEventListener("input", () => {
    usernameTouched = true;
    const cleaned = sanitizeSlug(usernameInput.value);
    if (cleaned !== usernameInput.value) {
      usernameInput.value = cleaned;
    }
    updateEmailPreview();
  });

  fullNameInput?.addEventListener("input", () => {
    if (usernameTouched) return;
    const first = fullNameInput.value.trim().split(/\s+/)[0] || "";
    usernameInput.value = sanitizeSlug(first);
    updateEmailPreview();
  });

  // Password strength meter
  const regPassword = document.getElementById("reg-password");
  const strengthBar = document.getElementById("reg-strength-bar");
  regPassword?.addEventListener("input", () => {
    const val = regPassword.value;
    let score = 0;
    if (val.length >= 6) score += 25;
    if (val.length >= 10) score += 25;
    if (/[A-Z]/.test(val) && /[a-z]/.test(val)) score += 25;
    if (/[0-9!@#$%^&*]/.test(val)) score += 25;
    strengthBar.style.width = score + "%";
    strengthBar.className = "h-full transition-all duration-300 rounded-full " + (
      score <= 25 ? "bg-rose-500" : score <= 50 ? "bg-amber-500" : score <= 75 ? "bg-cyan-500" : "bg-emerald-500"
    );
  });

  async function extractError(res) {
    try {
      const data = await res.json();
      if (typeof data.detail === "string") return data.detail;
      if (Array.isArray(data.detail) && data.detail.length > 0) {
        return data.detail[0].msg || "Please check your input.";
      }
      return "Request failed. Please try again.";
    } catch {
      return "Unexpected server error.";
    }
  }

  loginForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    hideAlert();
    const submitBtn = document.getElementById("login-submit");
    const internal_email = document.getElementById("login-email").value.trim();
    const password = document.getElementById("login-password").value;
    const remember_me = document.getElementById("login-remember").checked;

    if (!internal_email || !password) {
      showAlert("Please enter both your internal email and password.");
      return;
    }

    submitBtn.disabled = true;
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ internal_email, password, remember_me }),
      });
      if (!res.ok) {
        showAlert(await extractError(res));
        return;
      }
      showAlert("Signed in! Launching your workspace...", "success");
      window.location.href = "/";
    } catch {
      showAlert("Network error. Please verify the server is running.");
    } finally {
      submitBtn.disabled = false;
    }
  });

  registerForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    hideAlert();
    const submitBtn = document.getElementById("register-submit");
    const full_name = document.getElementById("reg-fullname").value.trim();
    const role = document.getElementById("reg-role").value.trim();
    const username = document.getElementById("reg-username").value.trim();
    const password = document.getElementById("reg-password").value;
    const remember_me = document.getElementById("reg-remember").checked;

    if (!full_name || !role || !username || password.length < 6) {
      showAlert("Please fill all fields and use a password of at least 6 characters.");
      return;
    }

    submitBtn.disabled = true;
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ full_name, role, username, password, remember_me }),
      });
      if (!res.ok) {
        showAlert(await extractError(res));
        return;
      }
      showAlert("Account created! Opening your internal mailbox...", "success");
      window.location.href = "/";
    } catch {
      showAlert("Network error. Please verify the server is running.");
    } finally {
      submitBtn.disabled = false;
    }
  });

  setMode(activeMode);
  refreshIcons();
})();
