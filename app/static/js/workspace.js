(function () {
  let currentUser = window.CURRENT_USER;
  if (!currentUser) return;

  const state = {
    mode: "chat", // Dedicated internal chat first; Mail folders switch seamlessly to "mail"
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
      filter: "all", // all | users | groups
      search: "",
      selectedRoomId: null,
      messages: [],
      savedOnly: false,
      typingTimers: new Map(),
      lastTypingSentAt: 0,
    },
    ws: {
      socket: null,
      reconnectDelay: 1500,
      pingInterval: null,
      fallbackTimer: null,
      connected: false,
    },
    profileDraftAvatar: undefined,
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
      classes: "bg-lime-500/12 text-[#d9e38c] border-[#d9e38c]/25",
    },
    eod_report: {
      label: "EOD Report",
      classes: "bg-amber-500/12 text-[#fb923c] border-amber-500/25",
    },
    general: {
      label: "General",
      classes: "bg-white/[0.06] text-[#b6b0ab] border-white/15",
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
      '<a href="$1" target="_blank" rel="noopener noreferrer" class="underline text-[#d9e38c]">$1</a>'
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
    document.title = total > 0 ? `(${total}) ${brand}` : `${brand} — Internal Chat & Mail`;
  }

  function setMode(mode) {
    state.mode = mode;
    const isMail = mode === "mail";

    document.getElementById("mail-workspace").classList.toggle("hidden", !isMail);
    document.getElementById("mail-workspace").classList.toggle("flex", isMail);
    document.getElementById("chat-workspace").classList.toggle("hidden", isMail);
    document.getElementById("chat-workspace").classList.toggle("flex", !isMail);

    updateNavStyles();

    if (!isMail) {
      renderChatLists();
    }
    refreshIcons();
  }

  // ==================== USER PROFILE & COLLEAGUES ====================
  function renderUserProfile() {
    applyAvatarElement(document.getElementById("user-avatar"), currentUser);
    document.getElementById("user-fullname").textContent = currentUser.full_name;
    document.getElementById("user-role").textContent = currentUser.role;
    document.getElementById("user-email").textContent = currentUser.internal_email;
    document.getElementById("user-admin-badge").classList.toggle("hidden", !currentUser.is_admin);
    document.getElementById("admin-nav-wrap").classList.toggle("hidden", !currentUser.is_admin);
  }

  async function loadColleagues() {
    state.colleagues = await api("/api/users/search?q=");
    if (state.mode === "chat") {
      renderChatLists();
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

    updateUnreadBadgesUI();
  }

  function updateNavStyles() {
    document.querySelectorAll(".folder-btn").forEach((btn) => {
      const active = state.mode === "mail" && btn.dataset.folder === state.folder;
      btn.classList.toggle("bg-white/[0.11]", active);
      btn.classList.toggle("text-white", active);
      btn.classList.toggle("border", active);
      btn.classList.toggle("border-white/[0.12]", active);
      btn.classList.toggle("text-[#a69f9a]", !active);
      btn.classList.toggle("hover:bg-white/[0.05]", !active);
      btn.classList.toggle("hover:text-white", !active);
    });

    const chatBtn = document.getElementById("nav-chat-btn");
    const chatActive = state.mode === "chat";
    chatBtn.classList.toggle("bg-white/[0.11]", chatActive);
    chatBtn.classList.toggle("text-white", chatActive);
    chatBtn.classList.toggle("border", chatActive);
    chatBtn.classList.toggle("border-white/[0.12]", chatActive);
    chatBtn.classList.toggle("text-[#a69f9a]", !chatActive);
    chatBtn.classList.toggle("hover:bg-white/[0.05]", !chatActive);
    chatBtn.classList.toggle("hover:text-white", !chatActive);

    document.querySelectorAll(".filter-chip").forEach((chip) => {
      const active = chip.dataset.filter === state.filter;
      chip.classList.toggle("bg-white", active);
      chip.classList.toggle("text-[#121214]", active);
      chip.classList.toggle("shadow-sm", active);
      chip.classList.toggle("bg-white/[0.055]", !active);
      chip.classList.toggle("text-[#b6b0ab]", !active);
      chip.classList.toggle("hover:bg-white/[0.1]", !active);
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
          <div class="w-11 h-11 mx-auto rounded-xl bg-white/[0.05] flex items-center justify-center text-stone-400">
            <i data-lucide="inbox" class="w-5 h-5"></i>
          </div>
          <div class="text-sm font-medium text-stone-200">No messages here</div>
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
        const avatarUser =
          state.folder === "sent" && email.recipient_users?.[0]
            ? email.recipient_users[0]
            : email.sender;

        return `
          <div
            data-email-id="${email.id}"
            class="email-row group relative px-4 py-3.5 cursor-pointer transition-all ${
              isSelected
                ? "bg-white/[0.09] border-l-2 border-l-[#d9e38c]"
                : "hover:bg-white/[0.045] border-l-2 border-l-transparent"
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
                    ? `<span class="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-orange-500 ring-2 ring-[#171618]"></span>`
                    : ""
                }
              </div>

              <div class="min-w-0 flex-1 space-y-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs truncate ${
                    !email.is_read ? "font-bold text-white" : "font-medium text-stone-200"
                  }">
                    ${escapeHtml(displayParty)}
                  </span>
                  <span class="text-[11px] font-mono text-stone-400 shrink-0">
                    ${escapeHtml(formatRelativeTime(email.created_at))}
                  </span>
                </div>

                <div class="text-[11px] font-mono text-stone-500 truncate">
                  ${escapeHtml(displayAddr)}
                </div>

                <div class="flex items-center gap-2">
                  <span class="text-xs truncate flex-1 ${
                    !email.is_read ? "font-semibold text-white" : "font-medium text-stone-300"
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
                  <p class="text-[11px] text-stone-400 truncate flex-1">
                    ${escapeHtml(email.snippet)}
                  </p>
                  <button
                    type="button"
                    data-row-star="${email.id}"
                    title="Star (protects from auto-delete)"
                    class="p-1 rounded hover:bg-white/10 transition-opacity ${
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
        return `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-mono bg-white/[0.08] text-[#e5e0dc]">${escapeHtml(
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

  // ==================== CHAT: ALL USERS + GROUPS ====================
  function updateChatFilterStyles() {
    document.querySelectorAll(".chat-filter-chip").forEach((chip) => {
      const active = chip.dataset.chatFilter === state.chat.filter;
      chip.classList.toggle("bg-white", active);
      chip.classList.toggle("text-[#121214]", active);
      chip.classList.toggle("bg-white/[0.055]", !active);
      chip.classList.toggle("text-[#b6b0ab]", !active);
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

  function renderChatLists() {
    updateChatFilterStyles();
    const term = state.chat.search.trim().toLowerCase();

    const usersSection = document.getElementById("chat-users-section");
    const groupsSection = document.getElementById("chat-groups-section");
    usersSection.classList.toggle("hidden", state.chat.filter === "groups");
    groupsSection.classList.toggle("hidden", state.chat.filter === "users");

    // 1. Render All Users (Middle Partition)
    const dirEl = document.getElementById("chat-colleagues-list");
    const people = state.colleagues.filter((u) => {
      if (u.id === currentUser.id) return false;
      if (!term) return true;
      return (
        u.full_name.toLowerCase().includes(term) ||
        u.internal_email.includes(term) ||
        u.role.toLowerCase().includes(term)
      );
    });
    document.getElementById("chat-users-count").textContent = people.length;

    if (people.length === 0) {
      dirEl.innerHTML = `<div class="text-xs text-stone-500 px-2 py-3">No other users registered yet. Invite teammates to register at /register or add them via Admin Controls.</div>`;
    } else {
      dirEl.innerHTML = people
        .map((u) => {
          const online = state.onlineUserIds.has(u.id);
          const dmRoom = findDirectRoomForUser(u.id);
          const isSelected = dmRoom && dmRoom.id === state.chat.selectedRoomId;
          const unread = dmRoom?.unread_count || 0;
          const subtitle = dmRoom?.last_message
            ? `${dmRoom.last_message.sender.id === currentUser.id ? "You: " : ""}${dmRoom.last_message.content}`
            : `${u.role} • ${u.internal_email}`;

          return `
            <button
              type="button"
              data-dm-user-id="${u.id}"
              class="w-full flex items-center gap-3 px-3 py-2.5 rounded-2xl transition-all text-left ${
                isSelected
                  ? "bg-white/[0.11] border border-white/[0.14]"
                  : "hover:bg-white/[0.05] border border-transparent"
              }"
            >
              <div class="relative shrink-0">
                <div class="w-9 h-9 rounded-full flex items-center justify-center text-xs font-display font-bold text-white overflow-hidden" style="background-color:${escapeHtml(
                  u.avatar_url ? "transparent" : u.avatar_color
                )}">${renderAvatarInner(u)}</div>
                <span class="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ${
                  online ? "bg-emerald-400" : "bg-stone-500"
                } ring-2 ring-[#171618]"></span>
              </div>
              <div class="min-w-0 flex-1">
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-semibold text-[#f7f5f3] truncate flex items-center gap-1.5">
                    <span>${escapeHtml(u.full_name)}</span>
                    ${
                      u.is_admin
                        ? `<span class="text-[9px] px-1.5 py-0.2 rounded-full bg-[#d9e38c]/20 text-[#d9e38c]">Admin</span>`
                        : ""
                    }
                  </span>
                  <span class="text-[10px] font-mono ${online ? "text-emerald-400" : "text-stone-500"} shrink-0">
                    ${online ? "Online" : "Offline"}
                  </span>
                </div>
                <div class="flex items-center justify-between gap-2 mt-0.5">
                  <p class="text-[11px] text-[#a69f9a] truncate flex-1">${escapeHtml(subtitle)}</p>
                  ${
                    unread > 0
                      ? `<span class="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-orange-500 text-white shrink-0">${unread}</span>`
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
        room.members.some((m) => m.internal_email.includes(term) || m.full_name.toLowerCase().includes(term))
      );
    });
    document.getElementById("chat-groups-count").textContent = groups.length;

    if (groups.length === 0) {
      listEl.innerHTML = `<div class="p-3 text-xs text-stone-500">No groups found. Click "+ Group" to start one.</div>`;
    } else {
      listEl.innerHTML = groups
        .map((room) => {
          const isSelected = room.id === state.chat.selectedRoomId;
          const preview = room.last_message
            ? `${room.last_message.sender.id === currentUser.id ? "You: " : `${room.last_message.sender.full_name}: `}${room.last_message.content}`
            : `${room.members.length} members`;

          return `
            <div
              data-room-id="${room.id}"
              class="chat-room-row px-3 py-2.5 rounded-2xl cursor-pointer transition-all ${
                isSelected
                  ? "bg-white/[0.11] border border-white/[0.14]"
                  : "hover:bg-white/[0.05] border border-transparent"
              }"
            >
              <div class="flex items-center gap-3">
                <div class="w-9 h-9 rounded-2xl bg-white/10 text-[#d9e38c] border border-white/10 flex items-center justify-center font-display font-bold text-xs shrink-0">#</div>
                <div class="min-w-0 flex-1">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-xs font-semibold text-[#f7f5f3] truncate">${escapeHtml(room.name)}</span>
                    <span class="text-[10px] font-mono text-stone-400 shrink-0">${escapeHtml(
                      formatRelativeTime(room.last_message?.created_at || room.updated_at)
                    )}</span>
                  </div>
                  <div class="flex items-center justify-between gap-2 mt-0.5">
                    <p class="text-[11px] text-[#a69f9a] truncate flex-1">${escapeHtml(preview)}</p>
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
  }

  function renderChatHeader(room) {
    const avatar = document.getElementById("chat-header-avatar");
    const partner = getDirectPartner(room);
    if (room.room_type === "group") {
      avatar.style.backgroundColor = "#2c292b";
      avatar.textContent = "#";
      document.getElementById("chat-header-title").textContent = room.name;
      document.getElementById("chat-header-subtitle").textContent =
        room.description || `${room.members.length} member${room.members.length === 1 ? "" : "s"}`;
      const onlineMembers = room.members.filter((m) => state.onlineUserIds.has(m.id)).length;
      document.getElementById("chat-header-status").textContent = `${onlineMembers} online`;
      document.getElementById("chat-header-status").className = "text-[11px] font-medium text-emerald-400";
    } else {
      applyAvatarElement(avatar, partner || currentUser);
      document.getElementById("chat-header-title").textContent = room.name;
      document.getElementById("chat-header-subtitle").textContent = partner?.internal_email || "";
      const isOnline = partner ? state.onlineUserIds.has(partner.id) : false;
      document.getElementById("chat-header-status").textContent = isOnline ? "Online" : "Offline";
      document.getElementById("chat-header-status").className = isOnline
        ? "text-[11px] font-medium text-emerald-400"
        : "text-[11px] font-medium text-stone-400";
    }

    const isGroup = room.room_type === "group";
    document.getElementById("btn-group-members").classList.toggle("hidden", !isGroup);
    document.getElementById("btn-leave-group").classList.toggle("hidden", !isGroup);

    const savedBtn = document.getElementById("btn-chat-saved-filter");
    savedBtn.classList.toggle("bg-amber-500/20", state.chat.savedOnly);
    savedBtn.classList.toggle("border-amber-400/40", state.chat.savedOnly);
    savedBtn.classList.toggle("text-amber-300", state.chat.savedOnly);
  }

  async function selectChatRoom(roomId) {
    state.chat.selectedRoomId = roomId;
    state.chat.savedOnly = false;
    renderChatLists();

    if (window.innerWidth < 1024) {
      document.getElementById("chat-list-pane").classList.add("hidden");
      document.getElementById("chat-thread-pane").classList.remove("hidden");
      document.getElementById("chat-thread-pane").classList.add("flex");
    }

    const room = state.chat.rooms.find((r) => r.id === roomId);
    if (room) {
      room.unread_count = 0;
      renderChatHeader(room);
      renderChatLists();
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
    const items = state.chat.savedOnly
      ? state.chat.messages.filter((m) => m.is_saved)
      : state.chat.messages;

    if (items.length === 0) {
      feed.innerHTML = `
        <div class="h-full flex flex-col items-center justify-center text-center text-xs text-stone-400 py-12">
          ${state.chat.savedOnly ? "No saved/starred messages in this chat yet." : "No messages yet. Say hello to start the conversation!"}
        </div>
      `;
      return;
    }

    feed.innerHTML = items
      .map((msg) => {
        const isOwn = msg.sender.id === currentUser.id;
        return `
          <div class="group flex items-start gap-2.5 ${isOwn ? "flex-row-reverse" : ""} animate-fade-slide">
            <div class="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-display font-bold text-white shrink-0 mt-0.5 overflow-hidden" style="background-color:${escapeHtml(
              msg.sender.avatar_url ? "transparent" : msg.sender.avatar_color
            )}">${renderAvatarInner(msg.sender)}</div>
            <div class="max-w-[78%] sm:max-w-[70%] space-y-1 ${isOwn ? "items-end text-right" : ""}">
              <div class="flex items-center gap-2 text-[11px] ${isOwn ? "justify-end" : ""}">
                <span class="font-semibold text-[#f7f5f3]">${escapeHtml(
                  isOwn ? "You" : msg.sender.full_name
                )}</span>
                ${
                  msg.sender.is_admin
                    ? `<span class="text-[9px] px-1.5 py-0.2 rounded-full bg-[#d9e38c]/20 text-[#d9e38c]">Admin</span>`
                    : ""
                }
                <span class="font-mono text-[10px] text-stone-400">${escapeHtml(
                  formatRelativeTime(msg.created_at)
                )}</span>
                ${
                  msg.is_saved
                    ? `<span class="text-[10px] text-amber-400 flex items-center gap-0.5" title="Protected from auto-delete"><i data-lucide="star" class="w-3 h-3 fill-amber-400"></i>Saved</span>`
                    : ""
                }
              </div>

              <div class="flex items-center gap-1.5 ${isOwn ? "flex-row-reverse" : ""}">
                <div class="inline-block text-left px-3.5 py-2.5 rounded-2xl text-[13px] leading-relaxed whitespace-pre-wrap break-words ${
                  isOwn
                    ? "bg-white text-[#121214] rounded-tr-sm shadow-sm"
                    : "bento-card text-[#f7f5f3] rounded-tl-sm"
                }">${linkifyText(msg.content)}</div>

                <div class="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                  <button
                    type="button"
                    data-save-msg="${msg.id}"
                    title="${msg.is_saved ? "Unstar message" : "Star / Save (protected from auto-delete)"}"
                    class="p-1.5 rounded-full hover:bg-white/10 ${msg.is_saved ? "text-amber-400" : "text-stone-400"}"
                  >
                    <i data-lucide="star" class="w-3.5 h-3.5 ${msg.is_saved ? "fill-amber-400" : ""}"></i>
                  </button>
                  <button
                    type="button"
                    data-del-msg="${msg.id}"
                    title="Delete message"
                    class="p-1.5 rounded-full hover:bg-rose-500/15 text-stone-400 hover:text-rose-400"
                  >
                    <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                  </button>
                </div>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    refreshIcons();
    feed.scrollTop = feed.scrollHeight;

    feed.querySelectorAll("[data-save-msg]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const mid = Number(btn.dataset.saveMsg);
        const res = await api(`/api/chat/messages/${mid}/save`, { method: "POST" });
        const target = state.chat.messages.find((m) => m.id === mid);
        if (target) target.is_saved = res.is_saved;
        renderChatMessages();
        showToast(res.is_saved ? "Message saved (protected from auto-delete)" : "Removed from saved");
      });
    });

    feed.querySelectorAll("[data-del-msg]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const mid = Number(btn.dataset.delMsg);
        await api(`/api/chat/messages/${mid}`, { method: "DELETE" });
        state.chat.messages = state.chat.messages.filter((m) => m.id !== mid);
        renderChatMessages();
        loadChatRooms();
        showToast("Message deleted");
      });
    });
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
        document.getElementById("online-count-pill").textContent = `${Math.max(1, state.onlineUserIds.size)} online`;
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
    // Never stay stuck showing "Connecting..." — if WS takes >2.5s or fails, fallback polling keeps sync live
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
      state.ws.connected = true;
      state.ws.reconnectDelay = 1500;
      stopFallbackPolling();
      updateSyncIndicator("Live Sync");

      clearInterval(state.ws.pingInterval);
      state.ws.pingInterval = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 25000);

      syncStateViaHttp();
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
        document.getElementById("online-count-pill").textContent = `${Math.max(1, state.onlineUserIds.size)} online`;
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
        if (
          state.mode === "mail" &&
          (state.folder === "inbox" || (state.folder === "daily_reports" && email.category !== "general"))
        ) {
          if (!state.emails.some((e) => e.id === email.id)) {
            state.emails.unshift(email);
            document.getElementById("folder-subtitle-count").textContent = state.emails.length;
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
      } else if (data.type === "chat_message_deleted") {
        if (state.chat.selectedRoomId === data.room_id) {
          state.chat.messages = state.chat.messages.filter((m) => m.id !== data.message_id);
          renderChatMessages();
        }
        loadChatRooms();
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
          state.chat.selectedRoomId = null;
          document.getElementById("chat-empty").classList.remove("hidden");
          document.getElementById("chat-active").classList.add("hidden");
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
      <span class="inline-flex items-center gap-1.5 pl-2.5 pr-1 py-0.5 rounded-full text-xs bg-white/10 text-[#d9e38c] border border-white/15">
        <span class="font-medium">${escapeHtml(u.full_name || u.internal_email)}</span>
        <span class="font-mono text-[10px] opacity-75">&lt;${escapeHtml(u.internal_email)}&gt;</span>
        <button type="button" data-remove-chip="${field}:${idx}" class="p-0.5 rounded-full hover:bg-white/10">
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
            idx === activeIdx ? "bg-white/10 text-white" : "hover:bg-white/[0.06] text-[#d6d1cd]"
          }"
        >
          <span class="w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold text-white shrink-0 overflow-hidden" style="background-color:${escapeHtml(
            u.avatar_url ? "transparent" : u.avatar_color
          )}">${renderAvatarInner(u)}</span>
          <span class="min-w-0 flex-1">
            <span class="block text-xs font-semibold truncate">${escapeHtml(u.full_name)} <span class="font-normal text-stone-400">(${escapeHtml(
            u.role
          )})</span></span>
            <span class="block text-[11px] font-mono text-[#d9e38c] truncate">${escapeHtml(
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
        <label class="flex items-center gap-2.5 px-3 py-2 rounded-2xl border border-white/[0.08] hover:bg-white/[0.05] cursor-pointer">
          <input type="checkbox" value="${u.id}" class="group-member-cb w-4 h-4 rounded" />
          <span class="w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0 overflow-hidden" style="background-color:${escapeHtml(
            u.avatar_url ? "transparent" : u.avatar_color
          )}">${renderAvatarInner(u)}</span>
          <span class="min-w-0 flex-1">
            <span class="block text-xs font-semibold text-[#f7f5f3] truncate">${escapeHtml(u.full_name)}</span>
            <span class="block text-[10px] font-mono text-[#a69f9a] truncate">${escapeHtml(u.internal_email)}</span>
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
          <span class="w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold text-white shrink-0 overflow-hidden" style="background-color:${escapeHtml(
            m.avatar_url ? "transparent" : m.avatar_color
          )}">${renderAvatarInner(m)}</span>
          <div class="min-w-0">
            <div class="text-xs font-semibold text-[#f7f5f3] truncate">${escapeHtml(m.full_name)}</div>
            <div class="text-[10px] font-mono text-stone-400 truncate">${escapeHtml(m.internal_email)}</div>
          </div>
        </div>
        ${
          m.id !== currentUser.id
            ? `<button type="button" data-remove-member="${m.id}" class="text-[11px] px-2.5 py-1 rounded-full border border-rose-500/30 text-rose-400 hover:bg-rose-500/10">Remove</button>`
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
        <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-2xl border border-white/[0.08]">
          <div class="min-w-0">
            <div class="text-xs font-semibold text-[#f7f5f3] truncate">${escapeHtml(u.full_name)}</div>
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
      <div class="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl bento-card">
        <div class="flex items-center gap-2.5 min-w-0 flex-1">
          <div class="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-bold text-white shrink-0 overflow-hidden" style="background-color:${escapeHtml(
            u.avatar_url ? "transparent" : u.avatar_color
          )}">${renderAvatarInner(u)}</div>
          <div class="min-w-0">
            <div class="text-xs font-semibold text-[#f7f5f3] flex items-center gap-1.5 truncate">
              <span>${escapeHtml(u.full_name)}</span>
              <span class="text-[10px] px-2 py-0.2 rounded-full ${
                u.is_admin
                  ? "bg-[#d9e38c]/20 text-[#d9e38c] font-bold"
                  : "bg-white/10 text-[#a69f9a]"
              }">${u.is_admin ? "Admin" : "User"}</span>
            </div>
            <div class="text-[11px] font-mono text-[#9c9590] truncate">${escapeHtml(u.internal_email)} &middot; ${escapeHtml(
          u.role
        )}</div>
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
                      ? "border-amber-500/30 text-amber-300 hover:bg-amber-500/10"
                      : "border-white/15 text-[#d9e38c] hover:bg-white/10"
                  }"
                >
                  ${u.is_admin ? "Make User" : "Make Admin"}
                </button>
                <button
                  type="button"
                  data-remove-user="${u.id}"
                  data-user-name="${escapeHtml(u.full_name)}"
                  class="px-3 py-1.5 rounded-full text-[11px] font-semibold border border-rose-500/35 text-rose-400 hover:bg-rose-500/15 transition-colors"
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

  // ==================== PROFILE IMAGE RESIZER ====================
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

    // Chat nav button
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

    // Mail folder clicks -> switch to Mail mode & load folder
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
        alertEl.className = "px-3 py-2 rounded-xl text-xs font-medium border bg-emerald-500/10 text-emerald-400 border-emerald-500/30";
        alertEl.textContent = "Account created successfully.";
        await Promise.all([refreshAdminUsersList(), loadColleagues()]);
      } catch (err) {
        alertEl.className = "px-3 py-2 rounded-xl text-xs font-medium border bg-rose-500/10 text-rose-400 border-rose-500/30";
        alertEl.textContent = err.message;
      }
    });

    // Compose triggers
    document.getElementById("btn-compose").addEventListener("click", () => openCompose());
    document.getElementById("mobile-compose-btn").addEventListener("click", () => openCompose());
    document.getElementById("quick-morning-btn").addEventListener("click", () => openCompose({ template: "morning" }));
    document.getElementById("quick-eod-btn").addEventListener("click", () => openCompose({ template: "eod" }));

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

    // Settings Modal (Retention + Password + Logout)
    const settingsModal = document.getElementById("settings-modal");
    const cpAlert = document.getElementById("cp-alert");
    const cpForm = document.getElementById("change-password-form");
    const retAlert = document.getElementById("retention-alert");

    document.getElementById("btn-settings-modal").addEventListener("click", () => {
      cpAlert.classList.add("hidden");
      retAlert.classList.add("hidden");
      cpForm.reset();
      document.getElementById("ret-mail").value = currentUser.mail_retention_days ? String(currentUser.mail_retention_days) : "never";
      document.getElementById("ret-chat").value = currentUser.chat_retention_days ? String(currentUser.chat_retention_days) : "never";
      settingsModal.classList.remove("hidden");
      refreshIcons();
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
        retAlert.className = "px-3 py-2 rounded-xl text-xs font-medium border bg-emerald-500/10 text-emerald-400 border-emerald-500/30";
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
        "text-emerald-400",
        "border-emerald-500/30"
      );
      if (type === "success") {
        cpAlert.classList.add("bg-emerald-500/10", "text-emerald-400", "border-emerald-500/30");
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

    // Profile Modal (Avatar Upload, Name, Role)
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
        else if (!document.getElementById("group-modal").classList.contains("hidden"))
          document.getElementById("group-modal").classList.add("hidden");
        else if (!document.getElementById("members-modal").classList.contains("hidden"))
          document.getElementById("members-modal").classList.add("hidden");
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

  // Boot
  renderUserProfile();
  setMode("chat");
  setupAutocomplete("to");
  setupAutocomplete("cc");
  setupEditorToolbar();
  bindEvents();
  refreshIcons();
  connectWebSocket();

  Promise.all([loadStats(), loadEmails(false), loadChatRooms(), loadColleagues()]).then(() => {
    if (state.chat.rooms.length > 0 && window.innerWidth >= 1024) {
      selectChatRoom(state.chat.rooms[0].id);
    }
  });
})();
