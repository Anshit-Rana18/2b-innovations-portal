(function () {
  const currentUser = window.CURRENT_USER;
  if (!currentUser) return;

  const state = {
    mode: "mail", // "mail" | "chat"
    folder: "inbox",
    filter: "all",
    search: "",
    emails: [],
    selectedId: null,
    selectedEmail: null,
    stats: null,
    colleagues: [],
    onlineUserIds: new Set([currentUser.id]),
    chat: {
      rooms: [],
      filter: "all",
      search: "",
      selectedRoomId: null,
      messages: [],
      typingTimers: new Map(),
      lastTypingSentAt: 0,
    },
    ws: {
      socket: null,
      reconnectDelay: 1000,
      pingInterval: null,
    },
    compose: {
      to: [],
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

  function linkifyText(text) {
    const escaped = escapeHtml(text);
    return escaped.replace(
      /(https?:\/\/[^\s<]+)/g,
      '<a href="$1" target="_blank" rel="noopener noreferrer" class="underline text-amber-600 dark:text-[#d9e38c]">$1</a>'
    );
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

  function showToast(message, type = "info", onClick = null, subtitle = "") {
    const container = document.getElementById("toast-container");
    const el = document.createElement("div");
    const colorClass =
      type === "error"
        ? "border-rose-500/35 bg-rose-950/90 text-rose-100"
        : type === "success"
        ? "border-emerald-500/35 bg-emerald-950/90 text-emerald-100"
        : "border-white/15 bg-[#1b1a1b]/95 text-[#f7f5f3]";
    el.className = `pointer-events-auto px-4 py-3 rounded-2xl border text-xs shadow-2xl backdrop-blur-xl animate-fade-slide ${colorClass} ${
      onClick ? "cursor-pointer hover:border-[#d9e38c]/50" : ""
    }`;

    el.innerHTML = `
      <div class="font-semibold leading-snug">${escapeHtml(message)}</div>
      ${subtitle ? `<div class="text-[11px] opacity-80 mt-0.5 line-clamp-2">${escapeHtml(subtitle)}</div>` : ""}
    `;

    if (onClick) {
      el.addEventListener("click", () => {
        onClick();
        el.remove();
      });
    }

    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 180ms ease";
      setTimeout(() => el.remove(), 200);
    }, 4500);
  }

  function sendBrowserNotification(title, body, onClick) {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    if (document.visibilityState === "visible" && document.hasFocus()) return;
    try {
      const n = new Notification(title, { body });
      n.onclick = () => {
        window.focus();
        if (onClick) onClick();
        n.close();
      };
    } catch {}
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

  function updateUnreadBadgesUI() {
    const mailUnread = state.stats?.unread_count || 0;
    const chatUnread = state.chat.rooms.reduce((acc, r) => acc + (r.unread_count || 0), 0);

    const mailModeBadge = document.getElementById("badge-mode-mail");
    if (mailUnread > 0) {
      mailModeBadge.textContent = mailUnread;
      mailModeBadge.classList.remove("hidden");
    } else {
      mailModeBadge.classList.add("hidden");
    }

    const chatModeBadge = document.getElementById("badge-mode-chat");
    if (chatUnread > 0) {
      chatModeBadge.textContent = chatUnread;
      chatModeBadge.classList.remove("hidden");
    } else {
      chatModeBadge.classList.add("hidden");
    }

    const total = mailUnread + chatUnread;
    const brand = window.APP_CONFIG?.workspaceBrand || "ToBe Innovations";
    document.title = total > 0 ? `(${total}) ${brand}` : `${brand} — Mail, Team Chat & Daily Reports`;
  }

  function setMode(mode) {
    state.mode = mode;
    const isMail = mode === "mail";

    document.getElementById("mail-workspace").classList.toggle("hidden", !isMail);
    document.getElementById("chat-workspace").classList.toggle("hidden", isMail);
    document.getElementById("chat-workspace").classList.toggle("flex", !isMail);

    document.getElementById("sidebar-mail-nav").classList.toggle("hidden", !isMail);
    document.getElementById("sidebar-chat-nav").classList.toggle("hidden", isMail);

    const mailBtn = document.getElementById("mode-btn-mail");
    const chatBtn = document.getElementById("mode-btn-chat");

    [
      [mailBtn, isMail],
      [chatBtn, !isMail],
    ].forEach(([btn, active]) => {
      btn.classList.toggle("bg-white", active);
      btn.classList.toggle("dark:bg-white/15", active);
      btn.classList.toggle("text-stone-900", active);
      btn.classList.toggle("dark:text-white", active);
      btn.classList.toggle("shadow-sm", active);
      btn.classList.toggle("text-stone-500", !active);
      btn.classList.toggle("dark:text-[#a69f9a]", !active);
    });

    if (!isMail) {
      renderChatRoomsList();
      renderColleaguesDirectory();
    }
    refreshIcons();
  }

  // ==================== USER PROFILE & COLLEAGUES ====================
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
    document.getElementById("modal-user-role").textContent = currentUser.role + (currentUser.is_admin ? " (Admin)" : "");
    document.getElementById("modal-user-email").textContent = currentUser.internal_email;

    document.getElementById("cadence-date-label").textContent = new Date().toLocaleDateString([], {
      month: "short",
      day: "numeric",
    });
  }

  async function loadColleagues() {
    state.colleagues = await api("/api/users/search?q=");
    if (state.mode === "chat") {
      renderColleaguesDirectory();
    }
  }

  // ==================== MAIL STATS & LIST ====================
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

    updateUnreadBadgesUI();
  }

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
      listEl.innerHTML = `<div class="p-8 text-center text-xs text-stone-400">Loading messages...</div>`;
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
          <div class="w-11 h-11 mx-auto rounded-xl bg-stone-100 dark:bg-white/[0.05] flex items-center justify-center text-stone-400">
            <i data-lucide="inbox" class="w-5 h-5"></i>
          </div>
          <div class="text-sm font-medium text-stone-700 dark:text-stone-200">No messages here</div>
          <p class="text-xs text-stone-400">Try clearing filters or compose a new report.</p>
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
                      ? "font-bold text-stone-900 dark:text-white"
                      : "font-medium text-stone-700 dark:text-stone-200"
                  }">
                    ${escapeHtml(displayParty)}
                  </span>
                  <span class="text-[11px] font-mono text-stone-400 shrink-0">
                    ${escapeHtml(formatRelativeTime(email.created_at))}
                  </span>
                </div>

                <div class="text-[11px] font-mono text-stone-400 dark:text-stone-500 truncate">
                  ${escapeHtml(displayAddr)}
                </div>

                <div class="flex items-center gap-2">
                  <span class="text-xs truncate flex-1 ${
                    !email.is_read
                      ? "font-semibold text-stone-900 dark:text-white"
                      : "font-medium text-stone-700 dark:text-stone-300"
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
                  <p class="text-[11px] text-stone-500 dark:text-stone-400 truncate flex-1">
                    ${escapeHtml(email.snippet)}
                  </p>
                  <button
                    type="button"
                    data-row-star="${email.id}"
                    title="Star"
                    class="p-1 rounded hover:bg-stone-200/70 dark:hover:bg-white/10 transition-opacity ${
                      email.is_starred
                        ? "text-amber-400 opacity-100"
                        : "text-stone-400 opacity-0 group-hover:opacity-100"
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
        selectEmail(Number(row.dataset.emailId));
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

    const starBtn = document.getElementById("action-star");
    starBtn.classList.toggle("text-amber-400", email.is_starred);
    starBtn.innerHTML = `<i data-lucide="star" class="w-4 h-4 ${email.is_starred ? "fill-amber-400" : ""}"></i>`;

    const readBtn = document.getElementById("action-toggle-read");
    readBtn.title = email.is_read ? "Mark as unread" : "Mark as read";
    readBtn.innerHTML = `<i data-lucide="${email.is_read ? "mail" : "mail-open"}" class="w-4 h-4"></i>`;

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

  // ==================== TEAMS CHAT & GROUPS ====================
  function updateChatFilterStyles() {
    document.querySelectorAll(".chat-filter-chip").forEach((chip) => {
      const active = chip.dataset.chatFilter === state.chat.filter;
      chip.classList.toggle("bg-stone-900", active);
      chip.classList.toggle("dark:bg-white", active);
      chip.classList.toggle("text-white", active);
      chip.classList.toggle("dark:text-[#141416]", active);
      chip.classList.toggle("bg-stone-100", !active);
      chip.classList.toggle("dark:bg-white/[0.055]", !active);
      chip.classList.toggle("text-stone-600", !active);
      chip.classList.toggle("dark:text-[#b6b0ab]", !active);
    });
  }

  async function loadChatRooms() {
    state.chat.rooms = await api("/api/chat/rooms");
    renderChatRoomsList();
    updateUnreadBadgesUI();
    if (state.chat.selectedRoomId) {
      const currentRoom = state.chat.rooms.find((r) => r.id === state.chat.selectedRoomId);
      if (currentRoom) renderChatHeader(currentRoom);
    }
  }

  function getDirectPartner(room) {
    if (!room || room.room_type !== "direct") return null;
    return room.members.find((m) => m.id !== currentUser.id) || room.members[0] || null;
  }

  function renderChatRoomsList() {
    updateChatFilterStyles();
    const listEl = document.getElementById("chat-rooms-list");
    const term = state.chat.search.trim().toLowerCase();

    const filtered = state.chat.rooms.filter((room) => {
      if (state.chat.filter !== "all" && room.room_type !== state.chat.filter) return false;
      if (!term) return true;
      return (
        room.name.toLowerCase().includes(term) ||
        (room.description || "").toLowerCase().includes(term) ||
        room.members.some((m) => m.internal_email.includes(term) || m.full_name.toLowerCase().includes(term))
      );
    });

    if (filtered.length === 0) {
      listEl.innerHTML = `
        <div class="p-6 text-center text-xs text-stone-400">
          No conversations match your filter. Create a group or click a colleague below.
        </div>
      `;
      return;
    }

    listEl.innerHTML = filtered
      .map((room) => {
        const isSelected = room.id === state.chat.selectedRoomId;
        const partner = getDirectPartner(room);
        const isOnline = partner ? state.onlineUserIds.has(partner.id) : false;
        const preview = room.last_message
          ? `${room.last_message.sender.id === currentUser.id ? "You: " : `${room.last_message.sender.full_name}: `}${room.last_message.content}`
          : room.room_type === "group"
          ? `${room.members.length} members`
          : partner?.internal_email || "Start chatting";

        return `
          <div
            data-room-id="${room.id}"
            class="chat-room-row px-4 py-3 cursor-pointer transition-all ${
              isSelected
                ? "bg-stone-900/[0.07] dark:bg-white/[0.1] border-l-2 border-l-stone-900 dark:border-l-[#d9e38c]"
                : "hover:bg-stone-100/80 dark:hover:bg-white/[0.045] border-l-2 border-l-transparent"
            }"
          >
            <div class="flex items-center gap-3">
              <div class="relative shrink-0">
                ${
                  room.room_type === "group"
                    ? `<div class="w-9 h-9 rounded-2xl bg-stone-800 dark:bg-white/10 text-white dark:text-[#d9e38c] border border-white/10 flex items-center justify-center font-display font-bold text-xs">#</div>`
                    : `<div class="w-9 h-9 rounded-full flex items-center justify-center text-xs font-display font-bold text-white" style="background-color:${escapeHtml(
                        partner?.avatar_color || "#d97706"
                      )}">${escapeHtml(getInitials(room.name))}</div>`
                }
                ${
                  room.room_type === "direct"
                    ? `<span class="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ${
                        isOnline ? "bg-emerald-400" : "bg-stone-400"
                      } ring-2 ring-white dark:ring-[#222021]"></span>`
                    : ""
                }
              </div>

              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-semibold text-stone-900 dark:text-[#f7f5f3] truncate">
                    ${escapeHtml(room.name)}
                  </span>
                  <span class="text-[10px] font-mono text-stone-400 shrink-0">
                    ${escapeHtml(formatRelativeTime(room.last_message?.created_at || room.updated_at))}
                  </span>
                </div>
                <div class="flex items-center justify-between gap-2 mt-0.5">
                  <p class="text-[11px] text-stone-500 dark:text-[#a69f9a] truncate flex-1">
                    ${escapeHtml(preview)}
                  </p>
                  ${
                    room.unread_count > 0
                      ? `<span class="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-orange-500 text-white shrink-0">${room.unread_count}</span>`
                      : ""
                  }
                </div>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    listEl.querySelectorAll(".chat-room-row").forEach((row) => {
      row.addEventListener("click", () => selectChatRoom(Number(row.dataset.roomId)));
    });
  }

  function renderColleaguesDirectory() {
    const dirEl = document.getElementById("chat-colleagues-list");
    const term = state.chat.search.trim().toLowerCase();
    const others = state.colleagues.filter((u) => {
      if (u.id === currentUser.id) return false;
      if (!term) return true;
      return u.full_name.toLowerCase().includes(term) || u.internal_email.includes(term) || u.role.toLowerCase().includes(term);
    });

    if (others.length === 0) {
      dirEl.innerHTML = `<div class="text-xs text-stone-400 px-1 py-2">No other colleagues registered yet.</div>`;
      return;
    }

    dirEl.innerHTML = others
      .map((u) => {
        const online = state.onlineUserIds.has(u.id);
        return `
          <button
            type="button"
            data-dm-user-id="${u.id}"
            class="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-2xl hover:bg-stone-200/60 dark:hover:bg-white/[0.06] transition-colors text-left"
          >
            <div class="relative shrink-0">
              <div class="w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold text-white" style="background-color:${escapeHtml(
                u.avatar_color
              )}">${escapeHtml(getInitials(u.full_name))}</div>
              <span class="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full ${
                online ? "bg-emerald-400" : "bg-stone-400"
              } ring-2 ring-white dark:ring-[#222021]"></span>
            </div>
            <div class="min-w-0 flex-1">
              <div class="text-xs font-medium text-stone-800 dark:text-[#f7f5f3] truncate flex items-center gap-1.5">
                <span>${escapeHtml(u.full_name)}</span>
                ${u.is_admin ? `<span class="text-[9px] px-1.5 py-0.2 rounded-full bg-[#d9e38c]/20 text-amber-700 dark:text-[#d9e38c]">Admin</span>` : ""}
              </div>
              <div class="text-[10px] font-mono text-stone-500 dark:text-[#9c9590] truncate">${escapeHtml(u.internal_email)}</div>
            </div>
            <span class="text-[10px] text-stone-400">${online ? "Online" : "Offline"}</span>
          </button>
        `;
      })
      .join("");

    dirEl.querySelectorAll("[data-dm-user-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const room = await api("/api/chat/direct", {
          method: "POST",
          body: JSON.stringify({ target_user_id: Number(btn.dataset.dmUserId) }),
        });
        await loadChatRooms();
        await selectChatRoom(room.id);
      });
    });
  }

  function renderChatHeader(room) {
    const avatar = document.getElementById("chat-header-avatar");
    const partner = getDirectPartner(room);
    if (room.room_type === "group") {
      avatar.textContent = "#";
      avatar.style.backgroundColor = "#2c292b";
      document.getElementById("chat-header-title").textContent = room.name;
      document.getElementById("chat-header-subtitle").textContent =
        room.description || `${room.members.length} member${room.members.length === 1 ? "" : "s"}`;
      const onlineMembers = room.members.filter((m) => state.onlineUserIds.has(m.id)).length;
      document.getElementById("chat-header-status").textContent = `${onlineMembers} online`;
      document.getElementById("chat-header-status").className = "text-[11px] font-medium text-emerald-500";
    } else {
      avatar.textContent = getInitials(room.name);
      avatar.style.backgroundColor = partner?.avatar_color || "#d97706";
      document.getElementById("chat-header-title").textContent = room.name;
      document.getElementById("chat-header-subtitle").textContent = partner?.internal_email || "";
      const isOnline = partner ? state.onlineUserIds.has(partner.id) : false;
      document.getElementById("chat-header-status").textContent = isOnline ? "Online" : "Offline";
      document.getElementById("chat-header-status").className = isOnline
        ? "text-[11px] font-medium text-emerald-500"
        : "text-[11px] font-medium text-stone-400";
    }

    const isGroup = room.room_type === "group";
    document.getElementById("btn-group-members").classList.toggle("hidden", !isGroup);
    document.getElementById("btn-leave-group").classList.toggle("hidden", !isGroup);
  }

  async function selectChatRoom(roomId) {
    state.chat.selectedRoomId = roomId;
    renderChatRoomsList();

    if (window.innerWidth < 1024) {
      document.getElementById("chat-list-pane").classList.add("hidden");
      document.getElementById("chat-thread-pane").classList.remove("hidden");
      document.getElementById("chat-thread-pane").classList.add("flex");
    }

    const room = state.chat.rooms.find((r) => r.id === roomId);
    if (room) {
      room.unread_count = 0;
      renderChatHeader(room);
      renderChatRoomsList();
      updateUnreadBadgesUI();
    }

    document.getElementById("chat-empty").classList.add("hidden");
    document.getElementById("chat-active").classList.remove("hidden");
    document.getElementById("chat-active").classList.add("flex");

    state.chat.messages = await api(`/api/chat/rooms/${roomId}/messages`);
    renderChatMessages();
    refreshIcons();
    document.getElementById("chat-message-input").focus();
  }

  function renderChatMessages() {
    const feed = document.getElementById("chat-messages");
    if (state.chat.messages.length === 0) {
      feed.innerHTML = `
        <div class="h-full flex flex-col items-center justify-center text-center text-xs text-stone-400 py-12">
          No messages yet. Say hello to start the conversation!
        </div>
      `;
      return;
    }

    feed.innerHTML = state.chat.messages
      .map((msg) => {
        const isOwn = msg.sender.id === currentUser.id;
        return `
          <div class="flex items-start gap-2.5 ${isOwn ? "flex-row-reverse" : ""} animate-fade-slide">
            <div class="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-display font-bold text-white shrink-0 mt-0.5" style="background-color:${escapeHtml(
              msg.sender.avatar_color
            )}">${escapeHtml(getInitials(msg.sender.full_name))}</div>
            <div class="max-w-[78%] sm:max-w-[70%] space-y-1 ${isOwn ? "items-end text-right" : ""}">
              <div class="flex items-center gap-2 text-[11px] ${isOwn ? "justify-end" : ""}">
                <span class="font-semibold text-stone-800 dark:text-[#f7f5f3]">${escapeHtml(
                  isOwn ? "You" : msg.sender.full_name
                )}</span>
                ${
                  msg.sender.is_admin
                    ? `<span class="text-[9px] px-1.5 py-0.2 rounded-full bg-[#d9e38c]/20 text-amber-700 dark:text-[#d9e38c]">Admin</span>`
                    : ""
                }
                <span class="font-mono text-[10px] text-stone-400">${escapeHtml(
                  formatRelativeTime(msg.created_at)
                )}</span>
              </div>
              <div class="inline-block text-left px-3.5 py-2.5 rounded-2xl text-[13px] leading-relaxed whitespace-pre-wrap break-words ${
                isOwn
                  ? "bg-stone-900 dark:bg-white text-white dark:text-[#141416] rounded-tr-sm shadow-sm"
                  : "bento-card text-stone-900 dark:text-[#f7f5f3] rounded-tl-sm"
              }">${linkifyText(msg.content)}</div>
            </div>
          </div>
        `;
      })
      .join("");

    feed.scrollTop = feed.scrollHeight;
  }

  async function sendChatMessage() {
    const roomId = state.chat.selectedRoomId;
    const input = document.getElementById("chat-message-input");
    const content = input.value.trim();
    if (!roomId || !content) return;

    input.value = "";
    input.style.height = "auto";
    try {
      const msg = await api(`/api/chat/rooms/${roomId}/messages`, {
        method: "POST",
        body: JSON.stringify({ content }),
      });
      if (!state.chat.messages.some((m) => m.id === msg.id)) {
        state.chat.messages.push(msg);
        renderChatMessages();
      }
      const room = state.chat.rooms.find((r) => r.id === roomId);
      if (room) {
        room.last_message = msg;
        room.updated_at = msg.created_at;
        state.chat.rooms.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
        renderChatRoomsList();
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  // ==================== REAL-TIME WEBSOCKET HUB ====================
  function updateWsIndicator(connected) {
    const dot = document.getElementById("ws-status-dot");
    const label = document.getElementById("ws-status-label");
    if (connected) {
      dot.className = "w-1.5 h-1.5 rounded-full bg-emerald-400";
      label.textContent = "Live Sync";
    } else {
      dot.className = "w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse";
      label.textContent = "Reconnecting...";
    }
  }

  function connectWebSocket() {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    const ws = new WebSocket(wsUrl);
    state.ws.socket = ws;

    ws.onopen = () => {
      updateWsIndicator(true);
      state.ws.reconnectDelay = 1000;
      clearInterval(state.ws.pingInterval);
      state.ws.pingInterval = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 25000);
      // Sync state cleanly after reconnect
      loadStats();
      loadChatRooms();
      loadColleagues();
    };

    ws.onmessage = async (event) => {
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }

      if (data.type === "presence") {
        state.onlineUserIds = new Set(data.online_user_ids || []);
        document.getElementById("online-count-pill").textContent = `${state.onlineUserIds.size} online`;
        if (state.mode === "chat") {
          renderChatRoomsList();
          renderColleaguesDirectory();
          const currentRoom = state.chat.rooms.find((r) => r.id === state.chat.selectedRoomId);
          if (currentRoom) renderChatHeader(currentRoom);
        }
      } else if (data.type === "new_email") {
        const email = data.email;
        await loadStats();
        if (state.mode === "mail" && (state.folder === "inbox" || (state.folder === "daily_reports" && email.category !== "general"))) {
          if (!state.emails.some((e) => e.id === email.id)) {
            state.emails.unshift(email);
            document.getElementById("folder-subtitle-count").textContent = state.emails.length;
            renderEmailList();
          }
        }
        const openEmailFn = () => {
          setMode("mail");
          state.folder = "inbox";
          updateNavStyles();
          loadEmails(false).then(() => selectEmail(email.id));
        };
        showToast(`New mail from ${email.sender.full_name}`, "info", openEmailFn, email.subject);
        sendBrowserNotification(`Mail: ${email.sender.full_name}`, email.subject, openEmailFn);
      } else if (data.type === "new_chat_message") {
        const { room_id, room_name, room_type, message } = data;
        let room = state.chat.rooms.find((r) => r.id === room_id);
        if (!room) {
          await loadChatRooms();
          room = state.chat.rooms.find((r) => r.id === room_id);
        }
        const isViewingRoom = state.mode === "chat" && state.chat.selectedRoomId === room_id;

        if (room) {
          room.last_message = message;
          room.updated_at = message.created_at;
          if (!isViewingRoom && message.sender.id !== currentUser.id) {
            room.unread_count = (room.unread_count || 0) + 1;
          }
          state.chat.rooms.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
          renderChatRoomsList();
          updateUnreadBadgesUI();
        }

        if (isViewingRoom) {
          if (!state.chat.messages.some((m) => m.id === message.id)) {
            state.chat.messages.push(message);
            renderChatMessages();
          }
          if (message.sender.id !== currentUser.id) {
            api(`/api/chat/rooms/${room_id}/read`, { method: "POST" }).catch(() => {});
          }
        } else if (message.sender.id !== currentUser.id) {
          const title =
            room_type === "group"
              ? `${message.sender.full_name} in #${room_name}`
              : `Message from ${message.sender.full_name}`;
          const openChatFn = () => {
            setMode("chat");
            selectChatRoom(room_id);
          };
          showToast(title, "info", openChatFn, message.content);
          sendBrowserNotification(title, message.content, openChatFn);
        }
      } else if (data.type === "room_updated") {
        const updated = data.room;
        const idx = state.chat.rooms.findIndex((r) => r.id === updated.id);
        if (idx !== -1) state.chat.rooms[idx] = updated;
        else state.chat.rooms.unshift(updated);
        state.chat.rooms.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
        renderChatRoomsList();
        updateUnreadBadgesUI();
        if (state.chat.selectedRoomId === updated.id) {
          renderChatHeader(updated);
        }
      } else if (data.type === "room_removed") {
        state.chat.rooms = state.chat.rooms.filter((r) => r.id !== data.room_id);
        if (state.chat.selectedRoomId === data.room_id) {
          state.chat.selectedRoomId = null;
          document.getElementById("chat-empty").classList.remove("hidden");
          document.getElementById("chat-active").classList.add("hidden");
        }
        renderChatRoomsList();
        updateUnreadBadgesUI();
      } else if (data.type === "typing") {
        if (state.mode === "chat" && state.chat.selectedRoomId === data.room_id && data.user_id !== currentUser.id) {
          const ind = document.getElementById("chat-typing-indicator");
          ind.textContent = `${data.full_name} is typing...`;
          ind.classList.remove("hidden");
          clearTimeout(state.chat.typingTimers.get(data.room_id));
          state.chat.typingTimers.set(
            data.room_id,
            setTimeout(() => ind.classList.add("hidden"), 2200)
          );
        }
      }
    };

    ws.onclose = () => {
      updateWsIndicator(false);
      clearInterval(state.ws.pingInterval);
      setTimeout(connectWebSocket, state.ws.reconnectDelay);
      state.ws.reconnectDelay = Math.min(state.ws.reconnectDelay * 2, 15000);
    };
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
        avatar_color: userObj.avatar_color || "#d97706",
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
        dropdown.innerHTML = `<div class="px-3 py-2 text-xs text-stone-400">No matching colleagues found</div>`;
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

    input.addEventListener("focus", () => fetchSuggestions(input.value.trim()));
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

  // ==================== GROUP MODALS ====================
  function openCreateGroupModal() {
    document.getElementById("group-form").reset();
    document.getElementById("group-error").classList.add("hidden");
    const checklist = document.getElementById("group-member-checklist");
    const others = state.colleagues.filter((u) => u.id !== currentUser.id);

    if (others.length === 0) {
      checklist.innerHTML = `<div class="text-xs text-stone-400 py-2">No other colleagues yet — you can still create the group and add members later.</div>`;
    } else {
      checklist.innerHTML = others
        .map(
          (u) => `
        <label class="flex items-center gap-2.5 px-3 py-2 rounded-2xl border border-stone-200/70 dark:border-white/[0.08] hover:bg-stone-100 dark:hover:bg-white/[0.05] cursor-pointer">
          <input type="checkbox" value="${u.id}" class="group-member-cb w-4 h-4 rounded" />
          <span class="w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0" style="background-color:${escapeHtml(
            u.avatar_color
          )}">${escapeHtml(getInitials(u.full_name))}</span>
          <span class="min-w-0 flex-1">
            <span class="block text-xs font-semibold text-stone-900 dark:text-[#f7f5f3] truncate">${escapeHtml(u.full_name)}</span>
            <span class="block text-[10px] font-mono text-stone-500 dark:text-[#a69f9a] truncate">${escapeHtml(u.internal_email)}</span>
          </span>
        </label>
      `
        )
        .join("");
    }
    document.getElementById("group-modal").classList.remove("hidden");
    refreshIcons();
  }

  function openGroupMembersModal() {
    const room = state.chat.rooms.find((r) => r.id === state.chat.selectedRoomId);
    if (!room || room.room_type !== "group") return;

    const currentIds = new Set(room.members.map((m) => m.id));
    document.getElementById("members-current-list").innerHTML = room.members
      .map(
        (m) => `
      <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-2xl bento-card">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0" style="background-color:${escapeHtml(
            m.avatar_color
          )}">${escapeHtml(getInitials(m.full_name))}</span>
          <div class="min-w-0">
            <div class="text-xs font-semibold text-stone-900 dark:text-[#f7f5f3] truncate">${escapeHtml(m.full_name)}</div>
            <div class="text-[10px] font-mono text-stone-400 truncate">${escapeHtml(m.internal_email)}</div>
          </div>
        </div>
        ${
          m.id !== currentUser.id
            ? `<button type="button" data-remove-member="${m.id}" class="text-[11px] px-2.5 py-1 rounded-full border border-rose-500/30 text-rose-500 hover:bg-rose-500/10">Remove</button>`
            : `<span class="text-[10px] font-mono text-stone-400">You</span>`
        }
      </div>
    `
      )
      .join("");

    const nonMembers = state.colleagues.filter((u) => !currentIds.has(u.id));
    const addList = document.getElementById("members-add-list");
    if (nonMembers.length === 0) {
      addList.innerHTML = `<div class="text-xs text-stone-400">All registered colleagues are already in this group.</div>`;
    } else {
      addList.innerHTML = nonMembers
        .map(
          (u) => `
        <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-2xl border border-stone-200/70 dark:border-white/[0.08]">
          <div class="min-w-0">
            <div class="text-xs font-semibold text-stone-900 dark:text-[#f7f5f3] truncate">${escapeHtml(u.full_name)}</div>
            <div class="text-[10px] font-mono text-stone-400 truncate">${escapeHtml(u.internal_email)}</div>
          </div>
          <button type="button" data-add-member="${u.id}" class="cta-pill text-[11px] px-3 py-1 rounded-full font-semibold">Add</button>
        </div>
      `
        )
        .join("");
    }

    document.querySelectorAll("[data-add-member]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(`/api/chat/groups/${room.id}/members`, {
          method: "POST",
          body: JSON.stringify({ user_ids: [Number(btn.dataset.addMember)] }),
        });
        await loadChatRooms();
        openGroupMembersModal();
      });
    });

    document.querySelectorAll("[data-remove-member]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await api(`/api/chat/groups/${room.id}/members/${Number(btn.dataset.removeMember)}`, {
            method: "DELETE",
          });
          await loadChatRooms();
          openGroupMembersModal();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    document.getElementById("members-modal").classList.remove("hidden");
  }

  // ==================== ADMIN CONTROLS MODAL ====================
  async function refreshAdminUsersList() {
    if (!currentUser.is_admin) return;
    const users = await api("/api/admin/users");
    const listEl = document.getElementById("admin-users-list");
    listEl.innerHTML = users
      .map(
        (u) => `
      <div class="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl bento-card">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-bold text-white shrink-0" style="background-color:${escapeHtml(
            u.avatar_color
          )}">${escapeHtml(getInitials(u.full_name))}</div>
          <div class="min-w-0">
            <div class="text-xs font-semibold text-stone-900 dark:text-[#f7f5f3] flex items-center gap-1.5 truncate">
              <span>${escapeHtml(u.full_name)}</span>
              <span class="text-[10px] px-2 py-0.2 rounded-full ${
                u.is_admin
                  ? "bg-[#d9e38c]/20 text-amber-700 dark:text-[#d9e38c] font-bold"
                  : "bg-stone-200/70 dark:bg-white/10 text-stone-600 dark:text-[#a69f9a]"
              }">${u.is_admin ? "Admin" : "User"}</span>
            </div>
            <div class="text-[11px] font-mono text-stone-500 dark:text-[#9c9590] truncate">${escapeHtml(u.internal_email)} &middot; ${escapeHtml(
          u.role
        )}</div>
          </div>
        </div>
        ${
          u.id === currentUser.id
            ? `<span class="text-[11px] text-stone-400 font-mono">You</span>`
            : `<button
                type="button"
                data-toggle-admin="${u.id}"
                data-next-admin="${!u.is_admin}"
                class="px-3 py-1.5 rounded-full text-[11px] font-semibold border transition-colors ${
                  u.is_admin
                    ? "border-rose-500/30 text-rose-400 hover:bg-rose-500/10"
                    : "border-stone-300/70 dark:border-white/15 text-stone-800 dark:text-[#d9e38c] hover:bg-white/10"
                }"
              >
                ${u.is_admin ? "Make User" : "Make Admin"}
              </button>`
        }
      </div>
    `
      )
      .join("");

    listEl.querySelectorAll("[data-toggle-admin]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await api(`/api/admin/users/${btn.dataset.toggleAdmin}/role`, {
            method: "PATCH",
            body: JSON.stringify({ is_admin: btn.dataset.nextAdmin === "true" }),
          });
          showToast("Role updated!", "success");
          await Promise.all([refreshAdminUsersList(), loadColleagues()]);
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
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

    document.getElementById("chat-mobile-back-btn")?.addEventListener("click", () => {
      document.getElementById("chat-thread-pane").classList.add("hidden");
      document.getElementById("chat-thread-pane").classList.remove("flex");
      document.getElementById("chat-list-pane").classList.remove("hidden");
    });

    // Mode Switcher
    document.getElementById("mode-btn-mail").addEventListener("click", () => {
      setMode("mail");
      setMobileSidebar(false);
    });
    document.getElementById("mode-btn-chat").addEventListener("click", () => {
      setMode("chat");
      setMobileSidebar(false);
    });

    // Desktop Notification Permission
    document.getElementById("btn-notify-perm")?.addEventListener("click", async () => {
      if (!("Notification" in window)) {
        showToast("Browser notifications are not supported here.", "error");
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm === "granted") {
        showToast("Desktop notifications enabled!", "success");
      } else {
        showToast("Notification permission not granted.", "info");
      }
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

    document.querySelectorAll(".filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.filter = chip.dataset.filter;
        updateNavStyles();
        loadEmails(true);
      });
    });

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

    // Chat filters & search
    document.querySelectorAll(".chat-filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.chat.filter = chip.dataset.chatFilter;
        renderChatRoomsList();
      });
    });
    document.getElementById("chat-search-input").addEventListener("input", (e) => {
      state.chat.search = e.target.value;
      renderChatRoomsList();
      renderColleaguesDirectory();
    });

    // Chat composer
    const chatInput = document.getElementById("chat-message-input");
    chatInput.addEventListener("input", () => {
      chatInput.style.height = "auto";
      chatInput.style.height = Math.min(chatInput.scrollHeight, 128) + "px";

      const now = Date.now();
      if (
        state.chat.selectedRoomId &&
        state.ws.socket?.readyState === WebSocket.OPEN &&
        now - state.chat.lastTypingSentAt > 1500
      ) {
        state.chat.lastTypingSentAt = now;
        state.ws.socket.send(JSON.stringify({ type: "typing", room_id: state.chat.selectedRoomId }));
      }
    });
    chatInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendChatMessage();
      }
    });
    document.getElementById("chat-composer-form").addEventListener("submit", (e) => {
      e.preventDefault();
      sendChatMessage();
    });

    // Group creation & members
    document.getElementById("btn-new-group").addEventListener("click", openCreateGroupModal);
    document.getElementById("chat-new-group-mini").addEventListener("click", openCreateGroupModal);
    document.getElementById("group-modal-close").addEventListener("click", () => {
      document.getElementById("group-modal").classList.add("hidden");
    });
    document.getElementById("group-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = document.getElementById("group-error");
      errEl.classList.add("hidden");
      const name = document.getElementById("group-name").value.trim();
      const description = document.getElementById("group-desc").value.trim();
      const member_ids = Array.from(document.querySelectorAll(".group-member-cb:checked")).map((cb) => Number(cb.value));

      try {
        const room = await api("/api/chat/groups", {
          method: "POST",
          body: JSON.stringify({ name, description, member_ids }),
        });
        document.getElementById("group-modal").classList.add("hidden");
        setMode("chat");
        await loadChatRooms();
        await selectChatRoom(room.id);
        showToast(`Group "${room.name}" created!`, "success");
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    });

    document.getElementById("btn-group-members").addEventListener("click", openGroupMembersModal);
    document.getElementById("members-modal-close").addEventListener("click", () => {
      document.getElementById("members-modal").classList.add("hidden");
    });
    document.getElementById("btn-leave-group").addEventListener("click", async () => {
      if (!state.chat.selectedRoomId) return;
      await api(`/api/chat/groups/${state.chat.selectedRoomId}/members/${currentUser.id}`, {
        method: "DELETE",
      });
      state.chat.selectedRoomId = null;
      document.getElementById("chat-empty").classList.remove("hidden");
      document.getElementById("chat-active").classList.add("hidden");
      await loadChatRooms();
      showToast("Left group");
    });

    // Admin Modal
    const adminModal = document.getElementById("admin-modal");
    document.getElementById("btn-admin-modal")?.addEventListener("click", async () => {
      document.getElementById("admin-alert").classList.add("hidden");
      adminModal.classList.remove("hidden");
      await refreshAdminUsersList();
      refreshIcons();
    });
    document.getElementById("admin-modal-close")?.addEventListener("click", () => {
      adminModal.classList.add("hidden");
    });
    document.getElementById("admin-create-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const alertEl = document.getElementById("admin-alert");
      alertEl.classList.add("hidden");
      try {
        await api("/api/admin/users", {
          method: "POST",
          body: JSON.stringify({
            full_name: document.getElementById("admin-name").value.trim(),
            role: document.getElementById("admin-role").value.trim(),
            email: document.getElementById("admin-email").value.trim().toLowerCase(),
            password: document.getElementById("admin-password").value,
            is_admin: document.getElementById("admin-is-admin").checked,
          }),
        });
        document.getElementById("admin-create-form").reset();
        document.getElementById("admin-is-admin").checked = true;
        alertEl.className = "px-3 py-2 rounded-xl text-xs font-medium border bg-emerald-500/10 text-emerald-500 border-emerald-500/30";
        alertEl.textContent = "Account created successfully.";
        await Promise.all([refreshAdminUsersList(), loadColleagues()]);
      } catch (err) {
        alertEl.className = "px-3 py-2 rounded-xl text-xs font-medium border bg-rose-500/10 text-rose-400 border-rose-500/30";
        alertEl.textContent = err.message;
      }
    });

    // Theme & Logout
    document.getElementById("btn-theme-toggle").addEventListener("click", () => {
      window.TobeTheme.toggle();
      refreshIcons();
    });
    document.getElementById("btn-logout").addEventListener("click", async () => {
      await fetch("/api/auth/logout", { method: "POST" });
      window.location.href = "/login";
    });

    // Compose triggers
    document.getElementById("btn-compose").addEventListener("click", () => openCompose());
    document.getElementById("mobile-compose-btn").addEventListener("click", () => {
      if (state.mode === "chat") openCreateGroupModal();
      else openCompose();
    });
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
        if (!document.getElementById("compose-modal").classList.contains("hidden")) closeCompose();
        else if (!document.getElementById("group-modal").classList.contains("hidden"))
          document.getElementById("group-modal").classList.add("hidden");
        else if (!document.getElementById("members-modal").classList.contains("hidden"))
          document.getElementById("members-modal").classList.add("hidden");
        else if (!adminModal.classList.contains("hidden")) adminModal.classList.add("hidden");
        else if (!accountModal.classList.contains("hidden")) accountModal.classList.add("hidden");
        return;
      }

      if (isTyping || state.mode !== "mail") return;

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
  setMode("mail");
  setupAutocomplete("to");
  setupAutocomplete("cc");
  setupEditorToolbar();
  bindEvents();
  refreshIcons();
  connectWebSocket();

  Promise.all([loadStats(), loadEmails(false), loadChatRooms(), loadColleagues()]).then(() => {
    if (state.emails.length > 0 && window.innerWidth >= 1024) {
      selectEmail(state.emails[0].id);
    }
  });
})();
