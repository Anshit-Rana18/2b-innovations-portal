(function () {
  let currentUser = window.CURRENT_USER;
  if (!currentUser) return;

  const EMOJIS = [
    "😀", "😂", "😊", "😍", "🥳", "😎", "🤩", "🙏",
    "👍", "👎", "👏", "🔥", "🎉", "✅", "🚀", "💡",
    "⚡", "💯", "❤️", "✨", "🙌", "🤝", "👀", "🤔",
    "😅", "🫡", "😭", "😡", "📌", "📎", "🗓️", "📊"
  ];

  const state = {
    mode: "chat",
    sidebarCollapsed: localStorage.getItem("2bconnect_sidebar_collapsed") === "true",
    folder: "inbox",
    filter: "all",
    search: "",
    emails: [],
    selectedId: null,
    selectedEmail: null,
    readSizeIdx: 1, // 0:sm, 1:md, 2:lg, 3:xl
    stats: null,
    colleagues: [],
    contactAliases: new Map(), // userId -> nickname
    translations: {},
    language: currentUser.language || "en",
    onlineUserIds: new Set([currentUser.id]),
    calendarDate: new Date(),
    chat: {
      rooms: [],
      filter: "all",
      search: "",
      inSearchQuery: "",
      selectedRoomId: null,
      messages: [],
      messagesByRoom: new Map(),
      firstUnreadMessageId: null,
      activeFetchController: null,
      savedOnly: false,
      pendingAttachment: null, // { name, mime, url, size }
      typingTimers: new Map(),
      lastTypingSentAt: 0,
    },
    ws: {
      socket: null,
      reconnectDelay: 1500,
      pingInterval: null,
      fallbackTimer: null,
      connected: false,
      hasConnectedOnce: false,
    },
    profileDraftAvatar: undefined,
    groupCreateIcon: null,
    groupEditIcon: undefined,
    compose: {
      to: [],
      cc: [],
      category: "general",
      parentId: null,
      expanded: false,
      savedSelection: null,
    },
  };

  const READ_SIZE_CLASSES = ["prose-size-sm", "prose-size-md", "prose-size-lg", "prose-size-xl"];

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
      classes: "bg-sky-500/12 text-sky-700 dark:text-[#7db4ff] border-sky-500/25",
    },
    eod_report: {
      label: "EOD Report",
      classes: "bg-indigo-500/12 text-indigo-700 dark:text-[#a5b4fc] border-indigo-500/25",
    },
    general: {
      label: "General",
      classes: "bg-blue-500/10 text-slate-600 dark:text-[#a9b8dc] border-blue-500/20",
    },
  };

  let iconRaf = null;
  function refreshIcons(rootEl = null) {
    if (!window.lucide) return;
    if (rootEl) {
      window.lucide.createIcons({ root: rootEl });
      return;
    }
    if (iconRaf) cancelAnimationFrame(iconRaf);
    iconRaf = requestAnimationFrame(() => {
      iconRaf = null;
      window.lucide.createIcons();
    });
  }

  function getDisplayName(user) {
    if (!user) return "";
    if (user.id === currentUser.id) return user.full_name;
    return state.contactAliases.get(user.id) || user.full_name;
  }

  function applyTranslations() {
    const dict = state.translations[state.language] || state.translations.en || {};
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.getAttribute("data-i18n");
      if (key && dict[key]) {
        el.textContent = dict[key];
      }
    });
  }

  async function loadTranslations() {
    try {
      const res = await fetch("/static/i18n/translations.json");
      if (res.ok) {
        state.translations = await res.json();
        applyTranslations();
      }
    } catch {}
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
      '<a href="$1" target="_blank" rel="noopener noreferrer" class="underline text-orange-600 dark:text-[#d9e38c]">$1</a>'
    );
  }

  function getInitials(name) {
    const parts = (name || "?").trim().split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function renderAvatarInner(user) {
    if (user?.avatar_url) {
      return `<img src="${escapeHtml(user.avatar_url)}" alt="${escapeHtml(user.full_name)}" class="w-full h-full object-cover" />`;
    }
    return escapeHtml(getInitials(user?.full_name || "?"));
  }

  function applyAvatarElement(el, user) {
    if (!el || !user) return;
    if (user.avatar_url) {
      el.style.backgroundColor = "transparent";
      el.innerHTML = `<img src="${escapeHtml(user.avatar_url)}" alt="${escapeHtml(user.full_name)}" class="w-full h-full object-cover" />`;
    } else {
      el.style.backgroundColor = user.avatar_color || "#d97706";
      el.textContent = getInitials(user.full_name);
    }
  }

  function formatRelativeTime(iso) {
    const dt = new Date(iso);
    const now = new Date();
    const timeStr = dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    if (dt.toDateString() === now.toDateString()) {
      return timeStr;
    }
    const dateStr = dt.toLocaleDateString([], { month: "short", day: "numeric" });
    return `${dateStr}, ${timeStr}`;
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
        ? "border-rose-500/35 bg-rose-950/95 text-rose-100"
        : type === "success"
        ? "border-emerald-500/35 bg-emerald-950/95 text-emerald-100"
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
    }, 4200);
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

  function applySidebarCollapsedUI() {
    const sidebar = document.getElementById("sidebar");
    const icon = document.getElementById("sidebar-collapse-icon");
    sidebar.classList.toggle("sidebar-collapsed", state.sidebarCollapsed);
    if (icon) {
      icon.setAttribute("data-lucide", state.sidebarCollapsed ? "panel-left-open" : "panel-left-close");
      refreshIcons();
    }
  }

  function updateOnlineCounterUI() {
    // Show 0 online if no one else is active other than the user itself
    const othersOnline = Array.from(state.onlineUserIds).filter((uid) => uid !== currentUser.id).length;
    document.getElementById("online-count-pill").textContent = `${othersOnline} online`;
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
    document.title = total > 0 ? `(${total}) 2bCONNECT` : `2bCONNECT — Internal Chat & Mail`;
  }

  function closeActiveChatScreen() {
    if (state.chat.activeFetchController) {
      state.chat.activeFetchController.abort();
      state.chat.activeFetchController = null;
    }
    state.chat.selectedRoomId = null;
    state.chat.messages = [];
    state.chat.savedOnly = false;
    state.chat.inSearchQuery = "";
    state.chat.firstUnreadMessageId = null;
    document.getElementById("chat-in-search-bar")?.classList.add("hidden");
    const inSearchInput = document.getElementById("chat-in-search-input");
    if (inSearchInput) inSearchInput.value = "";
    document.getElementById("btn-scroll-bottom")?.classList.add("hidden");
    document.getElementById("floating-msg-menu")?.classList.add("hidden");

    document.getElementById("chat-empty").classList.remove("hidden");
    document.getElementById("chat-active").classList.add("hidden");
    document.getElementById("chat-active").classList.remove("flex");
    if (window.innerWidth < 1024) {
      document.getElementById("chat-thread-pane").classList.add("hidden");
      document.getElementById("chat-list-pane").classList.remove("hidden");
    }
    renderChatLists();
  }

  function setMode(mode) {
    state.mode = mode;
    const isMail = mode === "mail";

    if (isMail) {
      // Close chat screen when switching to Mail so Chat opens empty next time
      closeActiveChatScreen();
    } else {
      // Always start Chat screen empty until user clicks a person or group
      closeActiveChatScreen();
    }

    document.getElementById("mail-workspace").classList.toggle("hidden", !isMail);
    document.getElementById("mail-workspace").classList.toggle("flex", isMail);
    document.getElementById("chat-workspace").classList.toggle("hidden", isMail);
    document.getElementById("chat-workspace").classList.toggle("flex", !isMail);

    updateNavStyles();
    if (!isMail) {
      renderChatLists();
    }
    refreshIcons();

    document.querySelectorAll("#detail-body img").forEach((img) => {
      img.classList.add("cursor-pointer", "max-w-full", "rounded-xl");
      img.addEventListener("click", () => openImageLightbox(img.src, img.alt || "Attachment preview"));
    });
  }

  // ==================== USER PROFILE & COLLEAGUES ====================
  function renderUserProfile() {
    applyAvatarElement(document.getElementById("user-avatar"), currentUser);
    document.getElementById("user-fullname").textContent = currentUser.full_name;
    document.getElementById("user-role").textContent = currentUser.role;
    document.getElementById("user-admin-badge").classList.toggle("hidden", !currentUser.is_admin);
    document.getElementById("admin-nav-wrap").classList.toggle("hidden", !currentUser.is_admin);
  }

  async function loadColleagues() {
    state.colleagues = await api("/api/users/directory");
    if (state.mode === "chat") {
      renderChatLists();
    }
  }

  async function loadContactAliases() {
    try {
      const rows = await api("/api/users/contacts");
      state.contactAliases = new Map(rows.map((r) => [r.contact_user_id, r.nickname]));
    } catch {}
  }

  // ==================== MAIL STATS, FILTERS & LIST ====================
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

    document.getElementById("stat-unread").textContent = stats.unread_count;
    document.getElementById("calendar-btn-label").textContent = new Date().toLocaleDateString([], {
      month: "short",
      day: "numeric",
    });

    updateUnreadBadgesUI();
  }

  function updateMailFilterChipVisibility() {
    const chips = document.querySelectorAll(".filter-chip");
    chips.forEach((chip) => {
      const f = chip.dataset.filter;
      let visible = true;
      if (state.folder === "daily_reports" && f === "general") {
        visible = false;
      } else if (state.folder === "sent" && (f === "morning_report" || f === "eod_report" || f === "general")) {
        visible = false;
      }
      chip.classList.toggle("hidden", !visible);
    });
  }

  function updateNavStyles() {
    document.querySelectorAll(".folder-btn").forEach((btn) => {
      const active = state.mode === "mail" && btn.dataset.folder === state.folder;
      btn.classList.toggle("bg-blue-600/15", active);
      btn.classList.toggle("dark:bg-blue-500/20", active);
      btn.classList.toggle("text-blue-700", active);
      btn.classList.toggle("dark:text-white", active);
      btn.classList.toggle("border", active);
      btn.classList.toggle("border-blue-600/20", active);
      btn.classList.toggle("dark:border-blue-400/25", active);
      btn.classList.toggle("text-slate-600", !active);
      btn.classList.toggle("dark:text-[#98abd4]", !active);
      btn.classList.toggle("hover:bg-blue-500/10", !active);
    });

    const chatBtn = document.getElementById("nav-chat-btn");
    const chatActive = state.mode === "chat";
    chatBtn.classList.toggle("bg-blue-600/15", chatActive);
    chatBtn.classList.toggle("dark:bg-blue-500/20", chatActive);
    chatBtn.classList.toggle("text-blue-700", chatActive);
    chatBtn.classList.toggle("dark:text-white", chatActive);
    chatBtn.classList.toggle("border", chatActive);
    chatBtn.classList.toggle("border-blue-600/20", chatActive);
    chatBtn.classList.toggle("dark:border-blue-400/25", chatActive);
    chatBtn.classList.toggle("text-slate-600", !chatActive);
    chatBtn.classList.toggle("dark:text-[#98abd4]", !chatActive);
    chatBtn.classList.toggle("hover:bg-blue-500/10", !chatActive);

    updateMailFilterChipVisibility();

    document.querySelectorAll(".filter-chip").forEach((chip) => {
      const active = chip.dataset.filter === state.filter;
      chip.classList.toggle("bg-blue-600", active);
      chip.classList.toggle("text-white", active);
      chip.classList.toggle("shadow-sm", active);
      chip.classList.toggle("bg-slate-200/70", !active);
      chip.classList.toggle("dark:bg-blue-950/50", !active);
      chip.classList.toggle("text-slate-700", !active);
      chip.classList.toggle("dark:text-[#a9b8dc]", !active);
      chip.classList.toggle("hover:bg-blue-500/15", !active);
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
          <div class="w-11 h-11 mx-auto rounded-xl bg-stone-200/70 dark:bg-white/[0.05] flex items-center justify-center text-stone-400">
            <i data-lucide="inbox" class="w-5 h-5"></i>
          </div>
          <div class="text-sm font-medium text-stone-700 dark:text-stone-200">No messages here</div>
          <p class="text-xs text-stone-400">Try clearing filters or compose a new message.</p>
        </div>
      `;
      refreshIcons();
      return;
    }

    listEl.innerHTML = state.emails
      .map((email) => {
        const isSelected = email.id === state.selectedId;
        const cat = CATEGORY_META[email.category] || CATEGORY_META.general;
        const isOutgoingFolder = state.folder === "sent" || state.folder === "daily_reports";
        const displayParty =
          isOutgoingFolder && email.recipient_users?.length
            ? `To: ${email.recipient_users.map((u) => getDisplayName(u)).join(", ")}`
            : getDisplayName(email.sender);
        const avatarUser =
          isOutgoingFolder && email.recipient_users?.[0]
            ? email.recipient_users[0]
            : email.sender;

        return `
          <div
            data-email-id="${email.id}"
            class="email-row group relative px-4 py-3.5 cursor-pointer transition-all ${
              isSelected
                ? "bg-blue-600/10 dark:bg-blue-500/15 border-l-2 border-l-blue-600 dark:border-l-[#6ea8ff]"
                : "hover:bg-blue-500/10 border-l-2 border-l-transparent"
            }"
          >
            <div class="flex items-start gap-3">
              <div class="relative mt-0.5 shrink-0">
                <div class="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-display font-bold text-white overflow-hidden" style="background-color: ${escapeHtml(
                  avatarUser.avatar_url ? "transparent" : avatarUser.avatar_color
                )}">
                  ${renderAvatarInner(avatarUser)}
                </div>
                ${
                  !email.is_read
                    ? `<span class="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-blue-500 ring-2 ring-white dark:ring-[#0b1228]"></span>`
                    : ""
                }
              </div>

              <div class="min-w-0 flex-1 space-y-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs truncate ${
                    !email.is_read ? "font-bold text-stone-900 dark:text-white" : "font-medium text-stone-700 dark:text-stone-200"
                  }">
                    ${escapeHtml(displayParty)}
                  </span>
                  <span class="text-[11px] font-mono text-stone-400 shrink-0">
                    ${escapeHtml(formatRelativeTime(email.created_at))}
                  </span>
                </div>

                <div class="flex items-center gap-2">
                  <span class="text-xs truncate flex-1 ${
                    !email.is_read ? "font-semibold text-stone-900 dark:text-white" : "font-medium text-stone-700 dark:text-stone-300"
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
                    title="Star (protects from auto-delete)"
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
        return `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-stone-200/80 dark:bg-white/[0.08] text-stone-800 dark:text-[#e5e0dc]">${escapeHtml(
          label
        )}</span>`;
      })
      .join("");
  }

  function applyReadingBodySize() {
    const bodyEl = document.getElementById("detail-body");
    READ_SIZE_CLASSES.forEach((cls) => bodyEl.classList.remove(cls));
    bodyEl.classList.add(READ_SIZE_CLASSES[state.readSizeIdx] || "prose-size-md");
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

    applyAvatarElement(document.getElementById("detail-sender-avatar"), email.sender);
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
    applyReadingBodySize();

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

    document.querySelectorAll("#detail-body img").forEach((img) => {
      img.classList.add("cursor-pointer", "max-w-full", "rounded-xl");
      img.addEventListener("click", () => openImageLightbox(img.src, img.alt || "Attachment preview"));
    });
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

  // ==================== MONTHLY CALENDAR MODAL ====================
  function renderCalendar() {
    const dt = state.calendarDate;
    const year = dt.getFullYear();
    const month = dt.getMonth();
    const today = new Date();

    document.getElementById("calendar-month-title").textContent = dt.toLocaleDateString([], {
      month: "long",
      year: "numeric",
    });

    const firstDayIdx = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    const cells = [];
    for (let i = 0; i < firstDayIdx; i++) {
      cells.push(`<div class="h-9"></div>`);
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const isToday =
        day === today.getDate() && month === today.getMonth() && year === today.getFullYear();
      cells.push(`
        <div class="h-9 flex items-center justify-center rounded-xl font-medium ${
          isToday
            ? "bg-orange-500 text-white font-bold shadow-md ring-2 ring-orange-400/50"
            : "text-stone-700 dark:text-[#e5e0dc] hover:bg-stone-200/60 dark:hover:bg-white/[0.07]"
        }">
          ${day}
        </div>
      `);
    }
    document.getElementById("calendar-grid").innerHTML = cells.join("");
    refreshIcons();

    document.querySelectorAll("#detail-body img").forEach((img) => {
      img.classList.add("cursor-pointer", "max-w-full", "rounded-xl");
      img.addEventListener("click", () => openImageLightbox(img.src, img.alt || "Attachment preview"));
    });
  }

  // ==================== CHAT: ALL USERS + GROUPS ====================
  function updateChatFilterStyles() {
    document.querySelectorAll(".chat-filter-chip").forEach((chip) => {
      const active = chip.dataset.chatFilter === state.chat.filter;
      chip.classList.toggle("bg-blue-600", active);
      chip.classList.toggle("text-white", active);
      chip.classList.toggle("shadow-sm", active);
      chip.classList.toggle("bg-slate-200/70", !active);
      chip.classList.toggle("dark:bg-blue-950/50", !active);
      chip.classList.toggle("text-slate-700", !active);
      chip.classList.toggle("dark:text-[#a9b8dc]", !active);
    });
  }

  async function loadChatRooms() {
    state.chat.rooms = await api("/api/chat/rooms");
    renderChatLists();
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

  function findDirectRoomForUser(userId) {
    return state.chat.rooms.find(
      (r) => r.room_type === "direct" && r.members.some((m) => m.id === userId) && (userId === currentUser.id ? r.members.length === 1 : true)
    );
  }

  function isGroupAdmin(room) {
    if (!room || room.room_type !== "group") return false;
    return room.owner_id === currentUser.id || room.created_by === currentUser.id;
  }

  function renderChatLists() {
    updateChatFilterStyles();
    const term = state.chat.search.trim().toLowerCase();

    const usersSection = document.getElementById("chat-users-section");
    const groupsSection = document.getElementById("chat-groups-section");
    usersSection.classList.toggle("hidden", state.chat.filter === "groups");
    groupsSection.classList.toggle("hidden", state.chat.filter === "users");

    // 1. Render All Registered Users (NO email under names!)
    const dirEl = document.getElementById("chat-colleagues-list");
    const people = state.colleagues.filter((u) => {
      if (u.id === currentUser.id) return false;
      if (!term) return true;
      return (
        getDisplayName(u).toLowerCase().includes(term) ||
        u.full_name.toLowerCase().includes(term) ||
        u.role.toLowerCase().includes(term)
      );
    });
    document.getElementById("chat-users-count").textContent = people.length;

    if (people.length === 0) {
      dirEl.innerHTML = `<div class="text-xs text-slate-400 px-2 py-3">No other users registered yet.</div>`;
    } else {
      dirEl.innerHTML = people
        .map((u) => {
          const online = state.onlineUserIds.has(u.id);
          const dmRoom = findDirectRoomForUser(u.id);
          const isSelected = dmRoom && dmRoom.id === state.chat.selectedRoomId;
          const unread = dmRoom?.unread_count || 0;
          const subtitle = dmRoom?.last_message
            ? `${dmRoom.last_message.sender.id === currentUser.id ? "You: " : ""}${
                dmRoom.last_message.content || (dmRoom.last_message.attachment_name ? `📎 ${dmRoom.last_message.attachment_name}` : "")
              }`
            : u.role;

          return `
            <button
              type="button"
              data-dm-user-id="${u.id}"
              class="w-full flex items-center gap-3 px-3 py-2.5 rounded-2xl transition-all text-left ${
                isSelected
                  ? "bg-blue-600/15 dark:bg-blue-500/20 border border-blue-500/30"
                  : "hover:bg-blue-500/10 border border-transparent"
              }"
            >
              <div class="relative shrink-0">
                <div class="w-9 h-9 rounded-full flex items-center justify-center text-xs font-display font-bold text-white overflow-hidden" style="background-color:${escapeHtml(
                  u.avatar_url ? "transparent" : u.avatar_color
                )}">${renderAvatarInner(u)}</div>
                <span class="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ${
                  online ? "bg-emerald-400" : "bg-slate-400 dark:bg-slate-500"
                } ring-2 ring-white dark:ring-[#0b1228]"></span>
              </div>
              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-semibold text-slate-900 dark:text-[#f1f5ff] truncate flex items-center gap-1.5">
                    <span>${escapeHtml(getDisplayName(u))}</span>
                    ${
                      u.is_admin
                        ? `<span class="text-[9px] px-1.5 py-0.2 rounded-full bg-blue-500/20 text-blue-700 dark:text-[#7db4ff]">Admin</span>`
                        : ""
                    }
                  </span>
                  <span class="text-[10px] font-mono ${online ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400 dark:text-slate-500"} shrink-0">
                    ${online ? "Online" : "Offline"}
                  </span>
                </div>
                <div class="flex items-center justify-between gap-2 mt-0.5">
                  <p class="text-[11px] text-slate-500 dark:text-[#8ea2ce] truncate flex-1">${escapeHtml(subtitle)}</p>
                  ${
                    unread > 0
                      ? `<span class="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-blue-600 text-white shrink-0">${unread}</span>`
                      : ""
                  }
                </div>
              </div>
            </button>
          `;
        })
        .join("");

      dirEl.querySelectorAll("[data-dm-user-id]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const targetId = Number(btn.dataset.dmUserId);
          const existing = findDirectRoomForUser(targetId);
          if (existing) {
            await selectChatRoom(existing.id);
            return;
          }
          const room = await api("/api/chat/direct", {
            method: "POST",
            body: JSON.stringify({ target_user_id: targetId }),
          });
          await loadChatRooms();
          await selectChatRoom(room.id);
        });
      });
    }

    // 2. Render Group Channels
    const listEl = document.getElementById("chat-rooms-list");
    const groups = state.chat.rooms.filter((room) => {
      if (room.room_type !== "group") return false;
      if (!term) return true;
      return (
        room.name.toLowerCase().includes(term) ||
        (room.description || "").toLowerCase().includes(term) ||
        room.members.some((m) => m.full_name.toLowerCase().includes(term))
      );
    });
    document.getElementById("chat-groups-count").textContent = groups.length;

    if (groups.length === 0) {
      listEl.innerHTML = `<div class="p-3 text-xs text-stone-500">No groups found. Click "+ Group" to create one.</div>`;
    } else {
      listEl.innerHTML = groups
        .map((room) => {
          const isSelected = room.id === state.chat.selectedRoomId;
          const preview = room.last_message
            ? `${room.last_message.sender.id === currentUser.id ? "You: " : `${getDisplayName(room.last_message.sender)}: `}${
                room.last_message.content || (room.last_message.attachment_name ? `📎 ${room.last_message.attachment_name}` : "")
              }`
            : `${room.members.length} members`;

          return `
            <div
              data-room-id="${room.id}"
              class="chat-room-row px-3 py-2.5 rounded-2xl cursor-pointer transition-all ${
                isSelected
                  ? "bg-blue-600/15 dark:bg-blue-500/20 border border-blue-500/30"
                  : "hover:bg-blue-500/10 border border-transparent"
              }"
            >
              <div class="flex items-center gap-3">
                <div class="w-9 h-9 rounded-2xl bg-blue-900/20 dark:bg-blue-500/20 text-blue-700 dark:text-[#7db4ff] border border-blue-400/20 flex items-center justify-center font-display font-bold text-xs shrink-0 overflow-hidden">
                  ${
                    room.avatar_url
                      ? `<img src="${escapeHtml(room.avatar_url)}" alt="${escapeHtml(room.name)}" class="w-full h-full object-cover" />`
                      : "#"
                  }
                </div>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-xs font-semibold text-slate-900 dark:text-[#f1f5ff] truncate">${escapeHtml(room.name)}</span>
                    <span class="text-[10px] font-mono text-slate-400 shrink-0">${escapeHtml(
                      formatRelativeTime(room.last_message?.created_at || room.updated_at)
                    )}</span>
                  </div>
                  <div class="flex items-center justify-between gap-2 mt-0.5">
                    <p class="text-[11px] text-slate-500 dark:text-[#8ea2ce] truncate flex-1">${escapeHtml(preview)}</p>
                    ${
                      room.unread_count > 0
                        ? `<span class="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-blue-600 text-white shrink-0">${room.unread_count}</span>`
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
  }

  function renderChatHeader(room) {
    const avatar = document.getElementById("chat-header-avatar");
    const partner = getDirectPartner(room);
    if (room.room_type === "group") {
      if (room.avatar_url) {
        avatar.style.backgroundColor = "transparent";
        avatar.innerHTML = `<img src="${escapeHtml(room.avatar_url)}" alt="${escapeHtml(room.name)}" class="w-full h-full object-cover" />`;
      } else {
        avatar.style.backgroundColor = "#1e3a8a";
        avatar.textContent = "#";
      }
      document.getElementById("chat-header-title").textContent = room.name;
      document.getElementById("chat-header-subtitle").textContent =
        room.description || `${room.members.length} member${room.members.length === 1 ? "" : "s"}`;
      const otherOnlineMembers = room.members.filter(
        (m) => m.id !== currentUser.id && state.onlineUserIds.has(m.id)
      ).length;
      document.getElementById("chat-header-status").textContent = `${otherOnlineMembers} online`;
      document.getElementById("chat-header-status").className = "text-[11px] font-medium text-emerald-500";
    } else {
      applyAvatarElement(avatar, partner || currentUser);
      document.getElementById("chat-header-title").textContent = partner ? getDisplayName(partner) : room.name;
      document.getElementById("chat-header-subtitle").textContent = partner?.role || "";
      const isOnline = partner ? state.onlineUserIds.has(partner.id) : false;
      document.getElementById("chat-header-status").textContent = isOnline ? "Online" : "Offline";
      document.getElementById("chat-header-status").className = isOnline
        ? "text-[11px] font-medium text-emerald-500"
        : "text-[11px] font-medium text-slate-400";
    }

    const isGroup = room.room_type === "group";
    const owner = isGroupAdmin(room);
    document.getElementById("btn-group-settings").classList.toggle("hidden", !(isGroup && owner));
    document.getElementById("btn-group-members").classList.toggle("hidden", !isGroup);
    document.getElementById("btn-leave-group").classList.toggle("hidden", !isGroup);

    const savedBtn = document.getElementById("btn-chat-saved-filter");
    savedBtn.classList.toggle("bg-amber-500/20", state.chat.savedOnly);
    savedBtn.classList.toggle("border-amber-400/40", state.chat.savedOnly);
    savedBtn.classList.toggle("text-amber-500", state.chat.savedOnly);
  }

  function renderChatSkeleton() {
    const feed = document.getElementById("chat-messages");
    feed.innerHTML = `
      <div class="space-y-4 py-4">
        <div class="flex items-start gap-2.5 skeleton-shimmer">
          <div class="w-8 h-8 rounded-full bg-blue-500/20 shrink-0"></div>
          <div class="space-y-1.5 flex-1 max-w-xs">
            <div class="h-3 w-24 rounded-full bg-blue-500/15"></div>
            <div class="h-10 w-52 rounded-2xl bg-blue-500/15"></div>
          </div>
        </div>
        <div class="flex items-start gap-2.5 flex-row-reverse skeleton-shimmer">
          <div class="w-8 h-8 rounded-full bg-blue-500/20 shrink-0"></div>
          <div class="space-y-1.5 flex flex-col items-end flex-1 max-w-xs">
            <div class="h-3 w-20 rounded-full bg-blue-500/15"></div>
            <div class="h-9 w-40 rounded-2xl bg-blue-500/25"></div>
          </div>
        </div>
        <div class="flex items-start gap-2.5 skeleton-shimmer">
          <div class="w-8 h-8 rounded-full bg-blue-500/20 shrink-0"></div>
          <div class="space-y-1.5 flex-1 max-w-xs">
            <div class="h-3 w-28 rounded-full bg-blue-500/15"></div>
            <div class="h-12 w-60 rounded-2xl bg-blue-500/15"></div>
          </div>
        </div>
      </div>
    `;
  }

  async function selectChatRoom(roomId) {
    if (state.chat.activeFetchController) {
      state.chat.activeFetchController.abort();
      state.chat.activeFetchController = null;
    }

    const controller = new AbortController();
    state.chat.activeFetchController = controller;
    state.chat.selectedRoomId = roomId;
    state.chat.savedOnly = false;
    state.chat.inSearchQuery = "";
    document.getElementById("chat-in-search-bar")?.classList.add("hidden");
    const inSearchEl = document.getElementById("chat-in-search-input");
    if (inSearchEl) inSearchEl.value = "";
    document.getElementById("floating-msg-menu")?.classList.add("hidden");

    const room = state.chat.rooms.find((r) => r.id === roomId);
    const prevUnread = room?.unread_count || 0;
    if (room) {
      room.unread_count = 0;
      renderChatHeader(room);
      updateUnreadBadgesUI();
    }
    renderChatLists();

    if (window.innerWidth < 1024) {
      document.getElementById("chat-list-pane").classList.add("hidden");
      document.getElementById("chat-thread-pane").classList.remove("hidden");
      document.getElementById("chat-thread-pane").classList.add("flex");
    }

    document.getElementById("chat-empty").classList.add("hidden");
    document.getElementById("chat-active").classList.remove("hidden");
    document.getElementById("chat-active").classList.add("flex");

    const cached = state.chat.messagesByRoom.get(roomId);
    if (cached && cached.length > 0) {
      state.chat.messages = cached;
      state.chat.firstUnreadMessageId = null;
      renderChatMessages();
    } else {
      state.chat.messages = [];
      state.chat.firstUnreadMessageId = null;
      renderChatSkeleton();
    }

    try {
      const msgs = await api(`/api/chat/rooms/${roomId}/messages`, { signal: controller.signal });
      if (state.chat.selectedRoomId !== roomId) return;

      if (prevUnread > 0 && msgs.length > 0) {
        const incoming = msgs.filter((m) => m.sender.id !== currentUser.id);
        const targetUnread = incoming[Math.max(0, incoming.length - prevUnread)];
        state.chat.firstUnreadMessageId = targetUnread ? targetUnread.id : null;
      } else {
        state.chat.firstUnreadMessageId = null;
      }

      state.chat.messages = msgs;
      state.chat.messagesByRoom.set(roomId, msgs);
      renderChatMessages();
      document.getElementById("chat-message-input").focus();
    } catch (err) {
      if (err.name === "AbortError") return;
      if (state.chat.selectedRoomId === roomId) {
        showToast(err.message || "Failed to load messages", "error");
      }
    } finally {
      if (state.chat.activeFetchController === controller) {
        state.chat.activeFetchController = null;
      }
    }
  }

  let pendingConfirmCallback = null;

  function openConfirmModal(title, desc, confirmLabel, onConfirm) {
    document.getElementById("confirm-action-title").textContent = title || "Confirm";
    document.getElementById("confirm-action-desc").textContent = desc || "";
    document.getElementById("confirm-action-ok").textContent = confirmLabel || "Confirm";
    pendingConfirmCallback = onConfirm;
    document.getElementById("confirm-action-modal").classList.remove("hidden");
    refreshIcons();
  }

  function closeConfirmModal() {
    pendingConfirmCallback = null;
    document.getElementById("confirm-action-modal").classList.add("hidden");
  }

  function openImageLightbox(src, filename) {
    if (!src) return;
    document.getElementById("lightbox-img").src = src;
    document.getElementById("lightbox-filename").textContent = filename || "Image Preview";
    document.getElementById("image-lightbox").classList.remove("hidden");
    refreshIcons();
  }

  function closeImageLightbox() {
    document.getElementById("image-lightbox").classList.add("hidden");
    document.getElementById("lightbox-img").src = "";
  }

  function getAttachmentSrc(msg) {
    return msg.attachment_url || msg.attachment_data || "";
  }

  function isImageAttachment(msg) {
    const mime = (msg.attachment_mime || "").toLowerCase();
    if (mime.startsWith("image/")) return true;
    const name = (msg.attachment_name || "").toLowerCase();
    return /\.(png|jpe?g|gif|webp|bmp|svg)$/.test(name);
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function triggerFileDownload(src, filename) {
    if (!src) return;
    let dlUrl = src;
    if (src.startsWith("/api/chat/files/")) {
      dlUrl = src.includes("?") ? `${src}&download=1` : `${src}?download=1`;
    }
    const a = document.createElement("a");
    a.href = dlUrl;
    a.download = filename || "download";
    a.rel = "noopener noreferrer";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function renderDeliveryTickHtml(status) {
    if (status === "read") {
      return `<span class="inline-flex items-center text-sky-500 dark:text-sky-400" title="Read"><i data-lucide="check-check" class="w-3.5 h-3.5"></i></span>`;
    }
    if (status === "delivered") {
      return `<span class="inline-flex items-center text-stone-400 dark:text-[#8f8883]" title="Delivered"><i data-lucide="check-check" class="w-3.5 h-3.5"></i></span>`;
    }
    return `<span class="inline-flex items-center text-stone-400 dark:text-[#8f8883]" title="Sent"><i data-lucide="check" class="w-3.5 h-3.5"></i></span>`;
  }

  function isEmojiOnlyText(text) {
    if (!text) return false;
    const stripped = text.replace(/\s+/g, "");
    if (!stripped) return false;
    try {
      const noEmoji = stripped.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, "");
      if (noEmoji.length > 0) return false;
      const matches = stripped.match(/\p{Extended_Pictographic}/gu) || [];
      return matches.length >= 1 && matches.length <= 3;
    } catch {
      return false;
    }
  }

  async function copyMessageToClipboard(msg) {
    if (!msg) return;
    const src = getAttachmentSrc(msg);
    if (src && isImageAttachment(msg) && window.ClipboardItem && navigator.clipboard?.write) {
      try {
        const res = await fetch(src);
        const blob = await res.blob();
        const pngBlob = blob.type === "image/png" ? blob : await new Promise((resolve) => {
          const img = new Image();
          img.crossOrigin = "anonymous";
          img.onload = () => {
            const c = document.createElement("canvas");
            c.width = img.width;
            c.height = img.height;
            c.getContext("2d").drawImage(img, 0, 0);
            c.toBlob(resolve, "image/png");
          };
          img.onerror = () => resolve(null);
          img.src = URL.createObjectURL(blob);
        });
        if (pngBlob) {
          await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
          showToast("Image copied to clipboard", "success");
          return;
        }
      } catch {}
    }
    const textToCopy = msg.content || (msg.attachment_name ? `${msg.attachment_name}` : "");
    if (textToCopy && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(textToCopy);
      showToast("Copied to clipboard", "success");
    } else {
      showToast("Nothing to copy", "info");
    }
  }

  let floatingMenuMsgId = null;

  function closeFloatingMessageMenu() {
    floatingMenuMsgId = null;
    document.getElementById("floating-msg-menu")?.classList.add("hidden");
  }

  function openFloatingMessageMenu(btn, msg, showUnsend) {
    const menu = document.getElementById("floating-msg-menu");
    if (!menu || !msg) return;
    if (floatingMenuMsgId === msg.id && !menu.classList.contains("hidden")) {
      closeFloatingMessageMenu();
      return;
    }

    floatingMenuMsgId = msg.id;
    document.getElementById("fmenu-star-label").textContent = msg.is_saved ? "Unstar" : "Star / Save";
    document.getElementById("fmenu-download").classList.toggle("hidden", !getAttachmentSrc(msg));
    document.getElementById("fmenu-unsend").classList.toggle("hidden", !showUnsend);

    menu.classList.remove("hidden");
    menu.style.visibility = "hidden";
    menu.style.left = "0px";
    menu.style.top = "0px";

    const btnRect = btn.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let left = btnRect.right - menuRect.width;
    if (left < 10) left = Math.min(btnRect.left, vw - menuRect.width - 10);
    if (left + menuRect.width > vw - 10) left = vw - menuRect.width - 10;

    let top = btnRect.bottom + 6;
    if (top + menuRect.height > vh - 12) {
      top = Math.max(10, btnRect.top - menuRect.height - 6);
    }

    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    menu.style.visibility = "visible";
    refreshIcons(menu);
  }

  function renderAttachmentHtml(msg, isOwn) {
    const src = getAttachmentSrc(msg);
    if (!src) return "";
    const name = msg.attachment_name || "Attachment";
    if (isImageAttachment(msg)) {
      return `<img src="${escapeHtml(src)}" alt="${escapeHtml(name)}" data-preview-src="${escapeHtml(src)}" data-preview-name="${escapeHtml(name)}" class="block max-w-[230px] max-h-[210px] rounded-xl border border-black/10 dark:border-blue-300/15 object-cover cursor-pointer hover:opacity-95 transition-opacity" />`;
    }
    const sizeLabel = msg.attachment_size ? ` (${formatBytes(msg.attachment_size)})` : "";
    const dlUrl = src.startsWith("/api/chat/files/") ? `${src}?download=1` : src;
    return `<a href="${escapeHtml(dlUrl)}" download="${escapeHtml(name)}" class="flex items-center gap-2 px-3 py-2 rounded-xl border ${isOwn ? "border-white/25 bg-white/15 text-white" : "border-blue-900/15 dark:border-blue-400/20 bg-blue-500/10 text-slate-900 dark:text-[#eef3ff]"} text-xs hover:opacity-90"><i data-lucide="file-text" class="w-4 h-4 shrink-0"></i><span class="truncate font-medium">${escapeHtml(name)}${escapeHtml(sizeLabel)}</span><i data-lucide="download" class="w-3.5 h-3.5 shrink-0 ml-auto"></i></a>`;
  }

  function renderChatMessages(preserveScroll = false) {
    closeFloatingMessageMenu();
    const feed = document.getElementById("chat-messages");
    const prevScrollTop = feed.scrollTop;
    const room = state.chat.rooms.find((r) => r.id === state.chat.selectedRoomId);
    const searchTerm = (state.chat.inSearchQuery || "").trim().toLowerCase();

    let items = state.chat.savedOnly
      ? state.chat.messages.filter((m) => m.is_saved)
      : state.chat.messages;

    if (searchTerm) {
      items = items.filter(
        (m) =>
          (m.content || "").toLowerCase().includes(searchTerm) ||
          (m.attachment_name || "").toLowerCase().includes(searchTerm) ||
          getDisplayName(m.sender).toLowerCase().includes(searchTerm)
      );
    }

    if (items.length === 0) {
      feed.innerHTML = `
        <div class="h-full flex flex-col items-center justify-center text-center text-xs text-slate-400 py-12">
          ${
            searchTerm
              ? "No messages match your search inside this chat."
              : state.chat.savedOnly
              ? "No saved/starred messages in this chat yet."
              : "No messages yet. Say hello to start the conversation!"
          }
        </div>
      `;
      return;
    }

    const UNSEND_LIMIT_MS = 15 * 60 * 1000;
    let shownUnreadDivider = false;
    feed.innerHTML = items
      .map((msg) => {
        const isOwn = msg.sender.id === currentUser.id;
        const canDeleteForEveryone = isOwn || (room && isGroupAdmin(room));
        const within15Mins = Date.now() - new Date(msg.created_at).getTime() <= UNSEND_LIMIT_MS;
        const showUnsend = canDeleteForEveryone && within15Mins;
        const hasAttachment = Boolean(getAttachmentSrc(msg));
        const cleanContent = (msg.content || "").replace(/^\s+|\s+$/g, "");
        const emojiOnly = !hasAttachment && isEmojiOnlyText(cleanContent);
        const isOnlyImage = !cleanContent && hasAttachment && isImageAttachment(msg);

        const unreadBanner =
          state.chat.firstUnreadMessageId && !shownUnreadDivider && msg.id === state.chat.firstUnreadMessageId
            ? ((shownUnreadDivider = true),
              `<div class="flex items-center gap-3 my-2"><div class="h-px flex-1 bg-blue-500/30"></div><span class="text-[10px] font-semibold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-blue-600/20 text-blue-600 dark:text-[#7db4ff]">New Messages</span><div class="h-px flex-1 bg-blue-500/30"></div></div>`)
            : "";

        const bubbleClasses = emojiOnly
          ? "inline-flex items-center bg-transparent px-1 py-0.5 text-4xl leading-none select-none"
          : `w-fit min-w-0 inline-flex flex-col ${cleanContent && hasAttachment ? "gap-1.5" : ""} text-left ${isOnlyImage ? "p-1.5" : "px-3.5 py-1.5"} rounded-2xl text-[13px] leading-snug break-words max-w-full ${
              isOwn ? "chat-bubble-own rounded-tr-sm" : "chat-bubble-other rounded-tl-sm"
            }`;

        const textBlock = cleanContent
          ? emojiOnly
            ? `<span>${escapeHtml(cleanContent)}</span>`
            : `<div class="whitespace-pre-wrap break-words">${linkifyText(cleanContent)}</div>`
          : "";
        const attBlock = renderAttachmentHtml(msg, isOwn);

        return `
          ${unreadBanner}
          <div class="group flex items-start gap-2.5 ${isOwn ? "flex-row-reverse" : ""} animate-fade-slide">
            <div class="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-display font-bold text-white shrink-0 mt-0.5 overflow-hidden" style="background-color:${escapeHtml(
              msg.sender.avatar_url ? "transparent" : msg.sender.avatar_color
            )}">${renderAvatarInner(msg.sender)}</div>
            <div class="flex flex-col gap-1 max-w-[82%] sm:max-w-[70%] ${isOwn ? "items-end text-right" : "items-start"}">
              <div class="flex items-center gap-1.5 text-[11px] ${isOwn ? "justify-end" : ""}">
                <span class="font-semibold text-slate-900 dark:text-[#f1f5ff]">${escapeHtml(
                  isOwn ? "You" : getDisplayName(msg.sender)
                )}</span>
                ${
                  msg.sender.is_admin
                    ? `<span class="text-[9px] px-1.5 py-0.2 rounded-full bg-blue-500/20 text-blue-700 dark:text-[#7db4ff]">Admin</span>`
                    : ""
                }
                <span class="font-mono text-[10px] text-slate-400" title="${escapeHtml(formatFullTime(msg.created_at))}">${escapeHtml(
                  formatRelativeTime(msg.created_at)
                )}</span>
                ${isOwn ? renderDeliveryTickHtml(msg.delivery_status || "sent") : ""}
                ${
                  msg.is_saved
                    ? `<span class="text-[10px] text-amber-500 dark:text-amber-400 flex items-center gap-0.5" title="Protected from auto-delete & Clear Chat"><i data-lucide="star" class="w-3 h-3 fill-amber-400"></i>Saved</span>`
                    : ""
                }
              </div>

              <div class="flex items-center gap-1.5 max-w-full ${isOwn ? "flex-row-reverse" : ""}">
                <div class="${bubbleClasses}">${textBlock}${attBlock}</div>

                <button
                  type="button"
                  data-msg-menu-btn="${msg.id}"
                  data-show-unsend="${showUnsend ? "1" : "0"}"
                  title="Message actions"
                  class="p-1.5 rounded-full text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-blue-500/15 opacity-80 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 transition-opacity shrink-0"
                >
                  <i data-lucide="more-vertical" class="w-3.5 h-3.5"></i>
                </button>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    refreshIcons(feed);
    if (preserveScroll) {
      feed.scrollTop = prevScrollTop;
    } else {
      feed.scrollTop = feed.scrollHeight;
      document.getElementById("btn-scroll-bottom")?.classList.add("hidden");
    }

    feed.querySelectorAll("[data-preview-src]").forEach((img) => {
      img.addEventListener("click", (e) => {
        e.stopPropagation();
        openImageLightbox(img.dataset.previewSrc, img.dataset.previewName || "Image");
      });
    });

    feed.querySelectorAll("[data-msg-menu-btn]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const mid = Number(btn.dataset.msgMenuBtn);
        const msg = state.chat.messages.find((m) => m.id === mid);
        document.getElementById("mail-more-menu")?.classList.add("hidden");
        openFloatingMessageMenu(btn, msg, btn.dataset.showUnsend === "1");
      });
    });
  }

  async function sendChatMessage() {
    const roomId = state.chat.selectedRoomId;
    const input = document.getElementById("chat-message-input");
    const content = input.value.trim();
    const att = state.chat.pendingAttachment;
    if (!roomId || (!content && !att)) return;

    input.value = "";
    input.style.height = "auto";
    state.chat.pendingAttachment = null;
    document.getElementById("chat-attachment-preview").classList.add("hidden");
    document.getElementById("chat-file-input").value = "";

    try {
      const msg = await api(`/api/chat/rooms/${roomId}/messages`, {
        method: "POST",
        body: JSON.stringify({
          content,
          attachment_name: att?.name || null,
          attachment_mime: att?.mime || null,
          attachment_url: att?.url || null,
          attachment_size: att?.size || null,
          attachment_data: att?.data || null,
        }),
      });
      if (!state.chat.messages.some((m) => m.id === msg.id)) {
        state.chat.messages.push(msg);
        state.chat.messagesByRoom.set(roomId, state.chat.messages);
        renderChatMessages();
      }
      document.getElementById("emoji-popover")?.classList.add("hidden");
      const room = state.chat.rooms.find((r) => r.id === roomId);
      if (room) {
        room.last_message = msg;
        room.updated_at = msg.created_at;
        state.chat.rooms.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
        renderChatLists();
      }
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  // ==================== REAL-TIME WEBSOCKET + FALLBACK SYNC ====================
  function updateSyncIndicator(modeLabel) {
    const dot = document.getElementById("ws-status-dot");
    const label = document.getElementById("ws-status-label");
    dot.className = "w-1.5 h-1.5 rounded-full bg-emerald-400";
    label.textContent = modeLabel;
  }

  async function syncStateViaHttp() {
    try {
      const [onlineRes] = await Promise.all([
        api("/api/chat/online"),
        loadStats(),
        loadChatRooms(),
        loadColleagues(),
      ]);
      if (onlineRes?.online_user_ids) {
        state.onlineUserIds = new Set(onlineRes.online_user_ids);
        updateOnlineCounterUI();
      }
      if (state.mode === "chat" && state.chat.selectedRoomId) {
        const latestMsgs = await api(`/api/chat/rooms/${state.chat.selectedRoomId}/messages`);
        if (
          latestMsgs.length !== state.chat.messages.length ||
          (latestMsgs.length &&
            state.chat.messages.length &&
            latestMsgs[latestMsgs.length - 1].id !== state.chat.messages[state.chat.messages.length - 1].id)
        ) {
          state.chat.messages = latestMsgs;
          renderChatMessages();
        }
      } else if (state.mode === "mail") {
        await loadEmails(true);
      }
    } catch {}
  }

  function startFallbackPolling() {
    if (state.ws.fallbackTimer) return;
    state.ws.fallbackTimer = setInterval(() => {
      if (!state.ws.connected) {
        syncStateViaHttp();
      }
    }, 3000);
  }

  function stopFallbackPolling() {
    if (state.ws.fallbackTimer) {
      clearInterval(state.ws.fallbackTimer);
      state.ws.fallbackTimer = null;
    }
  }

  function connectWebSocket() {
    const connectTimeout = setTimeout(() => {
      if (!state.ws.connected) {
        updateSyncIndicator("Live Sync");
        startFallbackPolling();
      }
    }, 2500);

    let ws;
    try {
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    } catch {
      clearTimeout(connectTimeout);
      updateSyncIndicator("Live Sync");
      startFallbackPolling();
      return;
    }
    state.ws.socket = ws;

    ws.onopen = () => {
      clearTimeout(connectTimeout);
      const isReconnect = state.ws.hasConnectedOnce;
      state.ws.connected = true;
      state.ws.hasConnectedOnce = true;
      state.ws.reconnectDelay = 1500;
      stopFallbackPolling();
      updateSyncIndicator("Live Sync");

      clearInterval(state.ws.pingInterval);
      state.ws.pingInterval = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 25000);

      // Only re-sync over HTTP if reconnecting after a disconnect; initial boot already loaded state
      if (isReconnect) {
        syncStateViaHttp();
      }
    };

    ws.onmessage = async (event) => {
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }

      if (data.type === "connected" || data.type === "presence") {
        state.onlineUserIds = new Set(data.online_user_ids || [currentUser.id]);
        updateOnlineCounterUI();
        if (state.mode === "chat") {
          renderChatLists();
          const currentRoom = state.chat.rooms.find((r) => r.id === state.chat.selectedRoomId);
          if (currentRoom) renderChatHeader(currentRoom);
        }
      } else if (data.type === "directory_updated" || data.type === "user_removed") {
        await Promise.all([loadColleagues(), loadChatRooms()]);
      } else if (data.type === "new_email") {
        const email = data.email;
        await loadStats();
        if (state.mode === "mail" && state.folder === "inbox") {
          if (!state.emails.some((e) => e.id === email.id)) {
            state.emails.unshift(email);
            renderEmailList();
          }
        }
        const openEmailFn = () => {
          state.folder = "inbox";
          setMode("mail");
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
          renderChatLists();
          updateUnreadBadgesUI();
        }

        if (isViewingRoom) {
          if (!state.chat.messages.some((m) => m.id === message.id)) {
            state.chat.messages.push(message);
            state.chat.messagesByRoom.set(room_id, state.chat.messages);
            renderChatMessages();
          }
          if (message.sender.id !== currentUser.id) {
            api(`/api/chat/rooms/${room_id}/read`, { method: "POST" }).catch(() => {});
          }
        } else {
          const cachedMsgs = state.chat.messagesByRoom.get(room_id);
          if (cachedMsgs && !cachedMsgs.some((m) => m.id === message.id)) {
            cachedMsgs.push(message);
          }
          if (message.sender.id !== currentUser.id) {
            const title =
              room_type === "group"
                ? `${getDisplayName(message.sender)} in #${room_name}`
                : `Message from ${getDisplayName(message.sender)}`;
            const previewText = message.content || (message.attachment_name ? `📎 ${message.attachment_name}` : "New message");
            const openChatFn = () => {
              setMode("chat");
              selectChatRoom(room_id);
            };
            showToast(title, "info", openChatFn, previewText);
            sendBrowserNotification(title, previewText, openChatFn);
          }
        }
      } else if (data.type === "chat_message_deleted") {
        const cachedMsgs = state.chat.messagesByRoom.get(data.room_id);
        if (cachedMsgs) {
          state.chat.messagesByRoom.set(
            data.room_id,
            cachedMsgs.filter((m) => m.id !== data.message_id)
          );
        }
        if (state.chat.selectedRoomId === data.room_id) {
          state.chat.messages = state.chat.messages.filter((m) => m.id !== data.message_id);
          renderChatMessages(true);
        }
        loadChatRooms();
      } else if (data.type === "receipt_updated") {
        if (state.chat.selectedRoomId === data.room_id && data.user_id !== currentUser.id) {
          let changed = false;
          state.chat.messages.forEach((m) => {
            if (m.sender.id !== currentUser.id) return;
            if (data.last_read_message_id && m.id <= data.last_read_message_id && m.delivery_status !== "read") {
              m.delivery_status = "read";
              changed = true;
            } else if (
              data.last_delivered_message_id &&
              m.id <= data.last_delivered_message_id &&
              m.delivery_status === "sent"
            ) {
              m.delivery_status = "delivered";
              changed = true;
            }
          });
          if (changed) {
            renderChatMessages(true);
          }
        }
      } else if (data.type === "room_updated") {
        const updated = data.room;
        const idx = state.chat.rooms.findIndex((r) => r.id === updated.id);
        if (idx !== -1) state.chat.rooms[idx] = updated;
        else state.chat.rooms.unshift(updated);
        state.chat.rooms.sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at));
        renderChatLists();
        updateUnreadBadgesUI();
        if (state.chat.selectedRoomId === updated.id) {
          renderChatHeader(updated);
        }
      } else if (data.type === "room_removed") {
        state.chat.rooms = state.chat.rooms.filter((r) => r.id !== data.room_id);
        if (state.chat.selectedRoomId === data.room_id) {
          closeActiveChatScreen();
        }
        renderChatLists();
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

    ws.onerror = () => {
      state.ws.connected = false;
      startFallbackPolling();
    };

    ws.onclose = () => {
      clearTimeout(connectTimeout);
      state.ws.connected = false;
      clearInterval(state.ws.pingInterval);
      updateSyncIndicator("Live Sync");
      startFallbackPolling();
      setTimeout(connectWebSocket, state.ws.reconnectDelay);
      state.ws.reconnectDelay = Math.min(state.ws.reconnectDelay * 2, 15000);
    };
  }

  // ==================== COMPOSE (3 TEMPLATES: MORNING, EOD, GENERAL [DEFAULT]) ====================
  function updateTemplateButtonsUI() {
    document.querySelectorAll(".tpl-btn").forEach((btn) => {
      const active = btn.dataset.templateBtn === state.compose.category;
      btn.classList.toggle("bg-stone-900", active);
      btn.classList.toggle("dark:bg-white", active);
      btn.classList.toggle("text-white", active);
      btn.classList.toggle("dark:text-[#121214]", active);
      btn.classList.toggle("border-transparent", active);
      btn.classList.toggle("bg-stone-100", !active);
      btn.classList.toggle("dark:bg-white/[0.05]", !active);
      btn.classList.toggle("text-stone-700", !active);
      btn.classList.toggle("dark:text-[#d6d1cd]", !active);
      btn.classList.toggle("border-stone-300/80", !active);
      btn.classList.toggle("dark:border-white/12", !active);
    });
  }

  function applyMorningTemplate() {
    const today = formatTodayDate();
    state.compose.category = "morning_report";
    updateTemplateButtonsUI();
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
  }

  function applyEodTemplate() {
    const today = formatTodayDate();
    state.compose.category = "eod_report";
    updateTemplateButtonsUI();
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
  }

  function applyGeneralTemplate() {
    const prevCategory = state.compose.category;
    state.compose.category = "general";
    updateTemplateButtonsUI();
    const subjEl = document.getElementById("compose-subject");
    if (subjEl.value.startsWith("[Morning Plan]") || subjEl.value.startsWith("[EOD Report]")) {
      subjEl.value = "";
    }
    const editorEl = document.getElementById("compose-editor");
    const html = editorEl.innerHTML || "";
    if (
      prevCategory === "morning_report" ||
      prevCategory === "eod_report" ||
      html.includes("Today's Primary Goals") ||
      html.includes("Tasks Completed Today")
    ) {
      editorEl.innerHTML = "";
    }
  }

  function openCompose(options = {}) {
    state.compose.to = options.to ? [...options.to] : [];
    state.compose.cc = options.cc ? [...options.cc] : [];
    state.compose.parentId = options.parentId || null;
    state.compose.category = options.category || "general";

    document.getElementById("compose-title").textContent = options.title || "New Internal Message";
    document.getElementById("compose-subject").value = options.subject || "";
    document.getElementById("compose-editor").innerHTML = options.bodyHtml || "";
    document.getElementById("compose-error").textContent = "";
    document.getElementById("to-input").value = "";
    document.getElementById("cc-input").value = "";
    document.getElementById("editor-font-size").value = "3";
    document.getElementById("editor-font-family").value = "Inter, sans-serif";

    const showCc = state.compose.cc.length > 0;
    document.getElementById("cc-row").classList.toggle("hidden", !showCc);

    renderChips("to");
    renderChips("cc");
    updateTemplateButtonsUI();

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
      let users;
      if (!query) {
        users = state.colleagues;
      } else {
        users = await api(`/api/users/search?q=${encodeURIComponent(query)}`);
      }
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
              ? "bg-blue-600/15 dark:bg-blue-500/20 text-slate-900 dark:text-white"
              : "hover:bg-blue-500/10 text-slate-700 dark:text-[#dbe6ff]"
          }"
        >
          <span class="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold text-white shrink-0 overflow-hidden" style="background-color:${escapeHtml(
            u.avatar_url ? "transparent" : u.avatar_color
          )}">${renderAvatarInner(u)}</span>
          <span class="min-w-0 flex-1">
            <span class="block text-xs font-semibold truncate">${escapeHtml(getDisplayName(u))} <span class="font-normal text-slate-400">(${escapeHtml(
            u.role
          )})</span></span>
            <span class="block text-[11px] font-mono text-blue-600 dark:text-[#7db4ff] truncate">${escapeHtml(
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

    document.getElementById("editor-font-family").addEventListener("change", (e) => {
      editor.focus();
      document.execCommand("fontName", false, e.target.value);
    });

    document.getElementById("editor-font-size").addEventListener("change", (e) => {
      editor.focus();
      document.execCommand("fontSize", false, e.target.value);
    });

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
    const category = state.compose.category || "general";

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
      await loadStats();
      if (state.mode === "mail") {
        await loadEmails(true);
      }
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

  // ==================== GROUP MODALS (Strict Group Admin Permissions) ====================
  function openCreateGroupModal() {
    document.getElementById("group-form").reset();
    document.getElementById("group-error").classList.add("hidden");
    state.groupCreateIcon = null;
    const prev = document.getElementById("group-create-icon-preview");
    prev.textContent = "#";

    const checklist = document.getElementById("group-member-checklist");
    const others = state.colleagues.filter((u) => u.id !== currentUser.id);

    if (others.length === 0) {
      checklist.innerHTML = `<div class="text-xs text-stone-400 py-2">No other colleagues yet — you can create the group and add members later.</div>`;
    } else {
      checklist.innerHTML = others
        .map(
          (u) => `
        <label class="flex items-center gap-2.5 px-3 py-2 rounded-2xl border border-stone-200/70 dark:border-white/[0.08] hover:bg-stone-100 dark:hover:bg-white/[0.05] cursor-pointer">
          <input type="checkbox" value="${u.id}" class="group-member-cb w-4 h-4 rounded" />
          <span class="w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0 overflow-hidden" style="background-color:${escapeHtml(
            u.avatar_url ? "transparent" : u.avatar_color
          )}">${renderAvatarInner(u)}</span>
          <span class="min-w-0 flex-1">
            <span class="block text-xs font-semibold text-stone-900 dark:text-[#f7f5f3] truncate">${escapeHtml(u.full_name)}</span>
            <span class="block text-[10px] text-stone-500 dark:text-[#a69f9a] truncate">${escapeHtml(u.role)}</span>
          </span>
        </label>
      `
        )
        .join("");
    }
    document.getElementById("group-modal").classList.remove("hidden");
    refreshIcons(document.getElementById("group-modal"));
  }

  function openGroupSettingsModal() {
    const room = state.chat.rooms.find((r) => r.id === state.chat.selectedRoomId);
    if (!room || !isGroupAdmin(room)) return;

    document.getElementById("group-settings-error").classList.add("hidden");
    state.groupEditIcon = room.avatar_url || null;
    const prev = document.getElementById("group-edit-icon-preview");
    if (state.groupEditIcon) {
      prev.innerHTML = `<img src="${escapeHtml(state.groupEditIcon)}" class="w-full h-full object-cover" />`;
    } else {
      prev.textContent = "#";
    }
    document.getElementById("group-edit-name").value = room.name;
    document.getElementById("group-edit-desc").value = room.description || "";
    document.getElementById("group-settings-modal").classList.remove("hidden");
    refreshIcons();

    document.querySelectorAll("#detail-body img").forEach((img) => {
      img.classList.add("cursor-pointer", "max-w-full", "rounded-xl");
      img.addEventListener("click", () => openImageLightbox(img.src, img.alt || "Attachment preview"));
    });
  }

  function openGroupMembersModal() {
    const room = state.chat.rooms.find((r) => r.id === state.chat.selectedRoomId);
    if (!room || room.room_type !== "group") return;

    const owner = isGroupAdmin(room);
    const currentIds = new Set(room.members.map((m) => m.id));

    document.getElementById("members-current-list").innerHTML = room.members
      .map((m) => {
        const isRoomOwner = m.id === room.owner_id || m.id === room.created_by;
        return `
      <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-2xl bento-card">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0 overflow-hidden" style="background-color:${escapeHtml(
            m.avatar_url ? "transparent" : m.avatar_color
          )}">${renderAvatarInner(m)}</span>
          <div class="min-w-0">
            <div class="text-xs font-semibold text-stone-900 dark:text-[#f7f5f3] truncate flex items-center gap-1.5">
              <span>${escapeHtml(m.full_name)}</span>
              ${isRoomOwner ? `<span class="text-[9px] px-1.5 py-0.2 rounded-full bg-amber-500/20 dark:bg-[#d9e38c]/20 text-amber-800 dark:text-[#d9e38c]">Group Admin</span>` : ""}
            </div>
            <div class="text-[10px] text-stone-500 dark:text-stone-400 truncate">${escapeHtml(m.role)}</div>
          </div>
        </div>
        ${
          owner && m.id !== currentUser.id && !isRoomOwner
            ? `<button type="button" data-remove-member="${m.id}" class="text-[11px] px-2.5 py-1 rounded-full border border-rose-500/30 text-rose-500 hover:bg-rose-500/10">Remove</button>`
            : m.id === currentUser.id
            ? `<span class="text-[10px] font-mono text-stone-400">You</span>`
            : ""
        }
      </div>
    `;
      })
      .join("");

    // Only group admin sees the Add Participants section
    const addSection = document.getElementById("members-add-section");
    addSection.classList.toggle("hidden", !owner);

    if (owner) {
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
              <div class="text-[10px] text-stone-500 dark:text-stone-400 truncate">${escapeHtml(u.role)}</div>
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
            body: JSON.stringify({
              user_ids: [Number(btn.dataset.addMember)],
              include_history: false,
            }),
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
    }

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
      <div class="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl bento-card">
        <div class="flex items-center gap-2.5 min-w-0 flex-1">
          <div class="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-bold text-white shrink-0 overflow-hidden" style="background-color:${escapeHtml(
            u.avatar_url ? "transparent" : u.avatar_color
          )}">${renderAvatarInner(u)}</div>
          <div class="min-w-0">
            <div class="text-xs font-semibold text-stone-900 dark:text-[#f7f5f3] flex items-center gap-1.5 truncate">
              <span>${escapeHtml(u.full_name)}</span>
              <span class="text-[10px] px-2 py-0.2 rounded-full ${
                u.is_admin
                  ? "bg-amber-500/20 dark:bg-[#d9e38c]/20 text-amber-800 dark:text-[#d9e38c] font-bold"
                  : "bg-stone-200 dark:bg-white/10 text-stone-600 dark:text-[#a69f9a]"
              }">${u.is_admin ? "Admin" : "User"}</span>
            </div>
            <div class="text-[11px] text-stone-500 dark:text-[#9c9590] truncate">${escapeHtml(u.role)}</div>
          </div>
        </div>
        ${
          u.id === currentUser.id
            ? `<span class="text-[11px] text-stone-400 font-mono">You</span>`
            : `<div class="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  data-toggle-admin="${u.id}"
                  data-next-admin="${!u.is_admin}"
                  class="px-3 py-1.5 rounded-full text-[11px] font-semibold border transition-colors ${
                    u.is_admin
                      ? "border-amber-500/30 text-amber-600 dark:text-amber-300 hover:bg-amber-500/10"
                      : "border-stone-300 dark:border-white/15 text-stone-800 dark:text-[#d9e38c] hover:bg-stone-200/60 dark:hover:bg-white/10"
                  }"
                >
                  ${u.is_admin ? "Make User" : "Make Admin"}
                </button>
                <button
                  type="button"
                  data-remove-user="${u.id}"
                  data-user-name="${escapeHtml(u.full_name)}"
                  class="px-3 py-1.5 rounded-full text-[11px] font-semibold border border-rose-500/35 text-rose-500 hover:bg-rose-500/15 transition-colors"
                >
                  Remove
                </button>
              </div>`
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
          showToast("User role updated!", "success");
          await Promise.all([refreshAdminUsersList(), loadColleagues()]);
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    listEl.querySelectorAll("[data-remove-user]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const uid = Number(btn.dataset.removeUser);
        if (btn.dataset.confirming !== "true") {
          btn.dataset.confirming = "true";
          btn.textContent = "Confirm Remove";
          btn.classList.add("bg-rose-600", "text-white");
          setTimeout(() => {
            if (btn.isConnected) {
              btn.dataset.confirming = "false";
              btn.textContent = "Remove";
              btn.classList.remove("bg-rose-600", "text-white");
            }
          }, 3000);
          return;
        }
        try {
          await api(`/api/admin/users/${uid}`, { method: "DELETE" });
          showToast(`Removed ${btn.dataset.userName}`, "success");
          await Promise.all([refreshAdminUsersList(), loadColleagues(), loadChatRooms()]);
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
  }

  // ==================== HELPERS: IMAGE & FILE UPLOAD ====================
  function resizeImageFileToDataUrl(file, maxSize = 180) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement("canvas");
          const scale = Math.min(maxSize / img.width, maxSize / img.height, 1);
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL("image/jpeg", 0.85));
        };
        img.onerror = reject;
        img.src = reader.result;
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function updateThemeChoiceUI() {
    const activeTheme = window.TobeTheme?.get() || "dark";
    document.querySelectorAll(".theme-choice-btn").forEach((btn) => {
      const active = btn.dataset.themeChoice === activeTheme;
      btn.classList.toggle("bg-blue-600", active);
      btn.classList.toggle("text-white", active);
      btn.classList.toggle("shadow-md", active);
      btn.classList.toggle("border-transparent", active);
      btn.classList.toggle("bg-slate-100", !active);
      btn.classList.toggle("dark:bg-blue-950/40", !active);
      btn.classList.toggle("text-slate-700", !active);
      btn.classList.toggle("dark:text-[#a9b8dc]", !active);
      btn.classList.toggle("border-slate-300", !active);
      btn.classList.toggle("dark:border-blue-400/20", !active);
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

    document.getElementById("btn-sidebar-collapse")?.addEventListener("click", () => {
      state.sidebarCollapsed = !state.sidebarCollapsed;
      localStorage.setItem("2bconnect_sidebar_collapsed", String(state.sidebarCollapsed));
      applySidebarCollapsedUI();
    });

    document.getElementById("mobile-back-btn")?.addEventListener("click", () => {
      document.getElementById("reading-pane").classList.add("hidden");
      document.getElementById("reading-pane").classList.remove("flex");
      document.getElementById("list-pane").classList.remove("hidden");
    });

    document.getElementById("chat-mobile-back-btn")?.addEventListener("click", () => {
      closeActiveChatScreen();
    });

    // In-Chat Search & Scroll-to-Bottom
    const chatFeed = document.getElementById("chat-messages");
    const scrollBottomBtn = document.getElementById("btn-scroll-bottom");
    chatFeed?.addEventListener("scroll", () => {
      closeFloatingMessageMenu();
      const distanceFromBottom = chatFeed.scrollHeight - chatFeed.scrollTop - chatFeed.clientHeight;
      scrollBottomBtn?.classList.toggle("hidden", distanceFromBottom < 120);
    });
    scrollBottomBtn?.addEventListener("click", () => {
      chatFeed.scrollTo({ top: chatFeed.scrollHeight, behavior: "smooth" });
      scrollBottomBtn.classList.add("hidden");
    });

    const inSearchBar = document.getElementById("chat-in-search-bar");
    const inSearchInput = document.getElementById("chat-in-search-input");
    document.getElementById("btn-chat-in-search")?.addEventListener("click", () => {
      const opening = inSearchBar.classList.contains("hidden");
      inSearchBar.classList.toggle("hidden");
      if (opening) {
        inSearchInput.focus();
      } else {
        inSearchInput.value = "";
        state.chat.inSearchQuery = "";
        renderChatMessages(true);
      }
    });
    inSearchInput?.addEventListener("input", () => {
      state.chat.inSearchQuery = inSearchInput.value;
      renderChatMessages(true);
    });
    document.getElementById("chat-in-search-clear")?.addEventListener("click", () => {
      inSearchInput.value = "";
      state.chat.inSearchQuery = "";
      inSearchBar.classList.add("hidden");
      renderChatMessages(true);
    });

    // Reload button beside notification bell
    document.getElementById("btn-reload-list").addEventListener("click", async () => {
      await syncStateViaHttp();
      showToast("Messages & chats refreshed", "success");
    });

    // Chat nav button -> always open Chat with right screen empty until user picks a conversation
    document.getElementById("nav-chat-btn").addEventListener("click", () => {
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

    // Mail folder clicks -> close chat & switch to Mail mode
    document.querySelectorAll(".folder-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.folder = btn.dataset.folder;
        state.filter = "all";
        setMode("mail");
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

    // Reading text size controls
    document.getElementById("read-size-dec").addEventListener("click", () => {
      if (state.readSizeIdx > 0) {
        state.readSizeIdx -= 1;
        applyReadingBodySize();
      }
    });
    document.getElementById("read-size-inc").addEventListener("click", () => {
      if (state.readSizeIdx < READ_SIZE_CLASSES.length - 1) {
        state.readSizeIdx += 1;
        applyReadingBodySize();
      }
    });

    // Calendar Modal
    const calModal = document.getElementById("calendar-modal");
    document.getElementById("btn-calendar-modal").addEventListener("click", () => {
      state.calendarDate = new Date();
      renderCalendar();
      calModal.classList.remove("hidden");
    });
    document.getElementById("calendar-modal-close").addEventListener("click", () => calModal.classList.add("hidden"));
    calModal.addEventListener("click", (e) => {
      if (e.target === calModal) calModal.classList.add("hidden");
    });
    document.getElementById("cal-prev-btn").addEventListener("click", () => {
      state.calendarDate = new Date(state.calendarDate.getFullYear(), state.calendarDate.getMonth() - 1, 1);
      renderCalendar();
    });
    document.getElementById("cal-next-btn").addEventListener("click", () => {
      state.calendarDate = new Date(state.calendarDate.getFullYear(), state.calendarDate.getMonth() + 1, 1);
      renderCalendar();
    });
    document.getElementById("cal-today-btn").addEventListener("click", () => {
      state.calendarDate = new Date();
      renderCalendar();
    });

    // Chat filters & search
    document.querySelectorAll(".chat-filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.chat.filter = chip.dataset.chatFilter;
        renderChatLists();
      });
    });
    document.getElementById("chat-search-input").addEventListener("input", (e) => {
      state.chat.search = e.target.value;
      renderChatLists();
    });

    document.getElementById("btn-chat-saved-filter").addEventListener("click", () => {
      state.chat.savedOnly = !state.chat.savedOnly;
      const room = state.chat.rooms.find((r) => r.id === state.chat.selectedRoomId);
      if (room) renderChatHeader(room);
      renderChatMessages();
    });

    // Clear Chat (preserves starred/saved messages, with confirmation modal)
    document.getElementById("btn-clear-chat").addEventListener("click", () => {
      if (!state.chat.selectedRoomId) return;
      const roomId = state.chat.selectedRoomId;
      openConfirmModal(
        "Clear Chat?",
        "This will remove all messages in this conversation for you, while keeping your starred/saved messages safe.",
        "Clear Chat",
        async () => {
          const res = await api(`/api/chat/rooms/${roomId}/clear`, { method: "POST" });
          state.chat.messages = await api(`/api/chat/rooms/${roomId}/messages`);
          renderChatMessages();
          loadChatRooms();
          showToast(`Chat cleared (${res.kept_starred_count} starred kept)`, "success");
        }
      );
    });

    // Emoji Picker Popover (stays open so multiple emojis can be selected in one go)
    const emojiPopover = document.getElementById("emoji-popover");
    const emojiGrid = document.getElementById("emoji-grid");
    emojiGrid.innerHTML = EMOJIS.map(
      (em) => `<button type="button" data-emoji="${em}" class="h-8 w-8 rounded-lg hover:bg-blue-500/15 text-base flex items-center justify-center transition-colors">${em}</button>`
    ).join("");

    emojiGrid.querySelectorAll("[data-emoji]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const input = document.getElementById("chat-message-input");
        const start = input.selectionStart ?? input.value.length;
        const end = input.selectionEnd ?? input.value.length;
        const em = btn.dataset.emoji;
        input.value = input.value.slice(0, start) + em + input.value.slice(end);
        input.focus();
        input.setSelectionRange(start + em.length, start + em.length);
      });
    });

    document.getElementById("btn-chat-emoji").addEventListener("click", (e) => {
      e.stopPropagation();
      emojiPopover.classList.toggle("hidden");
    });
    document.getElementById("emoji-popover-close").addEventListener("click", () => emojiPopover.classList.add("hidden"));
    document.addEventListener("click", (e) => {
      if (!emojiPopover.classList.contains("hidden") && !e.target.closest("#emoji-popover") && !e.target.closest("#btn-chat-emoji")) {
        emojiPopover.classList.add("hidden");
      }
    });

    // Chat Document / Image Upload Helper (2MB max images, 15MB max DB-persisted files/PDFs)
    async function uploadAndStageChatFile(file) {
      if (!file) return;
      const isImg =
        (file.type && file.type.startsWith("image/")) ||
        /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(file.name || "");
      const maxBytes = isImg ? 2 * 1024 * 1024 : 15 * 1024 * 1024;
      if (file.size > maxBytes) {
        showToast(
          isImg ? "Images must be 2 MB or smaller." : "Files & PDFs must be 15 MB or smaller for permanent storage.",
          "error"
        );
        return;
      }
      const fname = file.name || (isImg ? `pasted-image-${Date.now()}.png` : `file-${Date.now()}`);
      const previewBox = document.getElementById("chat-attachment-preview");
      const previewName = document.getElementById("chat-attachment-name");
      previewName.textContent = `Uploading ${fname}...`;
      previewBox.classList.remove("hidden");
      try {
        const formData = new FormData();
        formData.append("file", file, fname);
        const resp = await fetch("/api/chat/upload", {
          method: "POST",
          body: formData,
        });
        const uploaded = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          throw new Error(uploaded.detail || "Upload failed");
        }
        state.chat.pendingAttachment = {
          name: uploaded.attachment_name || fname,
          mime: uploaded.attachment_mime || file.type || "application/octet-stream",
          url: uploaded.attachment_url,
          size: uploaded.attachment_size || file.size,
        };
        previewName.textContent = `${state.chat.pendingAttachment.name} (${formatBytes(state.chat.pendingAttachment.size)}) — Press Enter to send`;
        refreshIcons(previewBox);
        document.getElementById("chat-message-input").focus();
      } catch (err) {
        state.chat.pendingAttachment = null;
        previewBox.classList.add("hidden");
        showToast(err.message || "Failed to upload file.", "error");
      }
    }

    document.getElementById("chat-file-input").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      await uploadAndStageChatFile(file);
      e.target.value = "";
    });
    document.getElementById("chat-attachment-clear").addEventListener("click", () => {
      state.chat.pendingAttachment = null;
      document.getElementById("chat-file-input").value = "";
      document.getElementById("chat-attachment-preview").classList.add("hidden");
    });

    // Ctrl+V Paste image/file & Drag-and-Drop onto active chat
    const chatActivePane = document.getElementById("chat-active");
    const dropOverlay = document.getElementById("chat-drop-overlay");
    let dragDepth = 0;

    chatActivePane?.addEventListener("paste", async (e) => {
      if (!state.chat.selectedRoomId) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) {
            e.preventDefault();
            await uploadAndStageChatFile(f);
            return;
          }
        }
      }
    });

    chatActivePane?.addEventListener("dragenter", (e) => {
      if (!state.chat.selectedRoomId) return;
      e.preventDefault();
      dragDepth += 1;
      dropOverlay?.classList.remove("hidden");
    });
    chatActivePane?.addEventListener("dragover", (e) => {
      if (!state.chat.selectedRoomId) return;
      e.preventDefault();
    });
    chatActivePane?.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dropOverlay?.classList.add("hidden");
    });
    chatActivePane?.addEventListener("drop", async (e) => {
      if (!state.chat.selectedRoomId) return;
      e.preventDefault();
      dragDepth = 0;
      dropOverlay?.classList.add("hidden");
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        await uploadAndStageChatFile(file);
      }
    });

    // Chat composer + Enter anywhere while attachment is staged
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
    chatActivePane?.addEventListener("keydown", (e) => {
      if (
        e.key === "Enter" &&
        !e.shiftKey &&
        state.chat.pendingAttachment &&
        document.activeElement !== chatInput &&
        document.activeElement?.id !== "chat-in-search-input"
      ) {
        e.preventDefault();
        sendChatMessage();
      }
    });
    document.getElementById("chat-composer-form").addEventListener("submit", (e) => {
      e.preventDefault();
      sendChatMessage();
    });

    // Group creation + icon upload
    document.getElementById("btn-new-group").addEventListener("click", openCreateGroupModal);
    document.getElementById("chat-new-group-mini").addEventListener("click", openCreateGroupModal);
    document.getElementById("group-modal-close").addEventListener("click", () => {
      document.getElementById("group-modal").classList.add("hidden");
    });
    document.getElementById("group-create-icon-file").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const dataUrl = await resizeImageFileToDataUrl(file, 160);
      state.groupCreateIcon = dataUrl;
      document.getElementById("group-create-icon-preview").innerHTML = `<img src="${escapeHtml(dataUrl)}" class="w-full h-full object-cover" />`;
    });
    document.getElementById("group-create-icon-clear").addEventListener("click", () => {
      state.groupCreateIcon = null;
      document.getElementById("group-create-icon-file").value = "";
      document.getElementById("group-create-icon-preview").textContent = "#";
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
          body: JSON.stringify({
            name,
            description,
            avatar_url: state.groupCreateIcon,
            member_ids,
          }),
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

    // Group Settings (Rename + Icon upload — Owner only)
    document.getElementById("btn-group-settings").addEventListener("click", openGroupSettingsModal);
    document.getElementById("group-settings-close").addEventListener("click", () => {
      document.getElementById("group-settings-modal").classList.add("hidden");
    });
    document.getElementById("group-edit-icon-file").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const dataUrl = await resizeImageFileToDataUrl(file, 160);
      state.groupEditIcon = dataUrl;
      document.getElementById("group-edit-icon-preview").innerHTML = `<img src="${escapeHtml(dataUrl)}" class="w-full h-full object-cover" />`;
    });
    document.getElementById("group-edit-icon-remove").addEventListener("click", () => {
      state.groupEditIcon = null;
      document.getElementById("group-edit-icon-file").value = "";
      document.getElementById("group-edit-icon-preview").textContent = "#";
    });
    document.getElementById("group-settings-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!state.chat.selectedRoomId) return;
      const errEl = document.getElementById("group-settings-error");
      errEl.classList.add("hidden");
      try {
        await api(`/api/chat/groups/${state.chat.selectedRoomId}`, {
          method: "PATCH",
          body: JSON.stringify({
            name: document.getElementById("group-edit-name").value.trim(),
            description: document.getElementById("group-edit-desc").value.trim(),
            avatar_url: state.groupEditIcon,
          }),
        });
        document.getElementById("group-settings-modal").classList.add("hidden");
        await loadChatRooms();
        showToast("Group updated!", "success");
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    });

    // Members Modal & Confirm Leave Modal
    document.getElementById("btn-group-members").addEventListener("click", openGroupMembersModal);
    document.getElementById("members-modal-close").addEventListener("click", () => {
      document.getElementById("members-modal").classList.add("hidden");
    });

    const leaveModal = document.getElementById("leave-confirm-modal");
    document.getElementById("btn-leave-group").addEventListener("click", () => {
      const room = state.chat.rooms.find((r) => r.id === state.chat.selectedRoomId);
      if (!room) return;
      document.getElementById("leave-confirm-text").textContent =
        `Are you sure you want to leave "${room.name}"? You will only see this group again if the group admin adds you back.`;
      leaveModal.classList.remove("hidden");
      refreshIcons();
    });
    document.getElementById("leave-cancel-btn").addEventListener("click", () => leaveModal.classList.add("hidden"));
    document.getElementById("leave-confirm-btn").addEventListener("click", async () => {
      if (!state.chat.selectedRoomId) return;
      await api(`/api/chat/groups/${state.chat.selectedRoomId}/members/${currentUser.id}`, {
        method: "DELETE",
      });
      leaveModal.classList.add("hidden");
      closeActiveChatScreen();
      await loadChatRooms();
      showToast("You left the group");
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
        alertEl.className = "px-3 py-2 rounded-xl text-xs font-medium border bg-emerald-500/10 text-emerald-400 border-emerald-500/30";
        alertEl.textContent = "Account created successfully.";
        await Promise.all([refreshAdminUsersList(), loadColleagues()]);
      } catch (err) {
        alertEl.className = "px-3 py-2 rounded-xl text-xs font-medium border bg-rose-500/10 text-rose-400 border-rose-500/30";
        alertEl.textContent = err.message;
      }
    });

    // Compose triggers & 3 Template Buttons
    document.getElementById("btn-compose").addEventListener("click", () => openCompose());
    document.getElementById("mobile-compose-btn").addEventListener("click", () => openCompose());
    document.getElementById("tpl-morning-btn").addEventListener("click", applyMorningTemplate);
    document.getElementById("tpl-eod-btn").addEventListener("click", applyEodTemplate);
    document.getElementById("tpl-general-btn").addEventListener("click", applyGeneralTemplate);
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

    // Mail 3-Dots More Menu
    const mailMoreMenu = document.getElementById("mail-more-menu");
    document.getElementById("btn-mail-more")?.addEventListener("click", (e) => {
      e.stopPropagation();
      document.querySelectorAll("[data-msg-menu]").forEach((m) => m.classList.add("hidden"));
      mailMoreMenu?.classList.toggle("hidden");
    });
    document.getElementById("mail-menu-star")?.addEventListener("click", async () => {
      mailMoreMenu?.classList.add("hidden");
      if (!state.selectedEmail) return;
      await updateEmailFlags(state.selectedEmail.id, { is_starred: !state.selectedEmail.is_starred });
    });
    document.getElementById("mail-menu-download")?.addEventListener("click", () => {
      mailMoreMenu?.classList.add("hidden");
      if (!state.selectedEmail) return;
      const em = state.selectedEmail;
      const docContent = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(em.subject)}</title></head><body style="font-family:sans-serif;max-width:760px;margin:32px auto;line-height:1.6;"><h2>${escapeHtml(em.subject)}</h2><p><strong>From:</strong> ${escapeHtml(em.sender.full_name)} &lt;${escapeHtml(em.sender.internal_email)}&gt;<br><strong>To:</strong> ${escapeHtml(em.recipient_emails.join(", "))}<br><strong>Date:</strong> ${escapeHtml(formatFullTime(em.created_at))}</p><hr>${em.body_html}</body></html>`;
      const blob = new Blob([docContent], { type: "text/html;charset=utf-8" });
      const blobUrl = URL.createObjectURL(blob);
      const safeName = (em.subject || "message").replace(/[^a-z0-9._-]+/gi, "_").slice(0, 50);
      triggerFileDownload(blobUrl, `${safeName}.html`);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
    });
    document.getElementById("mail-menu-delete")?.addEventListener("click", async () => {
      mailMoreMenu?.classList.add("hidden");
      if (!state.selectedEmail) return;
      if (state.selectedEmail.is_deleted) {
        await api(`/api/emails/${state.selectedEmail.id}`, { method: "DELETE" });
        state.selectedId = null;
        state.selectedEmail = null;
        renderReadingPane(null);
        await Promise.all([loadStats(), loadEmails(false)]);
        showToast("Message permanently deleted");
      } else {
        await updateEmailFlags(state.selectedEmail.id, { is_deleted: true });
        showToast("Moved to Trash");
      }
    });

    // Image Preview Lightbox
    const lightbox = document.getElementById("image-lightbox");
    document.getElementById("lightbox-close")?.addEventListener("click", closeImageLightbox);
    lightbox?.addEventListener("click", (e) => {
      if (e.target === lightbox) closeImageLightbox();
    });

    // Confirmation Modal (Clear Chat & Unsend)
    const confirmModal = document.getElementById("confirm-action-modal");
    document.getElementById("confirm-action-cancel")?.addEventListener("click", closeConfirmModal);
    confirmModal?.addEventListener("click", (e) => {
      if (e.target === confirmModal) closeConfirmModal();
    });
    document.getElementById("confirm-action-ok")?.addEventListener("click", async () => {
      const fn = pendingConfirmCallback;
      closeConfirmModal();
      if (typeof fn === "function") await fn();
    });

    // Floating Message 3-Dots Actions Menu Handlers
    document.getElementById("fmenu-star")?.addEventListener("click", async () => {
      const mid = floatingMenuMsgId;
      closeFloatingMessageMenu();
      if (!mid) return;
      const res = await api(`/api/chat/messages/${mid}/save`, { method: "POST" });
      const target = state.chat.messages.find((m) => m.id === mid);
      if (target) target.is_saved = res.is_saved;
      renderChatMessages(true);
      showToast(res.is_saved ? "Message starred & protected" : "Removed from starred");
    });
    document.getElementById("fmenu-copy")?.addEventListener("click", async () => {
      const mid = floatingMenuMsgId;
      closeFloatingMessageMenu();
      const msg = state.chat.messages.find((m) => m.id === mid);
      await copyMessageToClipboard(msg);
    });
    document.getElementById("fmenu-download")?.addEventListener("click", () => {
      const mid = floatingMenuMsgId;
      closeFloatingMessageMenu();
      const msg = state.chat.messages.find((m) => m.id === mid);
      if (!msg) return;
      triggerFileDownload(getAttachmentSrc(msg), msg.attachment_name || "attachment");
    });
    document.getElementById("fmenu-del-me")?.addEventListener("click", async () => {
      const mid = floatingMenuMsgId;
      closeFloatingMessageMenu();
      if (!mid) return;
      await api(`/api/chat/messages/${mid}`, { method: "DELETE" });
      state.chat.messages = state.chat.messages.filter((m) => m.id !== mid);
      if (state.chat.selectedRoomId) {
        state.chat.messagesByRoom.set(state.chat.selectedRoomId, state.chat.messages);
      }
      renderChatMessages(true);
      loadChatRooms();
      showToast("Deleted for you");
    });
    document.getElementById("fmenu-unsend")?.addEventListener("click", () => {
      const mid = floatingMenuMsgId;
      closeFloatingMessageMenu();
      if (!mid) return;
      openConfirmModal(
        "Unsend Message?",
        "This will permanently remove this message for everyone in the chat (available within 15 minutes of sending).",
        "Unsend",
        async () => {
          try {
            await api(`/api/chat/messages/${mid}?for_everyone=true`, { method: "DELETE" });
            state.chat.messages = state.chat.messages.filter((m) => m.id !== mid);
            if (state.chat.selectedRoomId) {
              state.chat.messagesByRoom.set(state.chat.selectedRoomId, state.chat.messages);
            }
            renderChatMessages(true);
            loadChatRooms();
            showToast("Message unsent");
          } catch (err) {
            showToast(err.message, "error");
          }
        }
      );
    });

    // Close open 3-dot menus on outside click & modals on Escape
    document.addEventListener("click", (e) => {
      if (!e.target.closest("#floating-msg-menu") && !e.target.closest("[data-msg-menu-btn]")) {
        closeFloatingMessageMenu();
      }
      if (!e.target.closest("#mail-more-menu") && !e.target.closest("#btn-mail-more")) {
        mailMoreMenu?.classList.add("hidden");
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeImageLightbox();
        closeConfirmModal();
        closeFloatingMessageMenu();
        mailMoreMenu?.classList.add("hidden");
      }
    });

    // Settings Modal (5 Tabs: General, Contacts, Security, Chat & Mail, Themes)
    const settingsModal = document.getElementById("settings-modal");
    const cpAlert = document.getElementById("cp-alert");
    const cpForm = document.getElementById("change-password-form");
    const retAlert = document.getElementById("retention-alert");

    function switchSettingsTab(tabName) {
      document.querySelectorAll(".settings-tab-btn").forEach((btn) => {
        const active = btn.dataset.settingsTab === tabName;
        btn.classList.toggle("bg-blue-600/20", active);
        btn.classList.toggle("text-blue-700", active);
        btn.classList.toggle("dark:text-white", active);
        btn.classList.toggle("border", active);
        btn.classList.toggle("border-blue-500/30", active);
        btn.classList.toggle("text-slate-600", !active);
        btn.classList.toggle("dark:text-[#98abd4]", !active);
        btn.classList.toggle("hover:bg-blue-500/10", !active);
      });
      document.querySelectorAll(".settings-panel").forEach((panel) => {
        panel.classList.toggle("hidden", panel.dataset.settingsPanel !== tabName);
      });
    }

    function renderSettingsContactsList() {
      const container = document.getElementById("settings-contacts-list");
      const others = state.colleagues.filter((u) => u.id !== currentUser.id);
      if (others.length === 0) {
        container.innerHTML = `<div class="text-xs text-slate-400 py-3">No other colleagues registered yet.</div>`;
        return;
      }
      container.innerHTML = others
        .map((u) => {
          const alias = state.contactAliases.get(u.id) || "";
          return `
            <div class="flex flex-wrap sm:flex-nowrap items-center gap-2.5 px-3 py-2.5 rounded-2xl border border-blue-900/10 dark:border-blue-400/12 bg-slate-50/70 dark:bg-blue-950/25">
              <div class="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-bold text-white shrink-0 overflow-hidden" style="background-color:${escapeHtml(
                u.avatar_url ? "transparent" : u.avatar_color
              )}">${renderAvatarInner(u)}</div>
              <div class="min-w-0 flex-1">
                <div class="text-xs font-semibold text-slate-900 dark:text-[#f1f5ff] truncate">${escapeHtml(u.full_name)}</div>
                <div class="text-[10px] text-slate-500 dark:text-[#8ea2ce] truncate">${escapeHtml(u.role)}</div>
              </div>
              <div class="flex items-center gap-1.5 w-full sm:w-auto">
                <input
                  type="text"
                  data-alias-input="${u.id}"
                  value="${escapeHtml(alias)}"
                  placeholder="Custom name..."
                  class="w-full sm:w-36 px-2.5 py-1.5 rounded-xl text-xs bg-white dark:bg-[#090f24] border border-slate-200 dark:border-blue-400/20 text-slate-900 dark:text-white focus:outline-none"
                />
                <button
                  type="button"
                  data-save-alias="${u.id}"
                  class="cta-pill px-3 py-1.5 rounded-full text-[11px] font-semibold shrink-0"
                >
                  Save
                </button>
              </div>
            </div>
          `;
        })
        .join("");

      container.querySelectorAll("[data-save-alias]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const cid = Number(btn.dataset.saveAlias);
          const inp = container.querySelector(`[data-alias-input="${cid}"]`);
          const nickname = inp ? inp.value.trim() : "";
          await api(`/api/users/contacts/${cid}`, {
            method: "PUT",
            body: JSON.stringify({ nickname }),
          });
          if (nickname) state.contactAliases.set(cid, nickname);
          else state.contactAliases.delete(cid);
          renderChatLists();
          if (state.chat.selectedRoomId) {
            const room = state.chat.rooms.find((r) => r.id === state.chat.selectedRoomId);
            if (room) renderChatHeader(room);
            renderChatMessages(true);
          }
          if (state.mode === "mail") renderEmailList();
          showToast(nickname ? `Saved contact name "${nickname}"` : "Reset to default name", "success");
        });
      });
    }

    document.querySelectorAll(".settings-tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchSettingsTab(btn.dataset.settingsTab));
    });

    document.querySelectorAll(".theme-choice-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        window.TobeTheme.set(btn.dataset.themeChoice);
        updateThemeChoiceUI();
        refreshIcons();
      });
    });

    document.getElementById("settings-open-profile-btn")?.addEventListener("click", () => {
      settingsModal.classList.add("hidden");
      document.getElementById("btn-profile-modal").click();
    });

    document.getElementById("language-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const lang = document.getElementById("settings-language").value;
      const res = await api("/api/auth/language", {
        method: "PATCH",
        body: JSON.stringify({ language: lang }),
      });
      currentUser = res.user;
      state.language = lang;
      applyTranslations();
      showToast("Language preference saved", "success");
    });

    document.getElementById("btn-settings-modal").addEventListener("click", () => {
      cpAlert.classList.add("hidden");
      retAlert.classList.add("hidden");
      cpForm.reset();
      document.getElementById("settings-id-name").textContent = currentUser.full_name;
      document.getElementById("settings-id-role").textContent = currentUser.role;
      document.getElementById("settings-id-email").textContent = currentUser.internal_email;
      document.getElementById("settings-language").value = state.language || "en";
      document.getElementById("ret-mail").value = currentUser.mail_retention_days ? String(currentUser.mail_retention_days) : "never";
      document.getElementById("ret-chat").value = currentUser.chat_retention_days ? String(currentUser.chat_retention_days) : "never";
      renderSettingsContactsList();
      updateThemeChoiceUI();
      switchSettingsTab("general");
      settingsModal.classList.remove("hidden");
      refreshIcons(settingsModal);
    });

    document.getElementById("settings-modal-close").addEventListener("click", () => {
      settingsModal.classList.add("hidden");
    });
    settingsModal.addEventListener("click", (e) => {
      if (e.target === settingsModal) settingsModal.classList.add("hidden");
    });

    document.getElementById("retention-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      retAlert.classList.add("hidden");
      const mailRaw = document.getElementById("ret-mail").value;
      const chatRaw = document.getElementById("ret-chat").value;
      const mail_retention_days = mailRaw === "never" ? null : Number(mailRaw);
      const chat_retention_days = chatRaw === "never" ? null : Number(chatRaw);

      try {
        const res = await api("/api/auth/retention", {
          method: "PATCH",
          body: JSON.stringify({ mail_retention_days, chat_retention_days }),
        });
        currentUser = res.user;
        retAlert.className = "px-3 py-2 rounded-xl text-xs font-medium border bg-emerald-500/10 text-emerald-500 border-emerald-500/30";
        retAlert.textContent = "Retention policy saved & applied.";
        await Promise.all([loadStats(), loadEmails(true), loadChatRooms()]);
        if (state.chat.selectedRoomId) {
          state.chat.messages = await api(`/api/chat/rooms/${state.chat.selectedRoomId}/messages`);
          renderChatMessages();
        }
        showToast("Auto-delete policy updated!", "success");
      } catch (err) {
        retAlert.className = "px-3 py-2 rounded-xl text-xs font-medium border bg-rose-500/10 text-rose-400 border-rose-500/30";
        retAlert.textContent = err.message;
      }
    });

    function showCpAlert(msg, type = "error") {
      cpAlert.classList.remove(
        "hidden",
        "bg-rose-500/10",
        "text-rose-400",
        "border-rose-500/30",
        "bg-emerald-500/10",
        "text-emerald-500",
        "border-emerald-500/30"
      );
      if (type === "success") {
        cpAlert.classList.add("bg-emerald-500/10", "text-emerald-500", "border-emerald-500/30");
      } else {
        cpAlert.classList.add("bg-rose-500/10", "text-rose-400", "border-rose-500/30");
      }
      cpAlert.textContent = msg;
    }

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

    document.getElementById("btn-logout").addEventListener("click", async () => {
      await fetch("/api/auth/logout", { method: "POST" });
      window.location.href = "/login";
    });

    // Profile Modal
    const profileModal = document.getElementById("profile-modal");
    const profileAlert = document.getElementById("profile-alert");

    document.getElementById("btn-profile-modal").addEventListener("click", () => {
      profileAlert.classList.add("hidden");
      state.profileDraftAvatar = currentUser.avatar_url || null;
      applyAvatarElement(document.getElementById("profile-preview-avatar"), currentUser);
      document.getElementById("profile-fullname").value = currentUser.full_name;
      document.getElementById("profile-role").value = currentUser.role;
      document.getElementById("profile-email-readonly").textContent = currentUser.internal_email;
      profileModal.classList.remove("hidden");
      refreshIcons();
    });

    document.getElementById("profile-modal-close").addEventListener("click", () => {
      profileModal.classList.add("hidden");
    });
    profileModal.addEventListener("click", (e) => {
      if (e.target === profileModal) profileModal.classList.add("hidden");
    });

    document.getElementById("profile-avatar-file").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await resizeImageFileToDataUrl(file, 180);
        state.profileDraftAvatar = dataUrl;
        applyAvatarElement(document.getElementById("profile-preview-avatar"), {
          ...currentUser,
          avatar_url: dataUrl,
        });
      } catch {
        showToast("Could not read image file.", "error");
      }
    });

    document.getElementById("profile-avatar-remove").addEventListener("click", () => {
      state.profileDraftAvatar = null;
      applyAvatarElement(document.getElementById("profile-preview-avatar"), {
        ...currentUser,
        avatar_url: null,
      });
    });

    document.getElementById("profile-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      profileAlert.classList.add("hidden");
      const full_name = document.getElementById("profile-fullname").value.trim();
      const role = document.getElementById("profile-role").value.trim();

      try {
        const res = await api("/api/auth/profile", {
          method: "PATCH",
          body: JSON.stringify({
            full_name,
            role,
            avatar_url: state.profileDraftAvatar,
          }),
        });
        currentUser = res.user;
        renderUserProfile();
        profileModal.classList.add("hidden");
        showToast("Profile updated!", "success");
        await Promise.all([loadColleagues(), loadChatRooms()]);
      } catch (err) {
        profileAlert.className = "px-3 py-2 rounded-xl text-xs font-medium border bg-rose-500/10 text-rose-400 border-rose-500/30";
        profileAlert.textContent = err.message;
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
        else if (!calModal.classList.contains("hidden")) calModal.classList.add("hidden");
        else if (!document.getElementById("group-modal").classList.contains("hidden"))
          document.getElementById("group-modal").classList.add("hidden");
        else if (!document.getElementById("group-settings-modal").classList.contains("hidden"))
          document.getElementById("group-settings-modal").classList.add("hidden");
        else if (!document.getElementById("members-modal").classList.contains("hidden"))
          document.getElementById("members-modal").classList.add("hidden");
        else if (!leaveModal.classList.contains("hidden")) leaveModal.classList.add("hidden");
        else if (!adminModal.classList.contains("hidden")) adminModal.classList.add("hidden");
        else if (!settingsModal.classList.contains("hidden")) settingsModal.classList.add("hidden");
        else if (!profileModal.classList.contains("hidden")) profileModal.classList.add("hidden");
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

  // Boot — Start in Chat mode with empty right pane until user clicks a colleague or group
  applySidebarCollapsedUI();
  renderUserProfile();
  updateOnlineCounterUI();
  setMode("chat");
  setupAutocomplete("to");
  setupAutocomplete("cc");
  setupEditorToolbar();
  bindEvents();
  refreshIcons();
  connectWebSocket();

  Promise.all([loadStats(), loadChatRooms(), loadColleagues(), loadContactAliases(), loadTranslations()]);
})();
