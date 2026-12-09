(function () {
  const currentUser = window.CURRENT_USER;
  if (!currentUser) return;

  const state = {
    folder: "inbox",
    filter: "all",
    search: "",
    emails: [],
    selectedId: null,
    selectedEmail: null,
    stats: null,
    compose: {
      to: [], // array of { full_name, internal_email, avatar_color }
      cc: [],
      parentId: null,
      expanded: false,
      savedSelection: null,
    },
  };

  const FOLDER_TITLES = {
    inbox: "Inbox",
    daily_reports: "Daily Reports",
    sent: "Sent",
    starred: "Starred",
    trash: "Trash",
  };

  const CATEGORY_META = {
    morning_report: {
      label: "Morning Plan",
      classes: "bg-lime-500/12 text-lime-800 dark:text-[#d9e38c] border-lime-500/25 dark:border-[#d9e38c]/25",
    },
    eod_report: {
      label: "EOD Report",
      classes: "bg-amber-500/12 text-amber-800 dark:text-[#fb923c] border-amber-500/25",
    },
    general: {
      label: "General",
      classes: "bg-stone-500/10 text-stone-600 dark:text-[#b6b0ab] border-stone-500/20",
    },
  };

  function refreshIcons() {
    if (window.lucide) window.lucide.createIcons();
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getInitials(name) {
    const parts = (name || "?").trim().split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function formatRelativeTime(iso) {
    const dt = new Date(iso);
    const now = new Date();
    const sameDay = dt.toDateString() === now.toDateString();
    if (sameDay) {
      return dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (dt.toDateString() === yesterday.toDateString()) {
      return "Yesterday";
    }
    return dt.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  function formatFullTime(iso) {
    const dt = new Date(iso);
    return dt.toLocaleString([], {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function formatTodayDate() {
    return new Date().toLocaleDateString([], {
      month: "short",
      day: "2-digit",
      year: "numeric",
    });
  }

  function showToast(message, type = "info") {
    const container = document.getElementById("toast-container");
    const el = document.createElement("div");
    const colorClass =
      type === "error"
        ? "border-rose-500/35 bg-rose-950/90 text-rose-100"
        : type === "success"
        ? "border-emerald-500/35 bg-emerald-950/90 text-emerald-100"
        : "border-white/15 bg-slate-900/95 text-slate-100";
    el.className = `pointer-events-auto px-4 py-2.5 rounded-xl border text-xs font-medium shadow-xl backdrop-blur-xl animate-fade-slide ${colorClass}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 180ms ease";
      setTimeout(() => el.remove(), 200);
    }, 3000);
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    if (res.status === 401) {
      window.location.href = "/login";
      throw new Error("Session expired");
    }
    if (!res.ok) {
      let msg = "Request failed";
      try {
        const data = await res.json();
        if (typeof data.detail === "string") msg = data.detail;
        else if (Array.isArray(data.detail) && data.detail[0]?.msg) msg = data.detail[0].msg;
      } catch {}
      throw new Error(msg);
    }
    return res.json();
  }

  // Hydrate User Profile UI
  function renderUserProfile() {
    const initials = getInitials(currentUser.full_name);
    const avatar = document.getElementById("user-avatar");
    avatar.textContent = initials;
    avatar.style.backgroundColor = currentUser.avatar_color;
    document.getElementById("user-fullname").textContent = currentUser.full_name;
    document.getElementById("user-role").textContent = currentUser.role;
    document.getElementById("user-email").textContent = currentUser.internal_email;

    const modalAvatar = document.getElementById("modal-user-avatar");
    modalAvatar.textContent = initials;
    modalAvatar.style.backgroundColor = currentUser.avatar_color;
    document.getElementById("modal-user-name").textContent = currentUser.full_name;
    document.getElementById("modal-user-role").textContent = currentUser.role;
    document.getElementById("modal-user-email").textContent = currentUser.internal_email;

    document.getElementById("cadence-date-label").textContent = new Date().toLocaleDateString([], {
      month: "short",
      day: "numeric",
    });
  }

  // Load Stats
  async function loadStats() {
    const stats = await api("/api/emails/stats");
    state.stats = stats;

    const inboxBadge = document.getElementById("badge-inbox");
    if (stats.unread_count > 0) {
      inboxBadge.textContent = stats.unread_count;
      inboxBadge.classList.remove("hidden");
    } else {
      inboxBadge.classList.add("hidden");
    }

    document.getElementById("badge-daily_reports").textContent = stats.daily_reports_count;
    document.getElementById("badge-sent").textContent = stats.sent_count;
    document.getElementById("badge-starred").textContent = stats.starred_count;
    document.getElementById("badge-trash").textContent = stats.trash_count;

    document.getElementById("stat-week-reports").textContent = stats.reports_this_week;
    document.getElementById("stat-unread").textContent = stats.unread_count;

    // Today's cadence dots
    const mDot = document.getElementById("cadence-morning-dot");
    const mStatus = document.getElementById("cadence-morning-status");
    if (stats.morning_sent_today) {
      mDot.className = "w-2 h-2 rounded-full bg-emerald-400";
      mStatus.textContent = "Sent";
      mStatus.className = "text-[11px] text-emerald-400 font-semibold";
    } else {
      mDot.className = "w-2 h-2 rounded-full bg-orange-400 animate-pulse";
      mStatus.textContent = "Send";
      mStatus.className = "text-[11px] text-amber-600 dark:text-[#d9e38c] font-medium";
    }

    const eDot = document.getElementById("cadence-eod-dot");
    const eStatus = document.getElementById("cadence-eod-status");
    if (stats.eod_sent_today) {
      eDot.className = "w-2 h-2 rounded-full bg-emerald-400";
      eStatus.textContent = "Sent";
      eStatus.className = "text-[11px] text-emerald-400 font-semibold";
    } else {
      eDot.className = "w-2 h-2 rounded-full bg-stone-400";
      eStatus.textContent = "Send";
      eStatus.className = "text-[11px] text-stone-600 dark:text-[#d9e38c] font-medium";
    }
  }

  // Folder & Filter UI
  function updateNavStyles() {
    document.querySelectorAll(".folder-btn").forEach((btn) => {
      const active = btn.dataset.folder === state.folder;
      btn.classList.toggle("bg-stone-900/10", active);
      btn.classList.toggle("dark:bg-white/[0.11]", active);
      btn.classList.toggle("text-stone-900", active);
      btn.classList.toggle("dark:text-white", active);
      btn.classList.toggle("border", active);
      btn.classList.toggle("border-stone-900/10", active);
      btn.classList.toggle("dark:border-white/[0.12]", active);
      btn.classList.toggle("text-stone-600", !active);
      btn.classList.toggle("dark:text-[#a69f9a]", !active);
      btn.classList.toggle("hover:bg-stone-200/60", !active);
      btn.classList.toggle("dark:hover:bg-white/[0.05]", !active);
    });

    document.querySelectorAll(".filter-chip").forEach((chip) => {
      const active = chip.dataset.filter === state.filter;
      chip.classList.toggle("bg-stone-900", active);
      chip.classList.toggle("dark:bg-white", active);
      chip.classList.toggle("text-white", active);
      chip.classList.toggle("dark:text-[#141416]", active);
      chip.classList.toggle("shadow-sm", active);
      chip.classList.toggle("bg-stone-100", !active);
      chip.classList.toggle("dark:bg-white/[0.055]", !active);
      chip.classList.toggle("text-stone-600", !active);
      chip.classList.toggle("dark:text-[#b6b0ab]", !active);
      chip.classList.toggle("hover:bg-stone-200/80", !active);
      chip.classList.toggle("dark:hover:bg-white/[0.1]", !active);
    });

    document.getElementById("folder-title").textContent = FOLDER_TITLES[state.folder] || "Inbox";
  }

  async function loadEmails(preserveSelection = true) {
    const params = new URLSearchParams({ folder: state.folder });
    if (state.filter === "unread") {
      params.set("unread_only", "true");
    } else if (state.filter !== "all") {
      params.set("category", state.filter);
    }
    if (state.search.trim()) {
      params.set("q", state.search.trim());
    }

    const listEl = document.getElementById("email-list");
    if (!state.emails.length) {
      listEl.innerHTML = `<div class="p-8 text-center text-xs text-slate-400">Loading messages...</div>`;
    }

    const emails = await api(`/api/emails?${params.toString()}`);
    state.emails = emails;
    document.getElementById("folder-subtitle-count").textContent = emails.length;

    if (!preserveSelection || !emails.some((e) => e.id === state.selectedId)) {
      state.selectedId = null;
      state.selectedEmail = null;
      renderReadingPane(null);
    }

    renderEmailList();
  }

  function renderEmailList() {
    const listEl = document.getElementById("email-list");
    if (state.emails.length === 0) {
      listEl.innerHTML = `
        <div class="p-10 text-center space-y-2 animate-fade-slide">
          <div class="w-11 h-11 mx-auto rounded-xl bg-slate-100 dark:bg-white/[0.05] flex items-center justify-center text-slate-400">
            <i data-lucide="inbox" class="w-5 h-5"></i>
          </div>
          <div class="text-sm font-medium text-slate-700 dark:text-slate-200">No messages here</div>
          <p class="text-xs text-slate-400">Try clearing filters or compose a new report.</p>
        </div>
      `;
      refreshIcons();
      return;
    }

    listEl.innerHTML = state.emails
      .map((email) => {
        const isSelected = email.id === state.selectedId;
        const cat = CATEGORY_META[email.category] || CATEGORY_META.general;
        const displayParty =
          state.folder === "sent" && email.recipient_users?.length
            ? `To: ${email.recipient_users.map((u) => u.full_name).join(", ")}`
            : email.sender.full_name;
        const displayAddr =
          state.folder === "sent"
            ? email.recipient_emails.join(", ")
            : email.sender.internal_email;
        const avatarColor =
          state.folder === "sent" && email.recipient_users?.[0]
            ? email.recipient_users[0].avatar_color
            : email.sender.avatar_color;
        const avatarInitials =
          state.folder === "sent" && email.recipient_users?.[0]
            ? getInitials(email.recipient_users[0].full_name)
            : getInitials(email.sender.full_name);

        return `
          <div
            data-email-id="${email.id}"
            class="email-row group relative px-4 py-3.5 cursor-pointer transition-all ${
              isSelected
                ? "bg-stone-900/[0.07] dark:bg-white/[0.09] border-l-2 border-l-stone-900 dark:border-l-[#d9e38c]"
                : "hover:bg-stone-100/80 dark:hover:bg-white/[0.045] border-l-2 border-l-transparent"
            }"
          >
            <div class="flex items-start gap-3">
              <div class="relative mt-0.5 shrink-0">
                <div class="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-display font-bold text-white" style="background-color: ${escapeHtml(
                  avatarColor
                )}">
                  ${escapeHtml(avatarInitials)}
                </div>
                ${
                  !email.is_read
                    ? `<span class="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-orange-500 ring-2 ring-white dark:ring-[#232122]"></span>`
                    : ""
                }
              </div>

              <div class="min-w-0 flex-1 space-y-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs truncate ${
                    !email.is_read
                      ? "font-bold text-slate-900 dark:text-white"
                      : "font-medium text-slate-700 dark:text-slate-200"
                  }">
                    ${escapeHtml(displayParty)}
                  </span>
                  <span class="text-[11px] font-mono text-slate-400 shrink-0">
                    ${escapeHtml(formatRelativeTime(email.created_at))}
                  </span>
                </div>

                <div class="text-[11px] font-mono text-slate-400 dark:text-slate-500 truncate">
                  ${escapeHtml(displayAddr)}
                </div>

                <div class="flex items-center gap-2">
                  <span class="text-xs truncate flex-1 ${
                    !email.is_read
                      ? "font-semibold text-slate-900 dark:text-white"
                      : "font-medium text-slate-700 dark:text-slate-300"
                  }">
                    ${escapeHtml(email.subject)}
                  </span>
                </div>

                <div class="flex items-center justify-between gap-2 pt-0.5">
                  <span class="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-medium border ${
                    cat.classes
                  } shrink-0">
                    ${escapeHtml(cat.label)}
                  </span>
                  <p class="text-[11px] text-slate-500 dark:text-slate-400 truncate flex-1">
                    ${escapeHtml(email.snippet)}
                  </p>
                  <button
                    type="button"
                    data-row-star="${email.id}"
                    title="Star"
                    class="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-white/10 transition-opacity ${
                      email.is_starred
                        ? "text-amber-400 opacity-100"
                        : "text-slate-400 opacity-0 group-hover:opacity-100"
                    }"
                  >
                    <i data-lucide="star" class="w-3.5 h-3.5 ${email.is_starred ? "fill-amber-400" : ""}"></i>
                  </button>
                </div>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    refreshIcons();

    listEl.querySelectorAll(".email-row").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target.closest("[data-row-star]")) return;
        const id = Number(row.dataset.emailId);
        selectEmail(id);
      });
    });

    listEl.querySelectorAll("[data-row-star]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const id = Number(btn.dataset.rowStar);
        const target = state.emails.find((em) => em.id === id);
        if (!target) return;
        await updateEmailFlags(id, { is_starred: !target.is_starred });
      });
    });
  }

  async function selectEmail(emailId) {
    state.selectedId = emailId;
    renderEmailList();

    // Mobile: show reading pane over list pane
    if (window.innerWidth < 1024) {
      document.getElementById("list-pane").classList.add("hidden");
      document.getElementById("reading-pane").classList.remove("hidden");
      document.getElementById("reading-pane").classList.add("flex");
    }

    const detail = await api(`/api/emails/${emailId}`);
    let email = detail.email;

    if (!email.is_read) {
      email = await api(`/api/emails/${emailId}`, {
        method: "PATCH",
        body: JSON.stringify({ is_read: true }),
      });
      const idx = state.emails.findIndex((x) => x.id === emailId);
      if (idx !== -1) state.emails[idx] = email;
      renderEmailList();
      loadStats();
    }

    state.selectedEmail = email;
    renderReadingPane(email, detail.parent);
  }

  function renderRecipientChips(addresses, users) {
    const userByEmail = new Map((users || []).map((u) => [u.internal_email, u]));
    return addresses
      .map((addr) => {
        const u = userByEmail.get(addr);
        const label = u ? `${u.full_name} <${addr}>` : addr;
        return `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-stone-200/70 dark:bg-white/[0.08] text-stone-700 dark:text-[#e5e0dc]">${escapeHtml(
          label
        )}</span>`;
      })
      .join("");
  }

  function renderReadingPane(email, parent = null) {
    const emptyEl = document.getElementById("reading-empty");
    const contentEl = document.getElementById("reading-content");

    if (!email) {
      emptyEl.classList.remove("hidden");
      contentEl.classList.add("hidden");
      contentEl.classList.remove("flex");
      return;
    }

    emptyEl.classList.add("hidden");
    contentEl.classList.remove("hidden");
    contentEl.classList.add("flex");

    const cat = CATEGORY_META[email.category] || CATEGORY_META.general;
    document.getElementById(
      "detail-category-badge"
    ).innerHTML = `<span class="inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-medium border ${cat.classes}">${escapeHtml(
      cat.label
    )}</span>`;
    document.getElementById("detail-timestamp").textContent = formatFullTime(email.created_at);
    document.getElementById("detail-subject").textContent = email.subject;

    const avatar = document.getElementById("detail-sender-avatar");
    avatar.textContent = getInitials(email.sender.full_name);
    avatar.style.backgroundColor = email.sender.avatar_color;
    document.getElementById("detail-sender-name").textContent = email.sender.full_name;
    document.getElementById("detail-sender-role").textContent = email.sender.role;
    document.getElementById("detail-sender-email").textContent = email.sender.internal_email;

    document.getElementById("detail-recipients").innerHTML = renderRecipientChips(
      email.recipient_emails,
      email.recipient_users
    );

    const ccRow = document.getElementById("detail-cc-row");
    if (email.cc_emails && email.cc_emails.length > 0) {
      ccRow.classList.remove("hidden");
      document.getElementById("detail-cc").innerHTML = renderRecipientChips(email.cc_emails, email.cc_users);
    } else {
      ccRow.classList.add("hidden");
    }

    document.getElementById("detail-body").innerHTML = email.body_html;

    const parentWrap = document.getElementById("detail-parent-wrap");
    if (parent) {
      parentWrap.classList.remove("hidden");
      document.getElementById("detail-parent-meta").textContent = `${parent.sender.full_name} <${
        parent.sender.internal_email
      }> • ${formatFullTime(parent.created_at)}`;
      document.getElementById("detail-parent-body").innerHTML = parent.body_html;
    } else {
      parentWrap.classList.add("hidden");
    }

    // Star button appearance
    const starBtn = document.getElementById("action-star");
    starBtn.classList.toggle("text-amber-400", email.is_starred);
    starBtn.innerHTML = `<i data-lucide="star" class="w-4 h-4 ${email.is_starred ? "fill-amber-400" : ""}"></i>`;

    // Read/Unread button
    const readBtn = document.getElementById("action-toggle-read");
    readBtn.title = email.is_read ? "Mark as unread" : "Mark as read";
    readBtn.innerHTML = `<i data-lucide="${email.is_read ? "mail" : "mail-open"}" class="w-4 h-4"></i>`;

    // Trash vs normal delete buttons
    const inTrash = email.is_deleted;
    document.getElementById("action-delete").classList.toggle("hidden", inTrash);
    document.getElementById("action-restore").classList.toggle("hidden", !inTrash);
    document.getElementById("action-delete-forever").classList.toggle("hidden", !inTrash);

    refreshIcons();
  }

  async function updateEmailFlags(emailId, patch) {
    const updated = await api(`/api/emails/${emailId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });

    const idx = state.emails.findIndex((e) => e.id === emailId);
    if (idx !== -1) {
      const shouldRemove =
        (patch.is_deleted === true && state.folder !== "trash") ||
        (patch.is_deleted === false && state.folder === "trash") ||
        (patch.is_starred === false && state.folder === "starred");

      if (shouldRemove) {
        state.emails.splice(idx, 1);
        if (state.selectedId === emailId) {
          state.selectedId = null;
          state.selectedEmail = null;
          renderReadingPane(null);
        }
      } else {
        state.emails[idx] = updated;
        if (state.selectedId === emailId) {
          state.selectedEmail = updated;
          renderReadingPane(updated);
        }
      }
    }
    renderEmailList();
    loadStats();
  }

  // ==================== COMPOSE & AUTOCOMPLETE ====================
  function openCompose(options = {}) {
    state.compose.to = options.to ? [...options.to] : [];
    state.compose.cc = options.cc ? [...options.cc] : [];
    state.compose.parentId = options.parentId || null;

    document.getElementById("compose-title").textContent = options.title || "New Internal Message";
    document.getElementById("compose-subject").value = options.subject || "";
    document.getElementById("compose-category").value = options.category || "general";
    document.getElementById("compose-editor").innerHTML = options.bodyHtml || "";
    document.getElementById("compose-error").textContent = "";
    document.getElementById("to-input").value = "";
    document.getElementById("cc-input").value = "";

    const showCc = state.compose.cc.length > 0;
    document.getElementById("cc-row").classList.toggle("hidden", !showCc);

    renderChips("to");
    renderChips("cc");

    if (options.template === "morning") {
      applyMorningTemplate();
    } else if (options.template === "eod") {
      applyEodTemplate();
    }

    document.getElementById("compose-modal").classList.remove("hidden");
    refreshIcons();

    setTimeout(() => {
      if (state.compose.to.length === 0) {
        document.getElementById("to-input").focus();
      } else {
        document.getElementById("compose-editor").focus();
      }
    }, 40);
  }

  function closeCompose() {
    document.getElementById("compose-modal").classList.add("hidden");
    document.getElementById("to-dropdown").classList.add("hidden");
    document.getElementById("cc-dropdown").classList.add("hidden");
    document.getElementById("link-popover").classList.add("hidden");
  }

  function applyMorningTemplate() {
    const today = formatTodayDate();
    document.getElementById("compose-category").value = "morning_report";
    document.getElementById("compose-subject").value = `[Morning Plan] - ${today} - ${currentUser.full_name}`;
    document.getElementById("compose-editor").innerHTML = `
      <h3>Today's Primary Goals</h3>
      <ul>
        <li>Goal 1: </li>
        <li>Goal 2: </li>
      </ul>
      <h3>Tasks Planned</h3>
      <ol>
        <li></li>
        <li></li>
      </ol>
      <h3>Dependencies / Blockers</h3>
      <ul>
        <li>None at the moment.</li>
      </ul>
    `;
    showToast("Morning Work Plan template inserted", "success");
  }

  function applyEodTemplate() {
    const today = formatTodayDate();
    document.getElementById("compose-category").value = "eod_report";
    document.getElementById("compose-subject").value = `[EOD Report] - ${today} - ${currentUser.full_name}`;
    document.getElementById("compose-editor").innerHTML = `
      <h3>Tasks Completed Today</h3>
      <ul>
        <li></li>
        <li></li>
      </ul>
      <h3>In-Progress Tasks</h3>
      <ul>
        <li></li>
      </ul>
      <h3>Plan for Tomorrow</h3>
      <ol>
        <li></li>
      </ol>
    `;
    showToast("Evening EOD Report template inserted", "success");
  }

  function renderChips(field) {
    const container = document.getElementById(`${field}-chips`);
    const list = state.compose[field];
    container.innerHTML = list
      .map(
        (u, idx) => `
      <span class="inline-flex items-center gap-1.5 pl-2.5 pr-1 py-0.5 rounded-full text-xs bg-stone-200/80 dark:bg-white/10 text-stone-800 dark:text-[#d9e38c] border border-stone-300/70 dark:border-white/15">
        <span class="font-medium">${escapeHtml(u.full_name || u.internal_email)}</span>
        <span class="font-mono text-[10px] opacity-75">&lt;${escapeHtml(u.internal_email)}&gt;</span>
        <button type="button" data-remove-chip="${field}:${idx}" class="p-0.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10">
          <i data-lucide="x" class="w-3 h-3"></i>
        </button>
      </span>
    `
      )
      .join("");
    refreshIcons();

    container.querySelectorAll("[data-remove-chip]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [f, i] = btn.dataset.removeChip.split(":");
        state.compose[f].splice(Number(i), 1);
        renderChips(f);
      });
    });
  }

  function addChip(field, userObj) {
    const email = userObj.internal_email.trim().toLowerCase();
    if (!email) return;
    if (!state.compose[field].some((item) => item.internal_email === email)) {
      state.compose[field].push({
        full_name: userObj.full_name || email,
        internal_email: email,
        avatar_color: userObj.avatar_color || "#6366f1",
      });
      renderChips(field);
    }
    document.getElementById(`${field}-input`).value = "";
    document.getElementById(`${field}-dropdown`).classList.add("hidden");
  }

  function setupAutocomplete(field) {
    const input = document.getElementById(`${field}-input`);
    const dropdown = document.getElementById(`${field}-dropdown`);
    let timer = null;
    let activeIdx = -1;
    let currentResults = [];

    async function fetchSuggestions(query) {
      const users = await api(`/api/users/search?q=${encodeURIComponent(query)}`);
      const chosen = new Set(state.compose[field].map((u) => u.internal_email));
      currentResults = users.filter((u) => !chosen.has(u.internal_email));
      activeIdx = currentResults.length > 0 ? 0 : -1;
      renderDropdown();
    }

    function renderDropdown() {
      if (currentResults.length === 0) {
        dropdown.innerHTML = `<div class="px-3 py-2 text-xs text-slate-400">No matching colleagues found</div>`;
        dropdown.classList.remove("hidden");
        return;
      }
      dropdown.innerHTML = currentResults
        .map(
          (u, idx) => `
        <button
          type="button"
          data-suggest-idx="${idx}"
          class="w-full px-3 py-2 flex items-center gap-2.5 text-left transition-colors ${
            idx === activeIdx
              ? "bg-stone-200/70 dark:bg-white/10 text-stone-900 dark:text-white"
              : "hover:bg-stone-100 dark:hover:bg-white/[0.06] text-stone-700 dark:text-[#d6d1cd]"
          }"
        >
          <span class="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold text-white shrink-0" style="background-color:${escapeHtml(
            u.avatar_color
          )}">${escapeHtml(getInitials(u.full_name))}</span>
          <span class="min-w-0 flex-1">
            <span class="block text-xs font-semibold truncate">${escapeHtml(u.full_name)} <span class="font-normal text-stone-400">(${escapeHtml(
            u.role
          )})</span></span>
            <span class="block text-[11px] font-mono text-amber-700 dark:text-[#d9e38c] truncate">${escapeHtml(
              u.internal_email
            )}</span>
          </span>
        </button>
      `
        )
        .join("");
      dropdown.classList.remove("hidden");

      dropdown.querySelectorAll("[data-suggest-idx]").forEach((btn) => {
        btn.addEventListener("mousedown", (e) => {
          e.preventDefault();
          addChip(field, currentResults[Number(btn.dataset.suggestIdx)]);
        });
      });
    }

    input.addEventListener("focus", () => {
      fetchSuggestions(input.value.trim());
    });

    input.addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(() => fetchSuggestions(input.value.trim()), 120);
    });

    input.addEventListener("keydown", (e) => {
      if (e.key === "Backspace" && input.value === "" && state.compose[field].length > 0) {
        state.compose[field].pop();
        renderChips(field);
        return;
      }
      if (!dropdown.classList.contains("hidden")) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          if (currentResults.length > 0) {
            activeIdx = (activeIdx + 1) % currentResults.length;
            renderDropdown();
          }
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          if (currentResults.length > 0) {
            activeIdx = (activeIdx - 1 + currentResults.length) % currentResults.length;
            renderDropdown();
          }
        } else if (e.key === "Enter" || e.key === "Tab") {
          if (activeIdx >= 0 && currentResults[activeIdx]) {
            e.preventDefault();
            addChip(field, currentResults[activeIdx]);
          } else if (input.value.includes("@")) {
            e.preventDefault();
            const raw = input.value.trim().toLowerCase();
            addChip(field, { full_name: raw.split("@")[0], internal_email: raw });
          }
        } else if (e.key === "Escape") {
          dropdown.classList.add("hidden");
        }
      } else if (e.key === "Enter" && input.value.includes("@")) {
        e.preventDefault();
        const raw = input.value.trim().toLowerCase();
        addChip(field, { full_name: raw.split("@")[0], internal_email: raw });
      }
    });

    input.addEventListener("blur", () => {
      setTimeout(() => dropdown.classList.add("hidden"), 150);
    });
  }

  // Rich-Text Editor Controls
  function saveSelection() {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      state.compose.savedSelection = sel.getRangeAt(0).cloneRange();
    }
  }

  function restoreSelection() {
    const sel = window.getSelection();
    if (state.compose.savedSelection && sel) {
      sel.removeAllRanges();
      sel.addRange(state.compose.savedSelection);
    }
  }

  function setupEditorToolbar() {
    const editor = document.getElementById("compose-editor");
    const linkPopover = document.getElementById("link-popover");
    const linkInput = document.getElementById("link-url-input");

    document.querySelectorAll("[data-editor-cmd]").forEach((btn) => {
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const cmd = btn.dataset.editorCmd;
        editor.focus();

        if (cmd === "heading") {
          document.execCommand("formatBlock", false, "h3");
        } else if (cmd === "code") {
          const sel = window.getSelection();
          const selectedText = sel ? sel.toString() : "";
          if (selectedText) {
            document.execCommand("insertHTML", false, `<code>${escapeHtml(selectedText)}</code>`);
          } else {
            document.execCommand("insertHTML", false, `<code>code</code>&nbsp;`);
          }
        } else if (cmd === "link") {
          saveSelection();
          linkPopover.classList.remove("hidden");
          linkInput.value = "https://";
          linkInput.focus();
        } else {
          document.execCommand(cmd, false, null);
        }
      });
    });

    document.getElementById("link-apply-btn").addEventListener("click", () => {
      const url = linkInput.value.trim();
      linkPopover.classList.add("hidden");
      editor.focus();
      restoreSelection();
      if (url && /^https?:\/\//i.test(url)) {
        const sel = window.getSelection();
        if (sel && sel.toString()) {
          document.execCommand("createLink", false, url);
        } else {
          document.execCommand("insertHTML", false, `<a href="${escapeHtml(url)}" target="_blank">${escapeHtml(url)}</a>`);
        }
      }
    });

    document.getElementById("link-cancel-btn").addEventListener("click", () => {
      linkPopover.classList.add("hidden");
      editor.focus();
    });

    editor.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        sendComposeEmail();
      }
    });
  }

  async function sendComposeEmail() {
    const errEl = document.getElementById("compose-error");
    errEl.textContent = "";

    // Capture any un-committed email typed directly in To/CC input
    const toInputVal = document.getElementById("to-input").value.trim().toLowerCase();
    if (toInputVal.includes("@")) {
      addChip("to", { full_name: toInputVal.split("@")[0], internal_email: toInputVal });
    }
    const ccInputVal = document.getElementById("cc-input").value.trim().toLowerCase();
    if (ccInputVal.includes("@")) {
      addChip("cc", { full_name: ccInputVal.split("@")[0], internal_email: ccInputVal });
    }

    const recipient_emails = state.compose.to.map((u) => u.internal_email);
    const cc_emails = state.compose.cc.map((u) => u.internal_email);
    const subject = document.getElementById("compose-subject").value.trim();
    const body_html = document.getElementById("compose-editor").innerHTML.trim();
    const category = document.getElementById("compose-category").value;

    if (recipient_emails.length === 0) {
      errEl.textContent = "Please add at least one colleague in To.";
      document.getElementById("to-input").focus();
      return;
    }
    if (!subject) {
      errEl.textContent = "Please enter a subject.";
      document.getElementById("compose-subject").focus();
      return;
    }
    if (!document.getElementById("compose-editor").innerText.trim()) {
      errEl.textContent = "Message body cannot be empty.";
      document.getElementById("compose-editor").focus();
      return;
    }

    const sendBtn = document.getElementById("compose-send");
    sendBtn.disabled = true;
    try {
      await api("/api/emails", {
        method: "POST",
        body: JSON.stringify({
          recipient_emails,
          cc_emails,
          subject,
          body_html,
          category,
          parent_id: state.compose.parentId,
        }),
      });
      closeCompose();
      showToast("Delivered internally!", "success");
      await Promise.all([loadStats(), loadEmails(true)]);
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      sendBtn.disabled = false;
    }
  }

  // ==================== REPLY / FORWARD ====================
  function triggerReply(mode) {
    const email = state.selectedEmail;
    if (!email) return;

    const senderObj = {
      full_name: email.sender.full_name,
      internal_email: email.sender.internal_email,
      avatar_color: email.sender.avatar_color,
    };

    if (mode === "forward") {
      const subj = email.subject.startsWith("Fwd:") ? email.subject : `Fwd: ${email.subject}`;
      const quoted = `<p><br></p><blockquote><p><strong>Forwarded from ${escapeHtml(
        email.sender.full_name
      )} &lt;${escapeHtml(email.sender.internal_email)}&gt;</strong></p>${email.body_html}</blockquote>`;
      openCompose({
        title: "Forward Message",
        subject: subj,
        bodyHtml: quoted,
        category: email.category,
      });
      return;
    }

    const toList =
      email.sender.internal_email === currentUser.internal_email && email.recipient_users?.length
        ? email.recipient_users
        : [senderObj];

    let ccList = [];
    if (mode === "reply_all") {
      const all = [...(email.recipient_users || []), ...(email.cc_users || [])];
      const existing = new Set(toList.map((u) => u.internal_email));
      existing.add(currentUser.internal_email);
      ccList = all.filter((u) => !existing.has(u.internal_email));
    }

    const subj = email.subject.startsWith("Re:") ? email.subject : `Re: ${email.subject}`;
    openCompose({
      title: mode === "reply_all" ? "Reply All" : "Reply",
      to: toList,
      cc: ccList,
      subject: subj,
      category: email.category,
      parentId: email.id,
      bodyHtml: `<p><br></p>`,
    });
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    // Sidebar mobile drawer
    const sidebar = document.getElementById("sidebar");
    const backdrop = document.getElementById("sidebar-backdrop");
    function setMobileSidebar(open) {
      sidebar.classList.toggle("-translate-x-full", !open);
      backdrop.classList.toggle("hidden", !open);
    }
    document.getElementById("mobile-menu-btn")?.addEventListener("click", () => setMobileSidebar(true));
    document.getElementById("mobile-sidebar-close")?.addEventListener("click", () => setMobileSidebar(false));
    backdrop?.addEventListener("click", () => setMobileSidebar(false));

    document.getElementById("mobile-back-btn")?.addEventListener("click", () => {
      document.getElementById("reading-pane").classList.add("hidden");
      document.getElementById("reading-pane").classList.remove("flex");
      document.getElementById("list-pane").classList.remove("hidden");
    });

    // Folder clicks
    document.querySelectorAll(".folder-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.folder = btn.dataset.folder;
        state.filter = "all";
        updateNavStyles();
        loadEmails(false);
        setMobileSidebar(false);
        if (window.innerWidth < 1024) {
          document.getElementById("reading-pane").classList.add("hidden");
          document.getElementById("list-pane").classList.remove("hidden");
        }
      });
    });

    // Filter chips
    document.querySelectorAll(".filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.filter = chip.dataset.filter;
        updateNavStyles();
        loadEmails(true);
      });
    });

    // Search
    const searchInput = document.getElementById("search-input");
    const searchClear = document.getElementById("search-clear");
    let searchTimer = null;
    searchInput.addEventListener("input", () => {
      state.search = searchInput.value;
      searchClear.classList.toggle("hidden", !state.search);
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadEmails(true), 180);
    });
    searchClear.addEventListener("click", () => {
      searchInput.value = "";
      state.search = "";
      searchClear.classList.add("hidden");
      loadEmails(true);
    });

    // Theme toggle
    document.getElementById("btn-theme-toggle").addEventListener("click", () => {
      window.TobeTheme.toggle();
      refreshIcons();
    });

    // Logout
    document.getElementById("btn-logout").addEventListener("click", async () => {
      await fetch("/api/auth/logout", { method: "POST" });
      window.location.href = "/login";
    });

    // Compose triggers
    document.getElementById("btn-compose").addEventListener("click", () => openCompose());
    document.getElementById("mobile-compose-btn").addEventListener("click", () => openCompose());
    document.getElementById("quick-morning-btn").addEventListener("click", () => openCompose({ template: "morning" }));
    document.getElementById("quick-eod-btn").addEventListener("click", () => openCompose({ template: "eod" }));
    document.getElementById("cadence-morning-btn").addEventListener("click", () => openCompose({ template: "morning" }));
    document.getElementById("cadence-eod-btn").addEventListener("click", () => openCompose({ template: "eod" }));

    document.getElementById("tpl-morning-btn").addEventListener("click", applyMorningTemplate);
    document.getElementById("tpl-eod-btn").addEventListener("click", applyEodTemplate);
    document.getElementById("compose-close").addEventListener("click", closeCompose);
    document.getElementById("compose-discard").addEventListener("click", closeCompose);
    document.getElementById("compose-send").addEventListener("click", sendComposeEmail);

    document.getElementById("toggle-cc-btn").addEventListener("click", () => {
      const ccRow = document.getElementById("cc-row");
      ccRow.classList.toggle("hidden");
      if (!ccRow.classList.contains("hidden")) {
        document.getElementById("cc-input").focus();
      }
    });

    document.getElementById("compose-expand").addEventListener("click", () => {
      const dlg = document.getElementById("compose-dialog");
      state.compose.expanded = !state.compose.expanded;
      dlg.classList.toggle("sm:max-w-2xl", !state.compose.expanded);
      dlg.classList.toggle("sm:max-w-4xl", state.compose.expanded);
    });

    // Reading pane actions
    document.getElementById("action-reply").addEventListener("click", () => triggerReply("reply"));
    document.getElementById("action-reply-all").addEventListener("click", () => triggerReply("reply_all"));
    document.getElementById("action-forward").addEventListener("click", () => triggerReply("forward"));

    document.getElementById("action-star").addEventListener("click", async () => {
      if (!state.selectedEmail) return;
      await updateEmailFlags(state.selectedEmail.id, { is_starred: !state.selectedEmail.is_starred });
    });

    document.getElementById("action-toggle-read").addEventListener("click", async () => {
      if (!state.selectedEmail) return;
      await updateEmailFlags(state.selectedEmail.id, { is_read: !state.selectedEmail.is_read });
    });

    document.getElementById("action-delete").addEventListener("click", async () => {
      if (!state.selectedEmail) return;
      await updateEmailFlags(state.selectedEmail.id, { is_deleted: true });
      showToast("Moved to Trash");
    });

    document.getElementById("action-restore").addEventListener("click", async () => {
      if (!state.selectedEmail) return;
      await updateEmailFlags(state.selectedEmail.id, { is_deleted: false });
      showToast("Restored from Trash", "success");
    });

    document.getElementById("action-delete-forever").addEventListener("click", async () => {
      if (!state.selectedEmail) return;
      await api(`/api/emails/${state.selectedEmail.id}`, { method: "DELETE" });
      state.selectedId = null;
      state.selectedEmail = null;
      renderReadingPane(null);
      await Promise.all([loadStats(), loadEmails(false)]);
      showToast("Message permanently deleted");
    });

    // Account / Change Password Modal
    const accountModal = document.getElementById("account-modal");
    const cpAlert = document.getElementById("cp-alert");
    const cpForm = document.getElementById("change-password-form");

    function showCpAlert(msg, type = "error") {
      cpAlert.classList.remove(
        "hidden",
        "bg-rose-500/10",
        "text-rose-500",
        "border-rose-500/30",
        "bg-emerald-500/10",
        "text-emerald-500",
        "border-emerald-500/30"
      );
      if (type === "success") {
        cpAlert.classList.add("bg-emerald-500/10", "text-emerald-500", "border-emerald-500/30");
      } else {
        cpAlert.classList.add("bg-rose-500/10", "text-rose-500", "border-rose-500/30");
      }
      cpAlert.textContent = msg;
    }

    document.getElementById("btn-account-modal").addEventListener("click", () => {
      cpAlert.classList.add("hidden");
      cpForm.reset();
      accountModal.classList.remove("hidden");
      refreshIcons();
    });

    document.getElementById("account-modal-close").addEventListener("click", () => {
      accountModal.classList.add("hidden");
    });

    accountModal.addEventListener("click", (e) => {
      if (e.target === accountModal) accountModal.classList.add("hidden");
    });

    cpForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      cpAlert.classList.add("hidden");
      const current_password = document.getElementById("cp-current").value;
      const new_password = document.getElementById("cp-new").value;
      const confirm_password = document.getElementById("cp-confirm").value;

      if (new_password !== confirm_password) {
        showCpAlert("New password and confirmation do not match.");
        return;
      }

      const btn = document.getElementById("cp-submit");
      btn.disabled = true;
      try {
        await api("/api/auth/change-password", {
          method: "POST",
          body: JSON.stringify({ current_password, new_password, confirm_password }),
        });
        showCpAlert("Password updated successfully.", "success");
        cpForm.reset();
        showToast("Password changed!", "success");
      } catch (err) {
        showCpAlert(err.message);
      } finally {
        btn.disabled = false;
      }
    });

    // Global Keyboard Shortcuts
    document.addEventListener("keydown", (e) => {
      const target = e.target;
      const isTyping =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (e.key === "Escape") {
        if (!document.getElementById("compose-modal").classList.contains("hidden")) {
          closeCompose();
        } else if (!accountModal.classList.contains("hidden")) {
          accountModal.classList.add("hidden");
        }
        return;
      }

      if (isTyping) return;

      if (e.key === "c" || e.key === "C") {
        e.preventDefault();
        openCompose();
      } else if (e.key === "/") {
        e.preventDefault();
        searchInput.focus();
      } else if (e.key === "j" || e.key === "J") {
        if (state.emails.length === 0) return;
        const idx = state.emails.findIndex((em) => em.id === state.selectedId);
        const nextIdx = idx < state.emails.length - 1 ? idx + 1 : 0;
        selectEmail(state.emails[nextIdx].id);
      } else if (e.key === "k" || e.key === "K") {
        if (state.emails.length === 0) return;
        const idx = state.emails.findIndex((em) => em.id === state.selectedId);
        const prevIdx = idx > 0 ? idx - 1 : state.emails.length - 1;
        selectEmail(state.emails[prevIdx].id);
      } else if ((e.key === "s" || e.key === "S") && state.selectedEmail) {
        updateEmailFlags(state.selectedEmail.id, { is_starred: !state.selectedEmail.is_starred });
      } else if ((e.key === "r" || e.key === "R") && state.selectedEmail) {
        e.preventDefault();
        triggerReply("reply");
      } else if ((e.key === "e" || e.key === "E") && state.selectedEmail && !state.selectedEmail.is_deleted) {
        updateEmailFlags(state.selectedEmail.id, { is_deleted: true });
        showToast("Moved to Trash");
      }
    });
  }

  // Boot
  renderUserProfile();
  updateNavStyles();
  setupAutocomplete("to");
  setupAutocomplete("cc");
  setupEditorToolbar();
  bindEvents();
  refreshIcons();

  Promise.all([loadStats(), loadEmails(false)]).then(() => {
    if (state.emails.length > 0 && window.innerWidth >= 1024) {
      selectEmail(state.emails[0].id);
    }
  });
})();
