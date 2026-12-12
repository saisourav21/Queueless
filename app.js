// Queueless — Interactive Mobile Web App Logic

(function () {
  const DATA = window.QUEUELESS_DATA;

  const PREFS_KEY = "queueless_ui_prefs_v1";
  const INTEGRATIONS_KEY = "queueless_integrations_v1";
  const systemReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const state = {
    lang: "en",
    fontScale: 1,
    highContrast: false,
    reduceMotion: systemReducedMotion,
    compactUi: false,
    wideLayout: false,
    theme: "slate",
    activeTab: "home",
    activeProfileId: "p_self",
    profileExpanded: false,
    vaultFilter: "all",
    selectedSymptomId: null,
    hospitalFilter: "all",
    hospitalQuery: "",
    qrSecondsRemaining: 900, // 15:00 tokenized QR countdown
    qrTimerInterval: null,
    authConfig: {
      phoneEmailClientId: "",
      phoneEmailConfigured: false
    },
    authUser: null,
    phonePurpose: "login",
    integrationsByProfile: {},
    demoSelectedTypes: ["aadhaar", "ration", "bpl"],
    demoDocConsent: false,
    demoSampleDocuments: [],
    schemeResearchConsent: false,
    schemeResearch: { status: "idle", message: "", data: null, retryUntil: 0 },
    schemesTab: "research"
  };

  const DEMO_DOC_OPTIONS = [
    ["aadhaar", "Aadhaar card", "आधार कार्ड"],
    ["pan", "PAN card", "पैन कार्ड"],
    ["ration", "Ration card", "राशन कार्ड"],
    ["bpl", "BPL / income proof", "BPL / आय प्रमाण"],
    ["disability", "Disability certificate", "दिव्यांगता प्रमाण पत्र"],
    ["voter", "Other identity card", "अन्य पहचान पत्र"]
  ];

  function renderDemoDocCardsMarkup(docs, hi) {
    if (!Array.isArray(docs) || !docs.length) return "";
    return `
      <p class="muted" style="margin:6px 0 0">${hi ? "ये केवल काल्पनिक नमूने हैं। DigiLocker से कोई दस्तावेज़ नहीं लिया गया।" : "Fictional samples only. No documents were fetched from DigiLocker."}</p>
      ${docs.map(doc => `
        <div class="demo-doc-card">
          <strong>${escapeHtml(doc.title)} · ${hi ? "नमूना" : "Sample"}</strong>
          ${Object.entries(doc.parsedJson).map(([key, value]) => `<div><span>${escapeHtml(key.replaceAll("_", " "))}</span><span>${escapeHtml(value)}</span></div>`).join("")}
        </div>`).join("")}
    `;
  }

  function renderSchemeResearchMarkup(research, hi) {
    if (!research || research.status === "idle") return "";
    if (research.status === "loading") {
      return `<p class="muted" style="margin:8px 0 0">${hi ? "आधिकारिक स्रोत खोजे जा रहे हैं…" : "Researching official sources…"}</p>`;
    }
    if (research.status === "error") {
      return `<p class="scheme-research-error" role="alert">${escapeHtml(research.message)}</p>`;
    }
    const data = research.data;
    if (!data) return "";
    return `
      <div class="scheme-research-output">
        <p class="scheme-research-summary">${escapeHtml(data.summary)}</p>
        ${data.results.length ? data.results.map(item => {
          const isPossible = item.status === "Possible match — verify";
          return `
            <div class="scheme-suggestion-card">
              <div class="scheme-suggestion-head">
                <strong>${escapeHtml(item.title)}</strong>
                <span class="badge ${isPossible ? "badge-green" : "badge-amber"}">${escapeHtml(item.status)}</span>
              </div>
              <p class="scheme-suggestion-why">${escapeHtml(item.why)}</p>
              ${Array.isArray(item.requirements) && item.requirements.length ? `
                <ul class="scheme-suggestion-reqs">${item.requirements.map(req => `<li>${escapeHtml(req)}</li>`).join("")}</ul>` : ""}
              <p class="scheme-suggestion-gaps"><strong>${hi ? "जाँच बाकी" : "Still to check"}:</strong> ${escapeHtml((item.gaps && item.gaps.length ? item.gaps.join("; ") : "") || (hi ? "आधिकारिक पुष्टि" : "Official confirmation"))}</p>
              <div class="scheme-suggestion-sources">
                ${item.sources.map(source => `<a href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(source.title)} ↗</a>`).join("")}
              </div>
            </div>`;
        }).join("") : `<p class="muted">${hi ? "आधिकारिक स्रोतों से कोई मिलान सत्यापित नहीं हुआ।" : "No match was verified from official sources."}</p>`}
        <p class="muted" style="margin:10px 0 0;font-size:0.84rem">${escapeHtml(data.notice)}</p>
      </div>`;
  }

  async function runSchemeResearchFlow({ selectedTypes, documents, consent, button, outputEl, hi, onDocumentsReady }) {
    if (!consent) {
      const msg = hi ? "पहले Gemini शेयरिंग की अनुमति दें।" : "Approve Gemini sharing first.";
      state.schemeResearch = { status: "error", message: msg, data: null, retryUntil: 0 };
      outputEl.innerHTML = renderSchemeResearchMarkup(state.schemeResearch, hi);
      return;
    }

    const types = Array.isArray(selectedTypes) ? selectedTypes : [];
    let activeDocs = Array.isArray(documents) && documents.length ? documents : null;
    if (!activeDocs && !types.length) {
      const msg = hi ? "कम से कम एक नमूना दस्तावेज़ श्रेणी चुनें।" : "Select at least one sample document category.";
      state.schemeResearch = { status: "error", message: msg, data: null, retryUntil: 0 };
      outputEl.innerHTML = renderSchemeResearchMarkup(state.schemeResearch, hi);
      return;
    }

    let rateLimited = false;
    button.disabled = true;
    state.schemeResearch = { status: "loading", message: "", data: null, retryUntil: 0 };
    outputEl.innerHTML = renderSchemeResearchMarkup(state.schemeResearch, hi);

    try {
      if (!activeDocs) {
        const docRes = await fetch("/api/demo/documents", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ selected: types, consent: true })
        });
        const docPayload = await docRes.json();
        if (!docRes.ok) throw new Error(docPayload.error || "Could not create sample documents.");
        activeDocs = docPayload.documents;
        state.demoSampleDocuments = activeDocs;
        if (onDocumentsReady) onDocumentsReady(activeDocs);
      }

      const profile = Object.assign({}, ...activeDocs.map(doc => doc.parsedJson));
      const response = await fetch("/api/schemes/research", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profile, consent: true })
      });
      const research = await response.json();
      if (response.status === 429) {
        rateLimited = true;
        const waitSeconds = Math.max(1, Math.min(86400, Number(research.retryAfterSeconds) || 60));
        const msg = hi
          ? `Gemini की सीमा पूरी हो गई है। लगभग ${waitSeconds} सेकंड बाद फिर कोशिश करें।`
          : `Gemini's rate limit was reached. Try again in about ${waitSeconds} seconds.`;
        state.schemeResearch = { status: "error", message: msg, data: null, retryUntil: Date.now() + waitSeconds * 1000 };
        outputEl.innerHTML = renderSchemeResearchMarkup(state.schemeResearch, hi);
        button.disabled = true;
        setTimeout(() => { if (button.isConnected) button.disabled = false; }, waitSeconds * 1000);
        return;
      }
      if (!response.ok) throw new Error(research.error || "Research failed.");
      state.schemeResearch = { status: "done", message: "", data: research, retryUntil: 0 };
      outputEl.innerHTML = renderSchemeResearchMarkup(state.schemeResearch, hi);
    } catch (error) {
      state.schemeResearch = { status: "error", message: error.message, data: null, retryUntil: 0 };
      outputEl.innerHTML = renderSchemeResearchMarkup(state.schemeResearch, hi);
    } finally {
      if (!rateLimited) button.disabled = false;
    }
  }

  function isSupabaseSyncEnabled() {
    return Boolean(state.authConfig && state.authConfig.supabase && state.authConfig.supabase.configured && state.authUser);
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || "");
        const comma = result.indexOf(",");
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(new Error("Could not read file."));
      reader.readAsDataURL(file);
    });
  }

  function syncIntegrationToSupabase(provider, payload) {
    if (!isSupabaseSyncEnabled()) return;
    apiRequest("/api/integrations", {
      method: "POST",
      body: JSON.stringify({ provider, ...payload })
    }).catch(() => {});
  }

  async function hydrateFromSupabase() {
    if (!isSupabaseSyncEnabled()) return;
    try {
      const [vaultData, intData] = await Promise.all([
        apiRequest("/api/vault").catch(() => null),
        apiRequest("/api/integrations").catch(() => null)
      ]);

      if (vaultData && vaultData.supabase && Array.isArray(vaultData.records)) {
        const existingIds = new Set(DATA.vaultRecords.map((r) => r.id));
        for (const row of vaultData.records.slice().reverse()) {
          if (existingIds.has(row.id)) continue;
          const kb = Math.max(1, Math.round((Number(row.byte_size) || 1024) / 1024));
          DATA.vaultRecords.unshift({
            id: row.id,
            profileId: "p_self",
            category: String(row.doc_type || "report").toLowerCase(),
            title: (row.metadata && row.metadata.title) || String(row.original_filename || "Health Record").replace(/\.[^.]+$/, ""),
            issuer: row.input_method === "camera" ? "Uploaded via Camera" : "Uploaded via Photos",
            date: String(row.received_at || "").slice(0, 10) || new Date().toISOString().slice(0, 10),
            encrypted: true,
            previews: row.url ? [{ name: row.original_filename || "Document", type: row.mime_type || "application/pdf", url: row.url }] : [],
            defaultOpen: false,
            structured: {
              "Pages / Files": String(row.page_count || 1),
              "Total Size": `${kb} KB`
            },
            expiryWarning: false
          });
        }
      }

      if (intData && intData.supabase && Array.isArray(intData.connections)) {
        for (const conn of intData.connections) {
          const connected = conn.status === "connected";
          if (conn.provider === "digilocker_official" || conn.provider === "digilocker_demo") {
            setProfileIntegration("p_self", "digilocker", {
              connected,
              handle: conn.provider_subject || "",
              linkedAt: conn.connected_at || null
            });
          } else if (conn.provider === "abdm") {
            setProfileIntegration("p_self", "abha", {
              connected,
              abhaId: conn.provider_subject || "",
              abhaAddress: (conn.metadata && conn.metadata.abhaAddress) || "",
              linkedAt: conn.connected_at || null
            });
          }
        }
      }

      if (state.activeTab === "home" || state.activeTab === "vault") {
        render(false);
      }
    } catch (_) {}
  }

  function loadIntegrations() {
    try {
      const saved = JSON.parse(localStorage.getItem(INTEGRATIONS_KEY) || "null");
      if (saved && typeof saved === "object") {
        state.integrationsByProfile = saved;
      }
    } catch (_) {}
  }

  function saveIntegrations() {
    try {
      localStorage.setItem(INTEGRATIONS_KEY, JSON.stringify(state.integrationsByProfile));
    } catch (_) {}
  }

  function getProfileIntegrations(profileId) {
    const entry = state.integrationsByProfile[profileId];
    return {
      digilocker: (entry && entry.digilocker) || { connected: false, handle: "", linkedAt: null },
      abha: (entry && entry.abha) || { connected: false, abhaId: "", abhaAddress: "", linkedAt: null }
    };
  }

  function setProfileIntegration(profileId, kind, value) {
    const current = getProfileIntegrations(profileId);
    state.integrationsByProfile[profileId] = {
      ...current,
      [kind]: value
    };
    saveIntegrations();
  }

  function loadPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || "null");
      if (!saved || typeof saved !== "object") return;
      if (saved.lang === "en" || saved.lang === "hi") state.lang = saved.lang;
      if (typeof saved.fontScale === "number") {
        state.fontScale = Math.min(1.25, Math.max(0.88, +saved.fontScale.toFixed(2)));
      }
      if (typeof saved.highContrast === "boolean") state.highContrast = saved.highContrast;
      if (typeof saved.reduceMotion === "boolean") state.reduceMotion = saved.reduceMotion;
      if (typeof saved.compactUi === "boolean") state.compactUi = saved.compactUi;
      if (typeof saved.wideLayout === "boolean") state.wideLayout = saved.wideLayout;
      if (["slate", "blue"].includes(saved.theme)) state.theme = saved.theme;
    } catch (_) {}
  }

  function savePrefs() {
    try {
      localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({
          lang: state.lang,
          fontScale: state.fontScale,
          highContrast: state.highContrast,
          reduceMotion: state.reduceMotion,
          compactUi: state.compactUi,
          wideLayout: state.wideLayout,
          theme: state.theme
        })
      );
    } catch (_) {}
  }

  function applyAppearance() {
    document.documentElement.style.setProperty("--font-scale", state.fontScale);
    document.body.classList.toggle("high-contrast", state.highContrast);
    document.body.classList.toggle("reduce-motion", state.reduceMotion);
    document.body.classList.toggle("compact-ui", state.compactUi);
    if (state.theme === "slate") delete document.body.dataset.theme;
    else document.body.dataset.theme = state.theme;

    const shell = document.getElementById("phone-shell");
    shell.classList.toggle("expanded", state.wideLayout);
  }

  // DOM Elements
  const mainEl = document.getElementById("main-content");
  const modalOverlay = document.getElementById("modal-overlay");
  const modalTitle = document.getElementById("modal-title");
  const modalBody = document.getElementById("modal-body");
  const switcherModal = document.getElementById("profile-switcher-modal");
  const switcherBody = document.getElementById("switcher-body");
  const profilePillBtn = document.getElementById("active-profile-btn");
  const profileDrawer = document.getElementById("profile-drawer");
  const profileDrawerInner = document.getElementById("profile-drawer-inner");
  const toastEl = document.getElementById("toast");

  function t(key) {
    return (DATA.i18n[state.lang] && DATA.i18n[state.lang][key]) || DATA.i18n.en[key] || key;
  }

  function getActiveProfile() {
    return DATA.profiles.find((p) => p.id === state.activeProfileId) || DATA.profiles[0];
  }

  function getProfileById(id) {
    return DATA.profiles.find((p) => p.id === id);
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => toastEl.classList.remove("show"), 2800);
  }

  function openModal(title, htmlContent) {
    if (typeof state.onModalClose === "function") {
      try { state.onModalClose(); } catch (_) {}
      state.onModalClose = null;
    }
    modalTitle.textContent = title;
    modalBody.innerHTML = htmlContent;
    modalOverlay.classList.add("open");
    state.lastFocus = document.activeElement;
    setTimeout(() => document.getElementById("modal-close-btn").focus({ preventScroll: true }), 60);
  }

  function closeModal() {
    if (typeof state.onModalClose === "function") {
      try { state.onModalClose(); } catch (_) {}
      state.onModalClose = null;
    }
    modalOverlay.classList.remove("open");
    if (state.lastFocus && state.lastFocus.focus) state.lastFocus.focus({ preventScroll: true });
    if (state.qrTimerInterval) {
      clearInterval(state.qrTimerInterval);
      state.qrTimerInterval = null;
    }
  }

  // Deterministic SVG QR Matrix Generator (renders crisp scannable-style QR SVG)
  function generateQrSvg(seedText, size = 168) {
    const cells = 21;
    let hash = 2166136261;
    for (let i = 0; i < seedText.length; i++) {
      hash ^= seedText.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }

    const isFinder = (r, c) =>
      (r < 7 && c < 7) ||
      (r < 7 && c >= cells - 7) ||
      (r >= cells - 7 && c < 7);

    const finderCell = (r, c) => {
      const lr = r < 7 ? r : r - (cells - 7);
      const lc = c < 7 ? c : c - (cells - 7);
      if (lr === 0 || lr === 6 || lc === 0 || lc === 6) return true;
      if (lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4) return true;
      return false;
    };

    const rects = [];
    const cellSize = size / cells;
    for (let r = 0; r < cells; r++) {
      for (let c = 0; c < cells; c++) {
        let filled = false;
        if (isFinder(r, c)) {
          filled = finderCell(r, c);
        } else {
          hash ^= (r * 31 + c * 17 + 7);
          hash = Math.imul(hash, 16777619);
          filled = ((hash >>> 0) % 10) < 5;
        }
        if (filled) {
          rects.push(
            `<rect x="${(c * cellSize).toFixed(2)}" y="${(r * cellSize).toFixed(2)}" width="${cellSize.toFixed(2)}" height="${cellSize.toFixed(2)}" fill="#364b48"/>`
          );
        }
      }
    }
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="One-time tokenized check-in QR code" style="background:#fff;padding:6px;border-radius:10px;border:1px solid #e4e1da">${rects.join("")}</svg>`;
  }

  // Evaluate Automated Government Scheme Matches dynamically from Profile + Structured Vault Data
  function evaluateSchemesForProfile(profile) {
    const profileRecords = DATA.vaultRecords.filter((r) => r.profileId === profile.id);
    const udidRec = profileRecords.find((r) => r.category === "disability");
    const disabilityPct = udidRec ? parseInt(udidRec.structured["Disability Percentage"], 10) : 0;

    const results = [];

    // 1. Ayushman Vay Vandana (70+ Senior Citizens)
    if (profile.age >= 70) {
      results.push({
        id: "sch_vay_vandana",
        name: "Ayushman Vay Vandana (70+ Senior Cover)",
        benefit: "₹5,00,000 / year free hospitalization regardless of income",
        status: "Age-based match — verify",
        badgeClass: "badge-blue",
        reason: `Age ${profile.age} meets the 70+ rule. Confirm identity and complete PM-JAY enrolment.`,
        docs: [
          { label: "Aadhaar / ABHA ID", inVault: true },
          { label: "Age Proof (70+ Years)", inVault: true }
        ]
      });
    }

    // 2. UDID & Disability Benefits (ADIP / Pension / Concessions)
    if (udidRec && disabilityPct >= 40) {
      results.push({
        id: "sch_udid",
        name: "UDID Disability Pension & ADIP Assistive Aid",
        benefit: "Monthly state pension + subsidized mobility/assistive devices & hospital priority",
        status: udidRec.expiryWarning ? "Eligible — Renew UDID Soon" : "Eligible",
        badgeClass: udidRec.expiryWarning ? "badge-amber" : "badge-green",
        reason: `Auto-matched from structured Vault UDID: ${udidRec.structured["Disability Percentage"]} ${udidRec.structured["Disability Type"]} (≥ 40% threshold).`,
        docs: [
          { label: `UDID Card (${udidRec.structured["UDID Number"]})`, inVault: true },
          { label: "Income / Bank Passbook Link", inVault: false }
        ]
      });
    }

    // 3. U-WIN & RBSK Child Health
    if (profile.age < 18) {
      results.push({
        id: "sch_rbsk",
        name: "RBSK Child Screening & U-WIN Immunization",
        benefit: "Free routine vaccines & 30-condition early childhood screening at govt hospitals",
        status: "Eligible",
        badgeClass: "badge-green",
        reason: `Auto-matched: Dependent minor (${profile.age} yrs) with U-WIN record in Vault.`,
        docs: [
          { label: "U-WIN Immunization Record", inVault: profileRecords.some((r) => r.title.includes("U-WIN")) },
          { label: "Guardian ABHA ID", inVault: true }
        ]
      });
    }

    // 4. Ayushman Bharat PM-JAY
    const pmjayEligible = profile.age >= 70;
    results.push({
      id: "sch_pmjay",
      name: "Ayushman Bharat PM-JAY",
      benefit: "Up to ₹5,00,000 cashless secondary & tertiary care per family/year",
      status: pmjayEligible ? "Age-based match — verify" : "Check SECC / State Ration List",
      badgeClass: pmjayEligible ? "badge-green" : "badge-blue",
      reason: pmjayEligible
        ? "Age 70+ meets the national senior citizen rule. Complete PM-JAY identity and enrolment checks."
        : "Check the family’s PM-JAY or state beneficiary record. Income or pension status alone cannot confirm coverage.",
      docs: [
        { label: "ABHA ID (" + profile.abhaId + ")", inVault: true },
        { label: "Ration Card / SECC Family ID", inVault: false }
      ]
    });

    return results;
  }

  function updateHeaderProfile() {
    const p = getActiveProfile();
    document.getElementById("header-avatar").textContent = p.initials;
    document.getElementById("header-profile-name").textContent = p.name;
    document.getElementById("header-profile-rel").textContent = p.relation;
  }

  function applyStaticTranslations() {
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll("[data-header-lang]").forEach((btn) => {
      const isCurrent = btn.dataset.headerLang === state.lang;
      btn.classList.toggle("active", isCurrent);
      btn.setAttribute("aria-pressed", String(isCurrent));
    });
  }

  // ---------------- VIEW RENDERERS ----------------

  function pageHeading(title, subtitle, action = "") {
    return `<div class="page-heading">
      <div><h1 class="page-title">${escapeHtml(title)}</h1>
      <p class="page-subtitle">${escapeHtml(subtitle)}</p></div>
      ${action}
    </div>`;
  }

  function renderHome() {
    const p = getActiveProfile();
    const upcoming = DATA.appointments.find(a => a.profileId === p.id && !a.checkedIn)
      || DATA.appointments.find(a => !a.checkedIn);
    const hi = state.lang === "hi";
    const today = new Date().toLocaleDateString(hi ? "hi-IN" : "en-IN", {
      weekday: "long", day: "numeric", month: "long"
    });
    const integrations = getProfileIntegrations(p.id);
    const abhaConnected = Boolean(integrations.abha.connected);
    const actions = [
      ["vault", t("vault_action"), t("vault_desc")],
      ["insurance", t("nav_insurance"), hi ? "दावा दर्ज करें या स्थिति देखें" : "File or track a claim"],
      ["schemes", t("schemes_action"), t("schemes_desc")]
    ];
    return `
      ${pageHeading((hi ? "नमस्ते, " : "Namaste, ") + p.name, today)}
      <section class="visit-panel">
        ${upcoming ? `
          <div class="visit-label"><span class="visit-dot"></span>${t("upcoming_visit")}</div>
          <h2>${escapeHtml(upcoming.hospitalName)}</h2>
          <p>${escapeHtml(getProfileById(upcoming.profileId).name)} · ${escapeHtml(upcoming.specialty)}</p>
          <div class="visit-time">${escapeHtml(upcoming.dateLabel)} <strong>${escapeHtml(upcoming.slot)}</strong></div>
          <div class="visit-actions">
            <button class="btn btn-white" data-open-qr="${upcoming.id}">
              <span class="qr-symbol" aria-hidden="true"></span>${t("show_qr")}
            </button>
            <button class="btn btn-ghost-white" data-goto="book">+ ${hi ? "नई बुकिंग" : "Book another visit"}</button>
          </div>` : `
          <h2>${hi ? "अगली विज़िट बुक करें" : "Plan your next visit"}</h2>
          <p>${t("book_desc")}</p>
          <button class="btn btn-white" data-goto="book">+ ${t("book_visit")}</button>`}
      </section>
      <section>
        <h2 class="section-title">${hi ? "स्वास्थ्य सेवाएँ" : "Health services"}</h2>
        <div class="service-list">
          ${actions.map(([tab, title, description]) => `
            <button class="service-link" data-goto="${tab}">
              <span class="service-icon">${document.querySelector('.nav-item[data-tab="' + tab + '"] svg').outerHTML}</span>
              <span><strong>${title}</strong><small>${description}</small></span>
              <span class="arrow" aria-hidden="true">›</span>
            </button>`).join("")}
        </div>
      </section>
      <section class="persistent-notifications" aria-label="${hi ? "डिजिटल स्वास्थ्य कनेक्शन" : "Digital health connections"}">
        <div class="alert-banner alert-blue notif-banner" role="status">
          <div class="notif-main">
            <span class="notif-icon" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
            </span>
            <div>
              <div class="notif-title-row">
                <strong>${hi ? "दस्तावेज़ डेमो" : "Document demo"}</strong>
                <span class="badge badge-blue">${hi ? "नमूने" : "Samples"}</span>
              </div>
              <div class="muted">${hi ? "Queueless लॉगिन के साथ दस्तावेज़ श्रेणियों के काल्पनिक नमूने देखें। DigiLocker लॉगिन उपलब्ध नहीं है।" : "Preview fictional document samples with your Queueless login. DigiLocker sign-in is not available."}</div>
            </div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-connect-integration="digilocker">${hi ? "नमूने देखें" : "Preview samples"}</button>
        </div>
        <div class="alert-banner ${abhaConnected ? "alert-green" : "alert-amber"} notif-banner" role="status">
          <div class="notif-main">
            <span class="notif-icon" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
            </span>
            <div>
              <div class="notif-title-row">
                <strong>${abhaConnected ? (hi ? "ABHA (ABDM हेल्थ ID) कनेक्टेड है" : "ABHA (ABDM Health ID) connected") : (hi ? "ABHA (ABDM हेल्थ ID) कनेक्ट करें" : "Connect ABHA (ABDM Health ID)")}</strong>
                <span class="badge ${abhaConnected ? "badge-green" : "badge-amber"}">${abhaConnected ? (hi ? "कनेक्टेड" : "Connected") : (hi ? "लंबित" : "Action needed")}</span>
              </div>
              <div class="muted">${abhaConnected
                ? (hi ? `ABHA ID ${escapeHtml(integrations.abha.abhaId || p.abhaId)} · पेपरलेस चेक-इन सक्रिय` : `Linked ${escapeHtml(integrations.abha.abhaId || p.abhaId)} · Paperless OPD & claims ready`)
                : (hi ? `त्वरित OPD चेक-इन और रिकॉर्ड शेयरिंग के लिए ABHA ${escapeHtml(p.abhaId)} लिंक करें।` : `Link ABHA ${escapeHtml(p.abhaId)} for instant hospital check-in & record sharing.`)}</div>
            </div>
          </div>
          <button type="button" class="btn ${abhaConnected ? "btn-outline" : "btn-primary"} btn-sm" data-connect-integration="abha">
            ${abhaConnected ? (hi ? "प्रबंधित करें" : "Manage") : (hi ? "कनेक्ट करें" : "Connect")}
          </button>
        </div>
      </section>
    `;
  }

  function renderBook() {
    const filteredHospitals = DATA.hospitals.filter((h) => {
      const q = state.hospitalQuery.trim().toLowerCase();
      const matchesQuery =
        !q ||
        h.name.toLowerCase().includes(q) ||
        h.city.toLowerCase().includes(q) ||
        h.specialties.some((sp) => sp.toLowerCase().includes(q));
      const matchesChip =
        state.hospitalFilter === "all" ||
        (state.hospitalFilter === "nearby" && h.distanceKm <= 5) ||
        (state.hospitalFilter === "pmjay" && h.schemes.includes("PM-JAY")) ||
        (state.hospitalFilter === "govt" && h.type.includes("Govt"));
      return matchesQuery && matchesChip;
    });

    return `
      ${pageHeading(t("book_visit"), t("book_desc"), `<button class="btn btn-outline btn-sm" data-goto="home">← ${t("nav_home")}</button>`)}
      <div class="hospital-search">
        <div class="search-box">
          <span aria-hidden="true">🔍</span>
          <input id="hospital-search-input" type="search" placeholder="Search hospital, area, or specialty..." value="${escapeHtml(state.hospitalQuery)}" aria-label="Search partner hospitals" />
        </div>
        <button type="button" id="near-me-btn" class="btn btn-outline">📍 Near Me</button>
      </div>

      <!-- Quick Filters -->
      <div class="chip-row wrap" aria-label="Hospital filters">
        <button type="button" class="chip ${state.hospitalFilter === "all" ? "active" : ""}" data-hfilter="all">All Partners</button>
        <button type="button" class="chip ${state.hospitalFilter === "nearby" ? "active" : ""}" data-hfilter="nearby">Within 5 km</button>
        <button type="button" class="chip ${state.hospitalFilter === "pmjay" ? "active" : ""}" data-hfilter="pmjay">PM-JAY Empanelled</button>
        <button type="button" class="chip ${state.hospitalFilter === "govt" ? "active" : ""}" data-hfilter="govt">Govt Hospitals</button>
      </div>

      <!-- Hospital Cards -->
      <section style="display:flex;flex-direction:column;gap:10px">
        <div class="section-header">
          <h2 class="section-title">${t("partner_hospitals")} (${filteredHospitals.length})</h2>
        </div>
        ${
          filteredHospitals.length === 0
            ? `<div class="card"><p class="muted" style="margin:0">No partner hospitals match this filter. Try clearing your search query.</p></div>`
            : filteredHospitals
                .map(
                  (h) => `
              <article class="card">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
                  <div>
                    <div style="font-weight:700;font-size:0.94rem">${h.name}</div>
                    <div class="muted">${h.city} • <strong>${h.distanceKm} km</strong></div>
                  </div>
                  <span class="badge badge-green">HFR Verified</span>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
                  <span class="badge badge-blue">${h.type}</span>
                  ${h.schemes.map((sc) => `<span class="badge badge-amber">${sc}</span>`).join("")}
                </div>
                <div class="muted" style="margin-top:8px">
                  Specialties: ${h.specialties.join(", ")}
                </div>
                <div class="slot-grid">
                  ${h.slots
                    .map(
                      (slot) =>
                        `<button type="button" class="slot-btn" data-book-hospital="${h.id}" data-book-slot="${slot}">${slot}</button>`
                    )
                    .join("")}
                </div>
              </article>`
                )
                .join("")
        }
      </section>
    `;
  }

  function renderVault() {
    const p = getActiveProfile();
    const isLockedAdult = p.selfManaged && !p.accessGrantedByOwner;
    const allRecs = DATA.vaultRecords.filter((r) => r.profileId === p.id);
    const filtered = allRecs.filter(
      (r) => state.vaultFilter === "all" || r.category === state.vaultFilter
    );

    return `
      ${pageHeading(t("vault_title"), p.name + " · ABHA " + p.abhaId,
        isLockedAdult ? "" : `<button type="button" id="add-record-btn" class="btn btn-primary">+ ${state.lang === "hi" ? "रिकॉर्ड जोड़ें" : "Add record"}</button>`)}
      ${
        isLockedAdult
          ? `<div class="card" style="text-align:center;padding:22px 16px">
              <div style="font-size:28px;margin-bottom:6px">🔒</div>
              <h2 style="margin:0 0 6px;font-size:1rem">Adult Profile Consent Protected</h2>
              <p class="muted" style="margin:0 0 14px">
                <strong>${p.name}</strong> manages their own health record sharing. Request temporary consent to view encrypted reports.
              </p>
              <button type="button" id="request-adult-access-btn" class="btn btn-primary btn-sm">
                Simulate Approval from ${p.name.split(" ")[0]}
              </button>
            </div>`
          : `
      <div class="chip-row wrap" aria-label="Record categories">
        <button type="button" class="chip ${state.vaultFilter === "all" ? "active" : ""}" data-vfilter="all">All (${allRecs.length})</button>
        <button type="button" class="chip ${state.vaultFilter === "disability" ? "active" : ""}" data-vfilter="disability">Disability</button>
        <button type="button" class="chip ${state.vaultFilter === "prescription" ? "active" : ""}" data-vfilter="prescription">Prescriptions</button>
        <button type="button" class="chip ${state.vaultFilter === "report" ? "active" : ""}" data-vfilter="report">Reports</button>
        <button type="button" class="chip ${state.vaultFilter === "insurance" ? "active" : ""}" data-vfilter="insurance">Insurance</button>
      </div>

      <div style="display:flex;flex-direction:column;gap:10px">
        ${
          filtered.length === 0
            ? `<div class="card"><p class="muted" style="margin:0">No records in this category for ${p.name}.</p></div>`
            : filtered
                .map((rec) => {
                  const entries = Object.entries(rec.structured);
                  return `
                  <article class="card record">
                    <div class="record-heading">
                      <div>
                        <span class="record-type">${escapeHtml(rec.category)}</span>
                        <h2>${escapeHtml(rec.title)}</h2>
                        <div class="muted">${escapeHtml(rec.issuer)} · ${escapeHtml(rec.date)}</div>
                        ${rec.expiryWarning ? '<span class="badge badge-amber">Expiring soon</span>' : ""}
                      </div>
                    </div>
                    <div class="kv-grid${entries.length === 2 ? " kv-grid-pair" : ""}" data-default-open="${rec.defaultOpen ? "true" : "false"}">
                      ${Array.isArray(rec.previews) && rec.previews.length ? `
                        <div class="vault-record-previews">
                          ${rec.previews.map((item) => {
                            const isPdf = item.type === "application/pdf" || /\.pdf$/i.test(item.name);
                            if (isPdf) {
                              return `
                                <div class="vault-preview-pdf">
                                  <iframe src="${escapeHtml(item.url)}" title="${escapeHtml(item.name)}"></iframe>
                                  <a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.name)} ↗</a>
                                </div>`;
                            }
                            return `
                              <figure class="vault-preview-item">
                                <img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.name)}" />
                                <figcaption>${escapeHtml(item.name)}</figcaption>
                              </figure>`;
                          }).join("")}
                        </div>` : ""}
                      ${entries
                        .map(
                          ([k, v], idx) => `
                        <div class="kv-item${entries.length === 2 && idx === 1 ? " kv-item-end" : ""}">
                          <span class="kv-label">${escapeHtml(k)}</span>
                          <span class="kv-val">${escapeHtml(String(v))}</span>
                        </div>`
                        )
                        .join("")}
                    </div>
                  </article>`;
                })
                .join("")
        }
      </div>`
      }
    `;
  }

  function renderSchemeGuideCard(s) {
    const hi = state.lang === "hi";
    return `<article class="card scheme scheme-guide">
      <span class="badge badge-blue">${s.category === "plans" ? (hi ? "बीमा प्लान" : "Insurance plan") : (hi ? "पात्रता जाँचें" : "Check eligibility")}</span>
      <h3>${escapeHtml(s.name)}</h3>
      <p>${escapeHtml(s.summary)}</p>
      <details>
        <summary>${hi ? "पात्रता मानदंड" : "Eligibility criteria"}</summary>
        <ul>${s.criteria.map(item => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
      </details>
    </article>`;
  }

  function renderSchemes() {
    const p = getActiveProfile();
    const matches = evaluateSchemesForProfile(p);
    const hi = state.lang === "hi";
    const researchCooldown = state.schemeResearch.retryUntil > Date.now();
    const govtSchemes = DATA.additionalSchemes.filter(s => s.category !== "plans");
    const planTypes = DATA.additionalSchemes.filter(s => s.category === "plans");

    const tabs = [
      ["research", hi ? "सुझाव और शोध" : "Suggestions & research"],
      ["matched", (hi ? "आपकी प्रोफ़ाइल" : "Matched for you") + ` (${matches.length})`],
      ["govt", (hi ? "सरकारी और राज्य योजनाएँ" : "Govt & state schemes") + ` (${govtSchemes.length})`],
      ["plans", (hi ? "बीमा प्लान के प्रकार" : "Insurance plan types") + ` (${planTypes.length})`],
      ["verification", hi ? "विज़िट सत्यापन" : "Visit verification"]
    ];
    const activeSubTab = tabs.some(([id]) => id === state.schemesTab) ? state.schemesTab : "research";

    let tabPanelHtml = "";
    if (activeSubTab === "research") {
      tabPanelHtml = `
      <section class="card scheme-research-card" role="tabpanel" aria-labelledby="scheme-research-heading">
        <div class="scheme-research-header">
          <span class="badge badge-blue">${hi ? "दस्तावेज़ नमूना और योजना शोध" : "Sample documents & AI research"}</span>
          <h2 id="scheme-research-heading">${hi ? "योजनाओं पर शोध और सुझाव" : "Scheme suggestions & research"}</h2>
          <p class="muted">${hi
            ? "यहाँ चुनी गई श्रेणियों के काल्पनिक नमूना दस्तावेज़ बनाए जाते हैं और Gemini के साथ आधिकारिक सरकारी स्रोतों (.gov.in / .nic.in) से योजना सुझाव देखे जा सकते हैं। यह DigiLocker लॉगिन नहीं है।"
            : "Choose categories to preview fictional sample documents here and research matching schemes via Gemini using official government sources (.gov.in / .nic.in). This does not sign you in to DigiLocker."}</p>
        </div>

        <fieldset class="demo-doc-choices scheme-doc-choices">
          <legend>${hi ? "दस्तावेज़ श्रेणियाँ चुनें" : "Choose document categories"}</legend>
          ${DEMO_DOC_OPTIONS.map(([id, enLabel, hiLabel]) => `
            <label>
              <input type="checkbox" name="schemes-doc-type" value="${id}" ${state.demoSelectedTypes.includes(id) ? "checked" : ""} />
              <span>${hi ? hiLabel : enLabel}</span>
            </label>`).join("")}
        </fieldset>

        <label class="demo-consent">
          <input type="checkbox" id="schemes-doc-consent" ${state.demoDocConsent ? "checked" : ""} />
          <span>${hi ? "मैं चुनी गई श्रेणियों के काल्पनिक नमूने बनाने की अनुमति देता हूँ।" : "I agree to create fictional samples for the selected categories."}</span>
        </label>

        <p id="schemes-doc-error" class="scheme-research-error" role="alert" hidden></p>

        <button type="button" id="schemes-doc-create" class="btn btn-outline btn-block">
          ${hi ? "नमूने बनाएँ" : "Create sample documents"}
        </button>

        <div id="schemes-doc-results" class="demo-doc-results" aria-live="polite">
          ${renderDemoDocCardsMarkup(state.demoSampleDocuments, hi)}
        </div>

        <div class="divider" style="margin:4px 0"></div>

        <label class="demo-consent">
          <input type="checkbox" id="schemes-gemini-consent" ${state.schemeResearchConsent ? "checked" : ""} />
          <span>${hi ? "मैं इन काल्पनिक नमूने के फ़ील्ड Gemini को योजना शोध के लिए भेजने की अनुमति देता हूँ।" : "I agree to send these fictional sample fields to Gemini for scheme research."}</span>
        </label>

        <button type="button" id="schemes-gemini-research" class="btn btn-primary btn-block" ${researchCooldown ? "disabled" : ""}>
          ${hi ? "योजनाओं पर शोध करें" : "Research matching schemes"}
        </button>

        <div id="schemes-gemini-results" aria-live="polite">
          ${renderSchemeResearchMarkup(state.schemeResearch, hi)}
        </div>
      </section>`;
    } else if (activeSubTab === "matched") {
      tabPanelHtml = `
      <section class="scheme-section scheme-tabpanel" role="tabpanel" aria-label="${hi ? "प्रोफ़ाइल के अनुसार योजनाएँ" : "Matched for your profile"}">
        <div class="scheme-list">
          ${matches.map(s => `
            <article class="card scheme">
              <span class="badge ${s.badgeClass}">${s.status}</span>
              <h2>${s.name}</h2>
              <p>${s.benefit}</p>
              <details>
                <summary>${hi ? "पात्रता और दस्तावेज़" : "Eligibility and documents"}</summary>
                <p class="muted">${escapeHtml(s.reason)}</p>
                ${s.docs.map(d => `
                  <div class="document-row"><span>${escapeHtml(d.label)}</span>
                    <span class="badge ${d.inVault ? "badge-green" : "badge-amber"}">${d.inVault ? "In vault" : "Needed"}</span>
                  </div>`).join("")}
                <button class="btn btn-outline btn-sm" data-goto="vault">${hi ? "वॉल्ट खोलें" : "Open health vault"} →</button>
              </details>
            </article>`).join("")}
        </div>
      </section>`;
    } else if (activeSubTab === "govt") {
      tabPanelHtml = `
      <section class="scheme-section scheme-tabpanel" role="tabpanel" aria-labelledby="other-government-schemes">
        <h2 id="other-government-schemes">${hi ? "अन्य सरकारी और राज्य योजनाएँ" : "Other government and state schemes"}</h2>
        <p class="muted">${hi ? "अपनी पात्रता संबंधित योजना के साथ जाँचें।" : "Check your eligibility with each programme."}</p>
        <div class="scheme-list">
          ${govtSchemes.map(renderSchemeGuideCard).join("")}
        </div>
      </section>`;
    } else if (activeSubTab === "plans") {
      tabPanelHtml = `
      <section class="scheme-section scheme-tabpanel" role="tabpanel" aria-labelledby="insurance-plan-types">
        <h2 id="insurance-plan-types">${hi ? "स्वास्थ्य बीमा प्लान के प्रकार" : "Health insurance plan types"}</h2>
        <p class="muted">${hi ? "उपलब्धता और शर्तें बीमाकर्ता पर निर्भर करती हैं।" : "Availability and terms depend on the insurer and policy."}</p>
        <div class="scheme-list">
          ${planTypes.map(renderSchemeGuideCard).join("")}
        </div>
      </section>`;
    } else {
      tabPanelHtml = `
      <section class="card verification scheme-tabpanel" role="tabpanel" aria-label="${t("phase2_title")}">
        <h2 style="margin:0 0 6px;font-size:1.15rem">${t("phase2_title")}</h2>
        <p class="muted" style="margin:0 0 12px">${hi ? "देखें कि बीमा क्लेम के लिए अस्पताल विज़िट की जाँच कैसे होती है।" : "Preview how a hospital visit is checked for an insurance claim."}</p>
        <div class="ticket-list">
          ${DATA.appointments
            .map((apt) => {
              const member = getProfileById(apt.profileId);
              return `
              <div style="background:#fff;border:1px solid var(--border-color);border-radius:10px;padding:10px">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                  <strong style="font-size:0.84rem">${apt.ticketCode} • ${member.name}</strong>
                  <span class="badge ${apt.insurerVerified ? "badge-green" : "badge-amber"}">
                    ${apt.insurerVerified ? "Verified for Claim" : "Pending Verification"}
                  </span>
                </div>
                <div class="muted" style="margin:4px 0 8px">${apt.hospitalName} (${apt.hfrId}) • ${apt.claimAmount}</div>
                <button type="button" class="btn btn-outline btn-sm" data-verify-insurer="${apt.id}">
                  ${apt.insurerVerified ? "View Insurer Audit Log" : "Run Direct Ticket Verification"}
                </button>
              </div>`;
            })
            .join("")}
        </div>
      </section>`;
    }

    return `
      ${pageHeading(t("schemes_title"), (hi ? "प्रोफ़ाइल: " : "Based on the profile for ") + p.name)}

      <div class="chip-row wrap scheme-tabs" role="tablist" aria-label="${hi ? "योजना अनुभाग" : "Scheme categories"}">
        ${tabs.map(([id, label]) => `
          <button
            type="button"
            role="tab"
            aria-selected="${String(activeSubTab === id)}"
            class="chip ${activeSubTab === id ? "active" : ""}"
            data-schemes-tab="${id}"
          >${escapeHtml(label)}</button>`).join("")}
      </div>

      ${tabPanelHtml}
    `;
  }

  function renderSettings() {
    const pct = Math.round(state.fontScale * 100);
    const themes = [
      { id: "slate", label: "Calm Slate", color: "#4a6460" },
      { id: "blue", label: "Ocean Blue", color: "#2b5b84" }
    ];
    const authUser = state.authUser;
    const authName = authUser
      ? [authUser.firstName, authUser.lastName].filter(Boolean).join(" ") || "Queueless User"
      : "Guest";

    return `
      ${pageHeading(t("settings_title"), state.lang === "hi" ? "खाता, डिस्प्ले और परिवार" : "Account, display and family access")}
      ${
        authUser
          ? `
      <!-- Account & One-Time Session -->
      <section class="card" aria-label="Account and session">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap">
          <div>
            <p class="settings-label" style="margin-bottom:4px">Your account</p>
            <div style="font-weight:700;font-size:1rem">${escapeHtml(authName)}</div>
            <div class="muted">${escapeHtml(authUser.countryCode || "+91")} ${escapeHtml(authUser.phoneNumber)}</div>
            <span class="badge ${authUser.phoneVerified ? "badge-green" : "badge-blue"}" style="margin-top:6px">
              ${authUser.phoneVerified ? "Phone verified" : "Signed in"}
            </span>
          </div>
          <button type="button" id="settings-logout-btn" class="btn btn-outline btn-sm">Sign out</button>
        </div>
        ${
          !authUser.hasMpin
            ? `
          <div class="divider" style="margin:12px 0"></div>
          <p class="settings-label">Set MPIN for Fast Login</p>
          <form id="settings-set-mpin-form" class="inline-mpin-form">
            <input id="settings-new-mpin" type="password" inputmode="numeric" maxlength="6" class="form-control" placeholder="Create 4-6 digit MPIN" required />
            <button type="submit" class="btn btn-primary btn-sm">Save MPIN</button>
          </form>`
            : ""
        }
      </section>`
          : ""
      }

      <!-- Text Size Controls -->
      <div class="display-settings">
      <section class="card" aria-label="Text size settings">
        <p class="settings-label">Text Size</p>
        <div class="font-size-bar">
          <button type="button" id="settings-font-dec" class="font-step-btn" aria-label="Decrease text size">A-</button>
          <button type="button" id="settings-font-reset" class="font-step-btn" aria-label="Reset text size to default">Reset</button>
          <button type="button" id="settings-font-inc" class="font-step-btn" aria-label="Increase text size">A+</button>
          <span id="settings-font-pct" class="font-scale-pill">${pct}%</span>
        </div>
        <input
          type="range"
          id="settings-font-slider"
          class="font-slider"
          min="0.88"
          max="1.25"
          step="0.01"
          value="${state.fontScale}"
          aria-label="Adjust text size"
        />
        <div class="font-preview">
          <strong>Live Preview</strong>
          <span>VMMC &amp; Safdarjung Hospital • Orthopedics at 10:15 AM</span>
        </div>
      </section>

      <!-- Look & Feel + Motion Controls -->
      <section class="card" aria-label="Look and feel settings">
        <p class="settings-label">Display preferences</p>

        <div class="toggle-row">
          <div>
            <div style="font-size:0.88rem;font-weight:600">Reduce Motion</div>
            <div class="muted" style="font-size:0.76rem">Cancel all animations, transitions, and swipe effects</div>
          </div>
          <label class="switch" aria-label="Reduce motion">
            <input type="checkbox" id="setting-reduce-motion" ${state.reduceMotion ? "checked" : ""} />
            <span class="slider"></span>
          </label>
        </div>

        <div class="toggle-row">
          <div>
            <div style="font-size:0.88rem;font-weight:600">High Contrast</div>
            <div class="muted" style="font-size:0.76rem">Sharper borders and darker text for easier reading</div>
          </div>
          <label class="switch" aria-label="High contrast mode">
            <input type="checkbox" id="setting-high-contrast" ${state.highContrast ? "checked" : ""} />
            <span class="slider"></span>
          </label>
        </div>

        <div class="toggle-row">
          <div>
            <div style="font-size:0.88rem;font-weight:600">Compact Layout</div>
            <div class="muted" style="font-size:0.76rem">Tighter card padding to fit more info on screen</div>
          </div>
          <label class="switch" aria-label="Compact layout">
            <input type="checkbox" id="setting-compact-ui" ${state.compactUi ? "checked" : ""} />
            <span class="slider"></span>
          </label>
        </div>

        <div class="toggle-row">
          <div>
            <div style="font-size:0.88rem;font-weight:600">Full-Width View</div>
            <div class="muted" style="font-size:0.76rem">Use more space on larger screens</div>
          </div>
          <label class="switch" aria-label="Full-width view">
            <input type="checkbox" id="setting-wide-layout" ${state.wideLayout ? "checked" : ""} />
            <span class="slider"></span>
          </label>
        </div>

        <div class="divider" style="margin:10px 0 12px"></div>
        <p class="settings-label">Accent color</p>
        <div class="swatch-row" role="group" aria-label="Accent theme">
          ${themes
            .map(
              (th) => `
            <button type="button" class="swatch-btn ${state.theme === th.id ? "active" : ""}" data-theme-pick="${th.id}">
              <span class="swatch-dot" style="background:${th.color}"></span>
              <span>${th.label}</span>
            </button>`
            )
            .join("")}
        </div>
      </section>

      </div>
      <!-- Family Health Account & Consent -->
      <section class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
          <div>
            <h2 class="section-title">${t("family_title")}</h2>
            <p class="muted" style="margin:2px 0 0">Choose a profile to manage what it shares.</p>
          </div>
          <button type="button" id="add-member-btn" class="btn btn-primary btn-sm">+ Add Member</button>
        </div>
      </section>

      <div style="display:flex;flex-direction:column;gap:10px">
        ${DATA.profiles
          .map((p) => {
            const isCurrent = p.id === state.activeProfileId;
            const disabledConsent = p.selfManaged;
            return `
            <article class="card" style="${isCurrent ? "border:2px solid var(--brand-primary)" : ""}">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
                <div style="display:flex;align-items:center;gap:10px">
                  <div class="avatar-dot" style="width:38px;height:38px;font-size:13px">${p.initials}</div>
                  <div>
                    <div style="font-weight:700;font-size:0.94rem">${p.name}</div>
                    <div class="muted">${p.relation} • ${p.age} yrs • Blood ${p.bloodGroup}</div>
                    <div class="muted" style="font-size:0.72rem">ABHA: ${p.abhaId}</div>
                  </div>
                </div>
                <button type="button" class="btn ${isCurrent ? "btn-secondary" : "btn-outline"} btn-sm" data-switch-profile="${p.id}">
                  ${isCurrent ? "Active" : "Switch"}
                </button>
              </div>

              <div class="divider" style="margin:10px 0"></div>

              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
                <strong style="font-size:0.8rem">Sharing permissions</strong>
                <span class="badge ${p.selfManaged ? "badge-amber" : "badge-blue"}">
                  ${p.selfManaged ? "Self-managed" : p.isDependent ? "Guardian Managed" : "Primary Owner"}
                </span>
              </div>

              ${renderConsentToggle(p, "qrReception", "One-Time QR Reception Check-In", "Share name, slot & allergies at desk", disabledConsent)}
              ${renderConsentToggle(p, "doctorVault", "Doctor Vault Access", "Allow consulting doctor to view reports", disabledConsent)}
              ${renderConsentToggle(p, "schemeMatching", "Automated Scheme Matching", "Check eligibility for PM-JAY / UDID", disabledConsent)}
              ${renderConsentToggle(p, "insurerVerify", "Insurer ticket verification", "Allow insurer to verify visit tickets", disabledConsent)}
            </article>`;
          })
          .join("")}
      </div>
    `;
  }

  function renderConsentToggle(profile, key, label, sub, disabled) {
    const checked = profile.consent[key] ? "checked" : "";
    const disAttr = disabled ? "disabled" : "";
    return `
      <div class="toggle-row">
        <div>
          <div style="font-size:0.82rem;font-weight:600">${label}</div>
          <div class="muted" style="font-size:0.72rem">${disabled ? "Controlled solely by " + profile.name : sub}</div>
        </div>
        <label class="switch" aria-label="${label} for ${profile.name}">
          <input type="checkbox" ${checked} ${disAttr} data-consent-profile="${profile.id}" data-consent-key="${key}" />
          <span class="slider"></span>
        </label>
      </div>
    `;
  }

  // ---------------- INTERACTIVE MODALS ----------------

  function openQrCheckInModal(aptId) {
    const apt = DATA.appointments.find((a) => a.id === aptId) || DATA.appointments[0];
    const member = getProfileById(apt.profileId);
    state.qrSecondsRemaining = 900;

    const qrSvg = generateQrSvg(`${apt.ticketCode}:${member.abhaId}:${Date.now()}`);
    const attachedNames = apt.attachedRecords
      .map((rid) => DATA.vaultRecords.find((r) => r.id === rid))
      .filter(Boolean);

    openModal(
      "One-Time QR Reception Check-In",
      `
      <div class="qr-box">
        ${qrSvg}
        <div style="font-weight:700;font-size:0.92rem;color:var(--brand-primary-dark)">${apt.ticketCode}</div>
        <div class="qr-timer" id="qr-countdown">Valid for 15:00 • Single-Use Token</div>
        <div class="muted" style="font-size:0.76rem">Show this at <strong>${apt.hospitalName}</strong> reception to skip registration lines.</div>
      </div>

      <div class="card" style="background:var(--bg-subtle)">
        <div style="font-weight:700;font-size:0.82rem;margin-bottom:6px">Consent-Scoped Data Shared on Scan</div>
        <div style="font-size:0.8rem;display:flex;flex-direction:column;gap:4px">
          <div>✅ Patient: <strong>${member.name}</strong> (${member.age} yrs, ${member.bloodGroup})</div>
          <div>✅ Allergies: <strong>${member.allergies.join(", ")}</strong></div>
          <div>✅ Appointment: <strong>${apt.specialty} • ${apt.slot}</strong></div>
          ${attachedNames.map((r) => `<div>✅ Vault Record: <strong>${r.title}</strong></div>`).join("")}
        </div>
      </div>

      <button type="button" id="simulate-scan-btn" class="btn btn-secondary btn-block">
        ⚡ Simulate Reception Desk Scan
      </button>
      <div id="scan-result-box"></div>
      `
    );

    if (state.qrTimerInterval) clearInterval(state.qrTimerInterval);
    state.qrTimerInterval = setInterval(() => {
      state.qrSecondsRemaining = Math.max(0, state.qrSecondsRemaining - 1);
      const mins = String(Math.floor(state.qrSecondsRemaining / 60)).padStart(2, "0");
      const secs = String(state.qrSecondsRemaining % 60).padStart(2, "0");
      const el = document.getElementById("qr-countdown");
      if (el) el.textContent = `Valid for ${mins}:${secs} • Single-Use Token`;
    }, 1000);

    document.getElementById("simulate-scan-btn").addEventListener("click", () => {
      apt.checkedIn = true;
      apt.status = "Checked In via One-Time QR";
      const box = document.getElementById("scan-result-box");
      if (box) {
        box.innerHTML = `
          <div class="alert-banner alert-green" style="margin-top:6px">
            <span>✅</span>
            <div style="font-size:0.8rem">
              <strong>Reception Desk Verified!</strong> Token <code>${apt.ticketCode}</code> consumed.
              Queue Token <strong>#OPD-14</strong> issued directly — proceed to ${apt.specialty} room. Zero paper forms filled.
            </div>
          </div>`;
      }
      render();
      showToast("Checked in via One-Time QR — queue skipped!");
    });
  }

  function openBookingModal(hospitalId, slot) {
    const h = DATA.hospitals.find((x) => x.id === hospitalId);
    const defaultSpec = h.specialties[0];
    const p = getActiveProfile();
    const memberRecs = DATA.vaultRecords.filter((r) => r.profileId === p.id);

    openModal(
      "Confirm Hospital Visit",
      `
      <div class="card" style="background:var(--bg-subtle)">
        <div style="font-weight:700">${h.name}</div>
        <div class="muted">${h.city} • Slot: <strong>${slot}</strong> (Today)</div>
        <div class="muted" style="margin-top:4px">Patient: <strong>${p.name}</strong> (${p.relation})</div>
      </div>

      <div class="form-group">
        <label for="book-spec-select">Department / Specialty</label>
        <select id="book-spec-select" class="form-control">
          ${h.specialties
            .map(
              (sp) => `<option value="${sp}" ${sp === defaultSpec ? "selected" : ""}>${sp}</option>`
            )
            .join("")}
        </select>
      </div>

      <div class="form-group">
        <label>Pre-attach Vault Records for QR Check-In</label>
        <div style="display:flex;flex-direction:column;gap:6px">
          ${
            memberRecs.length === 0
              ? `<span class="muted">No records in Vault for this member yet.</span>`
              : memberRecs
                  .map(
                    (r) => `
                  <label style="display:flex;align-items:center;gap:8px;font-size:0.82rem;font-weight:500">
                    <input type="checkbox" name="attach-rec" value="${r.id}" checked />
                    <span>${r.title}</span>
                  </label>`
                  )
                  .join("")
          }
        </div>
      </div>

      <button type="button" id="confirm-booking-btn" class="btn btn-primary btn-block">
        Confirm Visit &amp; Generate Check-In QR
      </button>
      `
    );

    document.getElementById("confirm-booking-btn").addEventListener("click", () => {
      const memberId = p.id;
      const spec = document.getElementById("book-spec-select").value;
      const attached = Array.from(document.querySelectorAll('input[name="attach-rec"]:checked')).map(
        (el) => el.value
      );
      const newId = "apt_" + Date.now();
      const newCode = "QL-OTK-" + Math.floor(1000 + Math.random() * 9000) + "-DL";

      DATA.appointments.unshift({
        id: newId,
        ticketCode: newCode,
        profileId: memberId,
        hospitalId: h.id,
        hospitalName: h.name,
        hfrId: h.hfrId,
        specialty: spec,
        dateLabel: "Today",
        slot,
        status: "Confirmed — Ready for QR Check-In",
        checkedIn: false,
        attachedRecords: attached,
        insurerVerified: false,
        claimAmount: "₹1,200 (OPD Consultation)"
      });

      state.activeProfileId = memberId;
      if (isSupabaseSyncEnabled()) {
        apiRequest("/api/appointments", {
          method: "POST",
          body: JSON.stringify({
            hospitalName: h.name,
            visitToken: newCode,
            abhaNumber: p.abhaId,
            clinicalSummary: { specialty: spec, slot, attachedRecords: attached }
          })
        }).catch(() => {});
      }
      updateHeaderProfile();
      showToast(`Appointment booked at ${h.name}!`);
      openQrCheckInModal(newId);
      render();
    });
  }

  function openInsurerVerifyModal(aptId) {
    const apt = DATA.appointments.find((a) => a.id === aptId);
    const member = getProfileById(apt.profileId);

    openModal(
      "Phase 2: Insurer Ticket Verification",
      `
      <div class="alert-banner alert-blue">
        <span>🏦</span>
        <div style="font-size:0.8rem">
          <strong>NHCX / Insurer Gateway Simulation</strong><br/>
          Verifies hospital check-in &amp; appointment ticket directly without paper claim forms.
        </div>
      </div>
      <div class="kv-grid">
        <div class="kv-item"><span class="kv-label">Ticket Code</span><span class="kv-val">${apt.ticketCode}</span></div>
        <div class="kv-item"><span class="kv-label">Patient</span><span class="kv-val">${member.name}</span></div>
        <div class="kv-item"><span class="kv-label">Hospital HFR ID</span><span class="kv-val">${apt.hfrId}</span></div>
        <div class="kv-item"><span class="kv-label">Estimated Claim</span><span class="kv-val">${apt.claimAmount}</span></div>
      </div>
      <button type="button" id="run-insurer-verify-btn" class="btn btn-secondary btn-block">
        ${apt.insurerVerified ? "✓ Ticket Already Verified" : "Verify Visit Ticket with Insurer"}
      </button>
      <div id="insurer-verify-output">
        ${
          apt.insurerVerified
            ? `<div class="alert-banner alert-green"><span>✅</span><div style="font-size:0.8rem">Cryptographic visit proof confirmed. Claim fast-tracked for settlement.</div></div>`
            : ""
        }
      </div>
      `
    );

    document.getElementById("run-insurer-verify-btn").addEventListener("click", () => {
      apt.insurerVerified = true;
      document.getElementById("insurer-verify-output").innerHTML = `
        <div class="alert-banner alert-green">
          <span>✅</span>
          <div style="font-size:0.8rem">
            <strong>Verified by Insurer!</strong> Hospital visit at ${apt.hospitalName} matched with ABHA ${member.abhaId}.
          </div>
        </div>`;
      render();
      showToast("Phase-2 Insurer Verification complete!");
    });
  }

  function openAddRecordModal() {
    const p = getActiveProfile();
    const hi = state.lang === "hi";
    let selectedFiles = [];
    let activeStream = null;
    let cameraOpen = false;
    let cameraReady = false;

    openModal(
      hi ? `रिकॉर्ड जोड़ें (${p.name})` : `Add Structured Record (${p.name})`,
      `
      <p class="muted" style="margin:0">${hi
        ? "फ़ोटो या कैमरे से दस्तावेज़ अपलोड करें, या नीचे विवरण मैन्युअल रूप से दर्ज करें।"
        : "Upload from your photos or camera, or enter structured record details manually."}</p>

      <input id="rec-photos-input" type="file" accept="image/*,.pdf" multiple hidden />
      <input id="rec-camera-fallback-input" type="file" accept="image/*" capture="environment" hidden />

      <div class="vault-upload-sources">
        <button type="button" id="upload-from-photos-btn" class="vault-source-btn">
          <span class="vault-source-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>
          </span>
          <strong>${hi ? "फ़ोटो से अपलोड करें" : "Upload from photos"}</strong>
          <small>${hi ? "गैलरी / PDF चुनें" : "Gallery images or PDF"}</small>
        </button>

        <button type="button" id="upload-from-camera-btn" class="vault-source-btn">
          <span class="vault-source-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/></svg>
          </span>
          <strong>${hi ? "कैमरे से अपलोड करें" : "Upload from camera"}</strong>
          <small>${hi ? "लाइव फ़ोटो लें" : "Capture document photo"}</small>
        </button>
      </div>

      <p id="rec-upload-status" class="muted" role="status" style="margin:0" hidden></p>

      <div id="rec-camera-panel" class="vault-camera-panel" hidden>
        <video id="rec-camera-video" autoplay muted playsinline aria-label="${hi ? "कैमरा पूर्वावलोकन" : "Camera preview"}"></video>
        <div class="vault-camera-actions">
          <button type="button" id="rec-camera-cancel" class="btn btn-outline btn-sm">${hi ? "रद्द करें" : "Cancel camera"}</button>
          <button type="button" id="rec-camera-capture" class="btn btn-primary btn-sm" disabled>${hi ? "कैमरा शुरू हो रहा है…" : "Starting camera…"}</button>
        </div>
      </div>

      <div id="rec-upload-stage" class="vault-upload-stage" hidden>
        <ol id="rec-selected-list" class="vault-file-list"></ol>
        <div class="form-group">
          <label for="rec-upload-cat">${hi ? "रिकॉर्ड प्रकार" : "Record Type"}</label>
          <select id="rec-upload-cat" class="form-control">
            <option value="prescription">${hi ? "प्रिस्क्रिप्शन" : "Prescription"}</option>
            <option value="report">${hi ? "लैब / डायग्नोस्टिक रिपोर्ट" : "Lab / Diagnostic Report"}</option>
            <option value="insurance">${hi ? "बीमा दस्तावेज़" : "Insurance Document"}</option>
            <option value="disability">${hi ? "UDID / दिव्यांगता प्रमाण पत्र" : "UDID / Disability Certificate"}</option>
          </select>
        </div>
        <div class="form-group">
          <label for="rec-upload-title">${hi ? "दस्तावेज़ का नाम" : "Document Title"}</label>
          <input id="rec-upload-title" class="form-control" type="text" placeholder="${hi ? "उदा., ब्लड टेस्ट रिपोर्ट" : "e.g., Annual health check"}" />
        </div>
        <button type="button" id="rec-upload-save-btn" class="btn btn-primary btn-block">${hi ? "एन्क्रिप्ट करें और वॉल्ट में सहेजें" : "Encrypt & Save to Vault"}</button>
      </div>

      <button type="button" id="toggle-manual-record-btn" class="btn btn-outline btn-block" aria-expanded="false" aria-controls="manual-record-fields">
        ${hi ? "विवरण मैन्युअल रूप से दर्ज करें" : "Enter details manually"}
      </button>

      <div id="manual-record-fields" class="manual-record-panel" hidden>
        <div class="form-group">
          <label for="rec-cat">Record Type</label>
          <select id="rec-cat" class="form-control">
            <option value="disability">UDID / Disability Certificate (Structured)</option>
            <option value="prescription">Prescription</option>
            <option value="report">Lab / Diagnostic Report</option>
            <option value="insurance">Insurance Document</option>
          </select>
        </div>
        <div class="form-group">
          <label for="rec-title">Document Title</label>
          <input id="rec-title" class="form-control" type="text" placeholder="e.g., UDID Certificate or Blood Sugar Report" value="UDID Renewal Certificate" />
        </div>
        <div class="form-group">
          <label for="rec-attr1">Key Attribute 1 (e.g., UDID # / Policy # / Diagnosis)</label>
          <input id="rec-attr1" class="form-control" type="text" value="DL0710519540991122" />
        </div>
        <div class="form-group">
          <label for="rec-attr2">Key Attribute 2 (e.g., Disability % / Sum Insured)</label>
          <input id="rec-attr2" class="form-control" type="text" value="65%" />
        </div>
        <div class="form-group">
          <label for="rec-expiry">Valid Until / Expiry Date</label>
          <input id="rec-expiry" class="form-control" type="date" value="2031-12-31" />
        </div>
        <button type="button" id="save-record-btn" class="btn btn-primary btn-block">Encrypt &amp; Save to Vault</button>
      </div>
      `
    );

    const photosInput = document.getElementById("rec-photos-input");
    const cameraFallbackInput = document.getElementById("rec-camera-fallback-input");
    const statusEl = document.getElementById("rec-upload-status");
    const cameraPanel = document.getElementById("rec-camera-panel");
    const cameraVideo = document.getElementById("rec-camera-video");
    const captureBtn = document.getElementById("rec-camera-capture");
    const uploadStage = document.getElementById("rec-upload-stage");
    const selectedListEl = document.getElementById("rec-selected-list");
    const uploadTitleEl = document.getElementById("rec-upload-title");

    function stopCamera() {
      cameraOpen = false;
      cameraReady = false;
      if (activeStream) {
        activeStream.getTracks().forEach((track) => track.stop());
        activeStream = null;
      }
      if (cameraVideo) cameraVideo.srcObject = null;
      if (cameraPanel) cameraPanel.hidden = true;
      if (captureBtn) {
        captureBtn.disabled = true;
        captureBtn.textContent = hi ? "कैमरा शुरू हो रहा है…" : "Starting camera…";
      }
    }

    state.onModalClose = stopCamera;

    function setUploadStatus(msg) {
      statusEl.textContent = msg || "";
      statusEl.hidden = !msg;
    }

    function renderSelectedFiles() {
      if (!selectedFiles.length) {
        uploadStage.hidden = true;
        selectedListEl.innerHTML = "";
        return;
      }
      uploadStage.hidden = false;
      selectedListEl.innerHTML = selectedFiles
        .map((entry, idx) => `
          <li>
            <span>${escapeHtml(entry.file.name)} (${escapeHtml(entry.sourceLabel)})</span>
            <button type="button" class="vault-file-remove" data-remove-file="${idx}" aria-label="${hi ? "हटाएँ" : "Remove"}">×</button>
          </li>`)
        .join("");

      selectedListEl.querySelectorAll("[data-remove-file]").forEach((btn) => {
        btn.addEventListener("click", () => {
          selectedFiles.splice(Number(btn.dataset.removeFile), 1);
          renderSelectedFiles();
        });
      });

      if (!uploadTitleEl.value.trim() && selectedFiles[0]) {
        uploadTitleEl.value = selectedFiles[0].file.name.replace(/\.[^.]+$/, "") || "Scanned Health Record";
      }
    }

    function addFiles(fileList, sourceLabel) {
      const incoming = Array.from(fileList || []);
      if (!incoming.length) return;
      for (const file of incoming) {
        if (selectedFiles.length >= 20) {
          setUploadStatus(hi ? "एक रिकॉर्ड में अधिकतम 20 फ़ाइलें चुनें।" : "Select up to 20 images or files per record.");
          break;
        }
        selectedFiles.push({ file, sourceLabel });
      }
      renderSelectedFiles();
    }

    document.getElementById("upload-from-photos-btn").addEventListener("click", () => {
      stopCamera();
      setUploadStatus("");
      photosInput.click();
    });

    photosInput.addEventListener("change", () => {
      addFiles(photosInput.files, hi ? "फ़ोटो" : "Photos");
      photosInput.value = "";
    });

    cameraFallbackInput.addEventListener("change", () => {
      addFiles(cameraFallbackInput.files, hi ? "कैमरा" : "Camera");
      cameraFallbackInput.value = "";
    });

    document.getElementById("upload-from-camera-btn").addEventListener("click", async () => {
      setUploadStatus("");
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        cameraFallbackInput.click();
        return;
      }
      if (cameraOpen) return;
      cameraOpen = true;
      cameraReady = false;
      cameraPanel.hidden = false;
      captureBtn.disabled = true;
      captureBtn.textContent = hi ? "कैमरा शुरू हो रहा है…" : "Starting camera…";

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false
        });
        if (!cameraOpen) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        activeStream = stream;
        cameraVideo.srcObject = stream;
        await cameraVideo.play();
        cameraReady = true;
        captureBtn.disabled = false;
        captureBtn.textContent = hi ? "फ़ोटो कैप्चर करें" : "Capture photo";
      } catch (err) {
        stopCamera();
        setUploadStatus(
          err && err.name === "NotAllowedError"
            ? (hi ? "कैमरा अनुमति अस्वीकृत हुई। कृपया अनुमति दें या 'फ़ोटो से अपलोड करें' चुनें।" : "Camera permission was denied. Allow camera access or choose Upload from photos.")
            : (hi ? "लाइव कैमरा उपलब्ध नहीं है। फ़ाइल/कैमरा चयन खोला जा रहा है…" : "Live camera preview unavailable; opening camera file picker…")
        );
        if (!err || err.name !== "NotAllowedError") {
          cameraFallbackInput.click();
        }
      }
    });

    document.getElementById("rec-camera-cancel").addEventListener("click", stopCamera);

    captureBtn.addEventListener("click", () => {
      if (!cameraReady || !cameraVideo.videoWidth || !cameraVideo.videoHeight) return;
      const canvas = document.createElement("canvas");
      canvas.width = cameraVideo.videoWidth;
      canvas.height = cameraVideo.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(cameraVideo, 0, 0);
      canvas.toBlob((blob) => {
        if (!blob) {
          setUploadStatus(hi ? "फ़ोटो कैप्चर विफल रहा। कृपया पुनः प्रयास करें।" : "Photo capture failed. Please retry.");
          return;
        }
        const photo = new File([blob], `camera-${Date.now()}.jpg`, { type: "image/jpeg" });
        addFiles([photo], hi ? "कैमरा" : "Camera");
        stopCamera();
      }, "image/jpeg", 0.9);
    });

    document.getElementById("rec-upload-save-btn").addEventListener("click", () => {
      if (!selectedFiles.length) return;
      const cat = document.getElementById("rec-upload-cat").value;
      const title = uploadTitleEl.value.trim() || selectedFiles[0].file.name.replace(/\.[^.]+$/, "") || "Health Document";
      const totalKb = Math.max(1, Math.round(selectedFiles.reduce((sum, item) => sum + item.file.size, 0) / 1024));
      const sources = Array.from(new Set(selectedFiles.map((item) => item.sourceLabel))).join(", ");
      const todayIso = new Date().toISOString().slice(0, 10);

      const previews = selectedFiles.map((item) => ({
        name: item.file.name,
        type: item.file.type || "",
        url: URL.createObjectURL(item.file)
      }));

      const tempId = "rec_" + Date.now();
      const newRecord = {
        id: tempId,
        profileId: p.id,
        category: cat,
        title,
        issuer: `Uploaded via ${sources}`,
        date: todayIso,
        encrypted: true,
        previews,
        defaultOpen: true,
        structured: {
          "Pages / Files": String(selectedFiles.length),
          "Total Size": `${totalKb} KB`
        },
        expiryWarning: false
      };
      DATA.vaultRecords.unshift(newRecord);

      if (isSupabaseSyncEnabled() && selectedFiles[0]) {
        const primaryFile = selectedFiles[0].file;
        const hasCamera = selectedFiles.some((item) => item.sourceLabel === "Camera" || item.sourceLabel === "कैमरा");
        const hasPhotos = selectedFiles.some((item) => item.sourceLabel === "Photos" || item.sourceLabel === "फ़ोटो");
        const inputMethod = hasCamera && hasPhotos ? "mixed" : hasCamera ? "camera" : "gallery";
        const docTypeMap = { prescription: "Prescription", report: "Report", insurance: "Insurance", disability: "Disability" };

        fileToBase64(primaryFile)
          .then((fileBase64) =>
            apiRequest("/api/vault", {
              method: "POST",
              body: JSON.stringify({
                title,
                docType: docTypeMap[cat] || "Report",
                inputMethod,
                pageCount: selectedFiles.length,
                fileName: primaryFile.name,
                mimeType: primaryFile.type || "image/jpeg",
                originalFilename: primaryFile.name,
                fileBase64
              })
            })
          )
          .then((res) => {
            if (res && res.supabase && res.record && res.record.id) {
              newRecord.id = res.record.id;
            }
          })
          .catch(() => {});
      }

      closeModal();
      render();
      showToast(hi ? "दस्तावेज़ एन्क्रिप्ट कर वॉल्ट में सहेजा गया!" : "Document encrypted and saved to Vault!");
    });

    const toggleManualBtn = document.getElementById("toggle-manual-record-btn");
    const manualPanel = document.getElementById("manual-record-fields");
    toggleManualBtn.addEventListener("click", () => {
      stopCamera();
      const isHidden = manualPanel.hidden;
      manualPanel.hidden = !isHidden;
      toggleManualBtn.setAttribute("aria-expanded", String(isHidden));
      if (isHidden) {
        document.getElementById("rec-cat").focus();
      }
    });

    document.getElementById("save-record-btn").addEventListener("click", () => {
      const cat = document.getElementById("rec-cat").value;
      const title = document.getElementById("rec-title").value.trim() || "Health Document";
      const a1 = document.getElementById("rec-attr1").value.trim() || "Verified";
      const a2 = document.getElementById("rec-attr2").value.trim() || "N/A";
      const exp = document.getElementById("rec-expiry").value || "2030-01-01";

      const structured =
        cat === "disability"
          ? {
              "UDID Number": a1,
              "Disability Percentage": a2,
              "Disability Type": "Locomotor / Assessed",
              "Validity / Expiry": exp
            }
          : {
              "Reference / ID": a1,
              "Key Value": a2,
              "Validity / Date": exp,
              "Encryption": "AES-256"
            };

      DATA.vaultRecords.unshift({
        id: "rec_" + Date.now(),
        profileId: p.id,
        category: cat,
        title,
        issuer: "Uploaded via Queueless Mobile",
        date: "2026-12-11",
        encrypted: true,
        structured,
        expiryWarning: false
      });

      closeModal();
      render();
      showToast("Encrypted structured record saved to Vault!");
    });
  }

  function openIntegrationModal(kind) {
    const p = getActiveProfile();
    const hi = state.lang === "hi";
    const integrations = getProfileIntegrations(p.id);
    const isDigi = kind === "digilocker";
    const current = isDigi ? integrations.digilocker : integrations.abha;

    if (isDigi) {
      const defaultHandle = (state.authUser && state.authUser.phoneNumber)
        ? `+91 ${state.authUser.phoneNumber}`
        : "98XXXXXX42";
      if (current.connected) {
        openModal(
          hi ? "DigiLocker कनेक्शन" : "DigiLocker Connection",
          `
          <div class="alert-banner alert-green">
            <div>
              <strong>${hi ? "DigiLocker जुड़ा हुआ है" : "DigiLocker is connected"}</strong>
              <div class="muted">${escapeHtml(p.name)} · ${escapeHtml(current.handle || defaultHandle)}</div>
            </div>
            <span class="badge badge-green">${hi ? "सक्रिय" : "Active"}</span>
          </div>
          <p class="muted" style="margin:0">${hi ? "आधार, UDID कार्ड और सत्यापित अस्पताल दस्तावेज़ आपके हेल्थ वॉल्ट में सिंक हैं।" : "Aadhaar, UDID card, and verified hospital documents are synced with your Health Vault."}</p>
          <div style="display:flex;gap:10px;flex-wrap:wrap">
            <button type="button" id="sync-digi-btn" class="btn btn-primary" style="flex:1">${hi ? "अभी सिंक करें" : "Sync Documents Now"}</button>
            <button type="button" id="disconnect-integration-btn" class="btn btn-outline">${hi ? "डिस्कनेक्ट करें" : "Disconnect"}</button>
          </div>
          `
        );
        document.getElementById("sync-digi-btn").addEventListener("click", () => {
          closeModal();
          showToast(hi ? "DigiLocker दस्तावेज़ सफलतापूर्वक सिंक किए गए" : "DigiLocker documents synced to Vault!");
        });
        document.getElementById("disconnect-integration-btn").addEventListener("click", () => {
          setProfileIntegration(p.id, "digilocker", { connected: false, handle: "", linkedAt: null });
          syncIntegrationToSupabase("digilocker_official", { connected: false });
          closeModal();
          render();
          showToast(hi ? "DigiLocker डिस्कनेक्ट किया गया" : "DigiLocker disconnected");
        });
        return;
      }

      openModal(
        hi ? "DigiLocker कनेक्ट करें" : "Connect DigiLocker",
        `
        <p class="muted" style="margin:0">${hi ? `${escapeHtml(p.name)} के लिए DigiLocker लिंक करें ताकि आधार, UDID और डिस्चार्ज सारांश सुरक्षित रूप से आयात किए जा सकें।` : `Link DigiLocker for ${escapeHtml(p.name)} to securely import Aadhaar, UDID, and hospital discharge summaries.`}</p>
        <div class="form-group">
          <label for="digi-handle-input">${hi ? "मोबाइल या आधार नंबर (DigiLocker)" : "DigiLocker Mobile or Aadhaar"}</label>
          <input id="digi-handle-input" class="form-control" type="text" value="${escapeHtml(defaultHandle)}" placeholder="10-digit mobile or 12-digit Aadhaar" />
        </div>
        <label style="display:flex;align-items:flex-start;gap:10px;font-size:0.88rem;cursor:pointer">
          <input type="checkbox" id="digi-consent-check" checked style="margin-top:3px;width:18px;height:18px;flex-shrink:0" />
          <span>${hi ? "मैं Queueless को केवल पढ़ने की सहमति से स्वास्थ्य दस्तावेज़ प्राप्त करने की अनुमति देता हूँ।" : "I authorize Queueless to fetch verified health & identity documents from DigiLocker (read-only consent)."}</span>
        </label>
        <button type="button" id="confirm-digi-btn" class="btn btn-primary btn-block">${hi ? "DigiLocker अधिकृत करें और जोड़ें" : "Authorize & Connect DigiLocker"}</button>
        `
      );
      document.getElementById("confirm-digi-btn").addEventListener("click", () => {
        const handle = document.getElementById("digi-handle-input").value.trim();
        const consent = document.getElementById("digi-consent-check").checked;
        if (!handle) {
          showToast(hi ? "कृपया मोबाइल या आधार नंबर दर्ज करें" : "Please enter a DigiLocker mobile or Aadhaar number");
          return;
        }
        if (!consent) {
          showToast(hi ? "कृपया DigiLocker सहमति चुनें" : "Please accept the DigiLocker consent checkbox");
          return;
        }
        setProfileIntegration(p.id, "digilocker", {
          connected: true,
          handle,
          linkedAt: new Date().toISOString()
        });
        syncIntegrationToSupabase("digilocker_official", {
          connected: true,
          providerSubject: handle,
          scopes: ["documents.read"]
        });
        closeModal();
        render();
        showToast(hi ? `${p.name} के लिए DigiLocker कनेक्ट हो गया` : `DigiLocker connected for ${p.name}`);
      });
      return;
    }

    const defaultAddress = `${p.name.toLowerCase().replace(/[^a-z0-9]+/g, ".").replace(/^\.|\.$/g, "")}@abdm`;
    if (current.connected) {
      openModal(
        hi ? "ABHA (ABDM हेल्थ ID) कनेक्शन" : "ABHA (ABDM Health ID)",
        `
        <div class="alert-banner alert-green">
          <div>
            <strong>${hi ? "ABHA प्रोफ़ाइल लिंक है" : "ABHA Profile Linked"}</strong>
            <div class="muted">${escapeHtml(current.abhaId || p.abhaId)} · ${escapeHtml(current.abhaAddress || defaultAddress)}</div>
          </div>
          <span class="badge badge-green">${hi ? "सत्यापित" : "Verified"}</span>
        </div>
        <p class="muted" style="margin:0">${hi ? "QR चेक-इन और बीमा क्लेम सत्यापन में आपका ABHA नंबर स्वतः साझा किया जाएगा।" : "Your ABHA ID is active for instant hospital counter check-in and paperless insurance claim verification."}</p>
        <button type="button" id="disconnect-integration-btn" class="btn btn-outline btn-block">${hi ? "ABHA डिस्कनेक्ट करें" : "Disconnect ABHA"}</button>
        `
      );
      document.getElementById("disconnect-integration-btn").addEventListener("click", () => {
        setProfileIntegration(p.id, "abha", { connected: false, abhaId: "", abhaAddress: "", linkedAt: null });
        syncIntegrationToSupabase("abdm", { connected: false });
        closeModal();
        render();
        showToast(hi ? "ABHA डिस्कनेक्ट किया गया" : "ABHA disconnected");
      });
      return;
    }

    openModal(
      hi ? "ABHA (ABDM हेल्थ ID) कनेक्ट करें" : "Connect ABHA (ABDM Health ID)",
      `
      <p class="muted" style="margin:0">${hi ? `${escapeHtml(p.name)} के लिए ABDM हेल्थ ID लिंक करें ताकि अस्पताल रिकॉर्ड और क्लेम तुरंत सत्यापित हों।` : `Link ${escapeHtml(p.name)}'s 14-digit ABHA number for zero-queue OPD check-in and ABDM consent sharing.`}</p>
      <div class="form-group">
        <label for="abha-id-input">${hi ? "14-अंकीय ABHA नंबर" : "14-digit ABHA Number"}</label>
        <input id="abha-id-input" class="form-control" type="text" value="${escapeHtml(p.abhaId)}" placeholder="14-XXXX-XXXX-XXXX" />
      </div>
      <div class="form-group">
        <label for="abha-addr-input">${hi ? "ABHA पता" : "ABHA Address"}</label>
        <input id="abha-addr-input" class="form-control" type="text" value="${escapeHtml(defaultAddress)}" placeholder="name@abdm" />
      </div>
      <label style="display:flex;align-items:flex-start;gap:10px;font-size:0.88rem;cursor:pointer">
        <input type="checkbox" id="abha-consent-check" checked style="margin-top:3px;width:18px;height:18px;flex-shrink:0" />
        <span>${hi ? "ABDM हेल्थ इंफॉर्मेशन एक्सचेंज सहमति सक्षम करें।" : "Enable ABDM Health Information Exchange consent for linked hospital visits."}</span>
      </label>
      <button type="button" id="confirm-abha-btn" class="btn btn-primary btn-block">${hi ? "सत्यापित करें और ABHA जोड़ें" : "Verify & Connect ABHA"}</button>
      `
    );
    document.getElementById("confirm-abha-btn").addEventListener("click", () => {
      const abhaId = document.getElementById("abha-id-input").value.trim();
      const abhaAddress = document.getElementById("abha-addr-input").value.trim() || defaultAddress;
      const consent = document.getElementById("abha-consent-check").checked;
      if (!abhaId) {
        showToast(hi ? "कृपया 14-अंकीय ABHA नंबर दर्ज करें" : "Please enter a valid 14-digit ABHA number");
        return;
      }
      if (!consent) {
        showToast(hi ? "कृपया ABDM सहमति स्वीकार करें" : "Please accept the ABDM consent checkbox");
        return;
      }
      setProfileIntegration(p.id, "abha", {
        connected: true,
        abhaId,
        abhaAddress,
        linkedAt: new Date().toISOString()
      });
      syncIntegrationToSupabase("abdm", {
        connected: true,
        providerSubject: abhaId,
        scopes: ["abdm.health_records"],
        metadata: { abhaAddress }
      });
      closeModal();
      render();
      showToast(hi ? `${p.name} के लिए ABHA कनेक्ट हो गया` : `ABHA Health ID connected for ${p.name}`);
    });
  }

  function openAddMemberModal() {
    openModal(
      "Add Family Member",
      `
      <div class="form-group">
        <label for="mem-name">Full Name</label>
        <input id="mem-name" class="form-control" type="text" placeholder="e.g., Sunita Sharma" />
      </div>
      <div class="form-group">
        <label for="mem-rel">Relation</label>
        <select id="mem-rel" class="form-control">
          <option value="Mother (Elderly Dependent)">Mother (Elderly Dependent)</option>
          <option value="Daughter (Dependent)">Daughter (Dependent)</option>
          <option value="Spouse (Adult)">Spouse (Adult — Self-Managed)</option>
        </select>
      </div>
      <div class="form-group">
        <label for="mem-age">Age</label>
        <input id="mem-age" class="form-control" type="number" value="68" min="0" max="115" />
      </div>
      <button type="button" id="save-member-btn" class="btn btn-primary btn-block">Create Linked Family Profile</button>
      `
    );

    document.getElementById("save-member-btn").addEventListener("click", () => {
      const name = document.getElementById("mem-name").value.trim() || "Sunita Sharma";
      const rel = document.getElementById("mem-rel").value;
      const age = parseInt(document.getElementById("mem-age").value, 10) || 68;
      const initials = name
        .split(" ")
        .map((w) => w[0])
        .join("")
        .slice(0, 2)
        .toUpperCase();
      const isAdultSelf = rel.includes("Adult");

      const newProfile = {
        id: "p_" + Date.now(),
        name,
        initials,
        relation: rel,
        age,
        gender: "Female",
        abhaId: `14-${Math.floor(1000 + Math.random() * 8999)}-${Math.floor(1000 + Math.random() * 8999)}-1102`,
        bloodGroup: "B+",
        incomeBracket: age >= 60 ? "Senior / Pensioner" : "Dependent",
        isDependent: !isAdultSelf,
        selfManaged: isAdultSelf,
        allergies: ["None recorded"],
        chronicConditions: [],
        consent: {
          qrReception: true,
          doctorVault: !isAdultSelf,
          schemeMatching: true,
          insurerVerify: !isAdultSelf
        }
      };

      DATA.profiles.push(newProfile);
      state.activeProfileId = newProfile.id;
      if (isSupabaseSyncEnabled()) {
        apiRequest("/api/family/members", {
          method: "POST",
          body: JSON.stringify({ fullName: name, abhaNumber: newProfile.abhaId })
        }).catch(() => {});
      }
      updateHeaderProfile();
      closeModal();
      render();
      showToast(`${name} added to Family Health Account!`);
    });
  }

  function renderProfileDrawer() {
    if (!profileDrawerInner) return;
    profileDrawerInner.innerHTML = `
      <div class="profile-drawer-list" role="menu" aria-label="Family profiles">
        ${DATA.profiles
          .map((p) => {
            const active = p.id === state.activeProfileId;
            return `
            <button type="button" class="profile-drawer-item ${active ? "active" : ""}" role="menuitemradio" aria-checked="${active}" data-drawer-profile="${p.id}">
              <span style="display:flex;align-items:center;gap:8px;min-width:0">
                <span class="avatar-dot" style="width:28px;height:28px;font-size:10px">${p.initials}</span>
                <span style="min-width:0">
                  <span style="display:block;font-weight:650;font-size:0.8rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${p.name}</span>
                  <span class="muted" style="display:block;font-size:0.68rem">${p.relation} • ${p.age} yrs</span>
                </span>
              </span>
              <span class="badge ${active ? "badge-blue" : "badge-green"}" style="font-size:0.68rem;padding:2px 8px">${active ? "Active" : "Switch"}</span>
            </button>`;
          })
          .join("")}
      </div>
    `;

    profileDrawerInner.querySelectorAll("[data-drawer-profile]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextId = btn.dataset.drawerProfile;
        if (nextId !== state.activeProfileId) {
          state.activeProfileId = nextId;
          updateHeaderProfile();
          render(!state.reduceMotion);
          showToast(`Switched to ${getActiveProfile().name}`);
        }
        setProfileDrawer(false);
      });
    });
  }

  function setProfileDrawer(open) {
    state.profileExpanded = open;
    if (open) renderProfileDrawer();
    profilePillBtn.classList.toggle("is-expanded", open);
    profilePillBtn.setAttribute("aria-expanded", String(open));
    profileDrawer.inert = !open;
    profileDrawer.classList.toggle("open", open);
    profileDrawer.setAttribute("aria-hidden", String(!open));
  }

  function toggleProfileDrawer() {
    setProfileDrawer(!state.profileExpanded);
  }

  function openProfileSwitcher() {
    toggleProfileDrawer();
  }

  // ---------------- MAIN RENDER & EVENT DELEGATION ----------------

  function switchTab(tab) {
    if (tab === "insurance") {
      window.location.assign("/health-claims/");
      return;
    }
    state.activeTab = tab;
    history.replaceState(null, "", tab === "home" ? "/" : "/#" + tab);
    document.querySelectorAll(".nav-item").forEach((btn) => {
      const isActive = btn.dataset.tab === (tab === "book" ? "home" : tab);
      btn.classList.toggle("active", isActive);
      if (isActive) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });
    const reduce = state.reduceMotion || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    clearTimeout(switchTab._t);
    if (reduce) { render(false); mainEl.scrollTop = 0; return; }
    mainEl.classList.add("leaving");
    switchTab._t = setTimeout(() => {
      mainEl.classList.remove("leaving");
      render(true);
      mainEl.scrollTop = 0;
    }, 200);
  }

  // Collapsible sections (vault records, consent settings) with smooth height animation
  function makeCollapsible(head, nodes, open) {
    const wrap = document.createElement("div");
    wrap.className = "collapse" + (open ? " open" : "");
    const inner = document.createElement("div");
    inner.className = "collapse-inner";
    wrap.appendChild(inner);
    nodes[0].parentNode.insertBefore(wrap, nodes[0]);
    nodes.forEach((n) => inner.appendChild(n));
    head.classList.add("collapse-head");
    head.setAttribute("role", "button");
    head.setAttribute("tabindex", "0");
    head.setAttribute("aria-expanded", String(!!open));
    head.insertAdjacentHTML("beforeend", '<svg class="chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>');
    const toggle = () => {
      const isOpen = wrap.classList.toggle("open");
      head.setAttribute("aria-expanded", String(isOpen));
    };
    head.addEventListener("click", toggle);
    head.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
    });
  }

  function enhanceCollapsibles() {
    mainEl.querySelectorAll("article.card > .kv-grid").forEach((kv) => {
      const head = kv.parentElement.firstElementChild;
      makeCollapsible(head, [kv], !!head.querySelector(".badge-amber") || kv.dataset.defaultOpen === "true");
    });
    mainEl.querySelectorAll("article.card > .divider").forEach((div) => {
      const art = div.parentElement;
      const head = div.nextElementSibling;
      const rows = Array.from(art.querySelectorAll(":scope > .toggle-row"));
      if (head && rows.length) makeCollapsible(head, rows, false);
    });
  }

  function render(animate = false) {
    let html = "";
    if (state.activeTab === "home") html = renderHome();
    else if (state.activeTab === "book") html = renderBook();
    else if (state.activeTab === "vault") html = renderVault();
    else if (state.activeTab === "schemes") html = renderSchemes();
    else if (state.activeTab === "settings") html = renderSettings();

    mainEl.classList.toggle("animate-in", animate && !state.reduceMotion);
    mainEl.dataset.page = state.activeTab;
    mainEl.innerHTML = html;
    mainEl.querySelectorAll('.chip:not([role="tab"])').forEach(chip => chip.setAttribute("aria-pressed", String(chip.classList.contains("active"))));
    attachViewListeners();
    enhanceCollapsibles();
  }

  function attachViewListeners() {
    mainEl.querySelectorAll("[data-goto]").forEach((el) => {
      el.addEventListener("click", () => switchTab(el.dataset.goto));
    });

    mainEl.querySelectorAll("[data-connect-integration]").forEach((el) => {
      el.addEventListener("click", () => openIntegrationModal(el.dataset.connectIntegration));
    });

    mainEl.querySelectorAll("[data-open-qr]").forEach((el) => {
      if (el.classList.contains("btn-white")) {
        el.addEventListener("pointerdown", () => {
          if (state.reduceMotion) return;
          el.classList.remove("is-swiping");
          void el.offsetWidth;
          el.classList.add("is-swiping");
        });
        el.addEventListener("animationend", () => el.classList.remove("is-swiping"));
      }
      el.addEventListener("click", () => openQrCheckInModal(el.dataset.openQr));
    });

    mainEl.querySelectorAll("[data-verify-insurer]").forEach((el) => {
      el.addEventListener("click", () => openInsurerVerifyModal(el.dataset.verifyInsurer));
    });

    // Schemes sub-tab switching & Document Demo / Gemini research listeners
    mainEl.querySelectorAll("[data-schemes-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (state.schemesTab === btn.dataset.schemesTab) return;
        state.schemesTab = btn.dataset.schemesTab;
        render(false);
      });
    });

    const schemesDocChecks = mainEl.querySelectorAll('input[name="schemes-doc-type"]');
    if (schemesDocChecks.length) {
      schemesDocChecks.forEach((cb) => {
        cb.addEventListener("change", () => {
          state.demoSelectedTypes = Array.from(mainEl.querySelectorAll('input[name="schemes-doc-type"]:checked')).map(el => el.value);
          state.demoSampleDocuments = [];
          const docResultsEl = document.getElementById("schemes-doc-results");
          if (docResultsEl) docResultsEl.innerHTML = "";
        });
      });
    }

    const schemesDocConsentEl = document.getElementById("schemes-doc-consent");
    if (schemesDocConsentEl) {
      schemesDocConsentEl.addEventListener("change", (e) => {
        state.demoDocConsent = e.target.checked;
      });
    }

    const schemesDocCreateBtn = document.getElementById("schemes-doc-create");
    if (schemesDocCreateBtn) {
      schemesDocCreateBtn.addEventListener("click", async (event) => {
        const hi = state.lang === "hi";
        const selected = Array.from(mainEl.querySelectorAll('input[name="schemes-doc-type"]:checked')).map(el => el.value);
        const consent = Boolean(document.getElementById("schemes-doc-consent")?.checked);
        const errorEl = document.getElementById("schemes-doc-error");
        state.demoSelectedTypes = selected;
        state.demoDocConsent = consent;
        if (errorEl) errorEl.hidden = true;

        if (!selected.length || !consent) {
          if (errorEl) {
            errorEl.textContent = hi ? "कम से कम एक श्रेणी चुनें और अनुमति दें।" : "Select at least one category and approve the sample request.";
            errorEl.hidden = false;
          }
          return;
        }

        const button = event.currentTarget;
        button.disabled = true;
        try {
          const response = await fetch("/api/demo/documents", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ selected, consent: true })
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || "Could not create samples.");
          state.demoSampleDocuments = result.documents;
          const docResultsEl = document.getElementById("schemes-doc-results");
          if (docResultsEl) docResultsEl.innerHTML = renderDemoDocCardsMarkup(result.documents, hi);
        } catch (error) {
          if (errorEl) {
            errorEl.textContent = error.message;
            errorEl.hidden = false;
          }
        } finally {
          button.disabled = false;
        }
      });
    }

    const schemesConsentEl = document.getElementById("schemes-gemini-consent");
    if (schemesConsentEl) {
      schemesConsentEl.addEventListener("change", (e) => {
        state.schemeResearchConsent = e.target.checked;
      });
    }

    const schemesResearchBtn = document.getElementById("schemes-gemini-research");
    if (schemesResearchBtn) {
      schemesResearchBtn.addEventListener("click", (e) => {
        const hi = state.lang === "hi";
        const selected = Array.from(mainEl.querySelectorAll('input[name="schemes-doc-type"]:checked')).map(el => el.value);
        const approved = Boolean(document.getElementById("schemes-gemini-consent")?.checked);
        state.demoSelectedTypes = selected;
        state.schemeResearchConsent = approved;
        const docsMatch = state.demoSampleDocuments.length === selected.length
          && selected.every(id => state.demoSampleDocuments.some(doc => doc.id === id));

        runSchemeResearchFlow({
          selectedTypes: selected,
          documents: docsMatch ? state.demoSampleDocuments : null,
          consent: approved,
          button: e.currentTarget,
          outputEl: document.getElementById("schemes-gemini-results"),
          hi,
          onDocumentsReady: (docs) => {
            const docResultsEl = document.getElementById("schemes-doc-results");
            if (docResultsEl) docResultsEl.innerHTML = renderDemoDocCardsMarkup(docs, hi);
          }
        });
      });
    }

    // Book tab listeners
    const searchInput = document.getElementById("hospital-search-input");
    if (searchInput) {
      searchInput.addEventListener("input", (e) => {
        state.hospitalQuery = e.target.value;
        render();
        const refocused = document.getElementById("hospital-search-input");
        if (refocused) {
          refocused.focus();
          refocused.setSelectionRange(refocused.value.length, refocused.value.length);
        }
      });
    }

    const nearMeBtn = document.getElementById("near-me-btn");
    if (nearMeBtn) {
      nearMeBtn.addEventListener("click", () => {
        state.hospitalFilter = "nearby";
        render();
        showToast("Showing hospitals within 5 km of New Delhi");
      });
    }

    mainEl.querySelectorAll("[data-hfilter]").forEach((el) => {
      el.addEventListener("click", () => {
        state.hospitalFilter = el.dataset.hfilter;
        render();
      });
    });

    mainEl.querySelectorAll("[data-book-hospital]").forEach((el) => {
      el.addEventListener("click", () =>
        openBookingModal(el.dataset.bookHospital, el.dataset.bookSlot)
      );
    });

    // Vault tab listeners
    mainEl.querySelectorAll("[data-vfilter]").forEach((el) => {
      el.addEventListener("click", () => {
        state.vaultFilter = el.dataset.vfilter;
        render();
      });
    });

    const addRecBtn = document.getElementById("add-record-btn");
    if (addRecBtn) addRecBtn.addEventListener("click", openAddRecordModal);

    const reqAccessBtn = document.getElementById("request-adult-access-btn");
    if (reqAccessBtn) {
      reqAccessBtn.addEventListener("click", () => {
        const p = getActiveProfile();
        p.accessGrantedByOwner = true;
        render();
        showToast(`Consent approved by ${p.name}`);
      });
    }

    // Settings & Look and Feel listeners
    const syncFontControls = () => {
      const pctEl = document.getElementById("settings-font-pct");
      const sliderEl = document.getElementById("settings-font-slider");
      if (pctEl) pctEl.textContent = `${Math.round(state.fontScale * 100)}%`;
      if (sliderEl) sliderEl.value = String(state.fontScale);
    };

    const setFontScale = (next) => {
      state.fontScale = Math.min(1.25, Math.max(0.88, +next.toFixed(2)));
      applyAppearance();
      savePrefs();
      syncFontControls();
    };

    const sFontInc = document.getElementById("settings-font-inc");
    if (sFontInc) sFontInc.addEventListener("click", () => setFontScale(state.fontScale + 0.06));

    const sFontDec = document.getElementById("settings-font-dec");
    if (sFontDec) sFontDec.addEventListener("click", () => setFontScale(state.fontScale - 0.06));

    const sFontReset = document.getElementById("settings-font-reset");
    if (sFontReset) {
      sFontReset.addEventListener("click", () => {
        setFontScale(1);
        showToast("Text size reset to 100%");
      });
    }

    const sFontSlider = document.getElementById("settings-font-slider");
    if (sFontSlider) {
      sFontSlider.addEventListener("input", (e) => setFontScale(parseFloat(e.target.value)));
    }

    const sReduceMotion = document.getElementById("setting-reduce-motion");
    if (sReduceMotion) {
      sReduceMotion.addEventListener("change", (e) => {
        state.reduceMotion = e.target.checked;
        applyAppearance();
        savePrefs();
        showToast(state.reduceMotion ? "Reduce motion enabled — animations disabled" : "Animations enabled");
      });
    }

    const sHighContrast = document.getElementById("setting-high-contrast");
    if (sHighContrast) {
      sHighContrast.addEventListener("change", (e) => {
        state.highContrast = e.target.checked;
        applyAppearance();
        savePrefs();
        showToast(state.highContrast ? "High contrast enabled" : "Standard contrast restored");
      });
    }

    const sCompactUi = document.getElementById("setting-compact-ui");
    if (sCompactUi) {
      sCompactUi.addEventListener("change", (e) => {
        state.compactUi = e.target.checked;
        applyAppearance();
        savePrefs();
        showToast(state.compactUi ? "Compact layout enabled" : "Comfortable layout enabled");
      });
    }

    const sWideLayout = document.getElementById("setting-wide-layout");
    if (sWideLayout) {
      sWideLayout.addEventListener("change", (e) => {
        state.wideLayout = e.target.checked;
        applyAppearance();
        savePrefs();
      });
    }

    mainEl.querySelectorAll("[data-theme-pick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.theme = btn.dataset.themePick;
        applyAppearance();
        savePrefs();
        mainEl.querySelectorAll("[data-theme-pick]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        showToast(`Theme updated: ${btn.textContent.trim()}`);
      });
    });

    // Account session listeners (inside Settings)
    const logoutBtn = document.getElementById("settings-logout-btn");
    if (logoutBtn) {
      logoutBtn.addEventListener("click", async () => {
        await apiRequest("/api/auth/logout", { method: "POST" }).catch(() => {});
        lockToAuthGate("login");
        showAuthBanner("You have been logged out.", "success");
      });
    }

    const setMpinForm = document.getElementById("settings-set-mpin-form");
    if (setMpinForm) {
      setMpinForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          const mpin = document.getElementById("settings-new-mpin").value;
          const res = await apiRequest("/api/auth/set-mpin", {
            method: "POST",
            body: JSON.stringify({ mpin })
          });
          state.authUser = res.user;
          render(false);
          showToast("MPIN saved for fast login!");
        } catch (err) {
          showToast(err.message);
        }
      });
    }

    // Family section listeners (inside Settings)
    const addMemberBtn = document.getElementById("add-member-btn");
    if (addMemberBtn) addMemberBtn.addEventListener("click", openAddMemberModal);

    mainEl.querySelectorAll("[data-switch-profile]").forEach((el) => {
      el.addEventListener("click", () => {
        state.activeProfileId = el.dataset.switchProfile;
        updateHeaderProfile();
        render();
        showToast(`Active profile: ${getActiveProfile().name}`);
      });
    });

    mainEl.querySelectorAll("[data-consent-profile]").forEach((el) => {
      el.addEventListener("change", () => {
        const prof = getProfileById(el.dataset.consentProfile);
        if (prof && !prof.selfManaged) {
          prof.consent[el.dataset.consentKey] = el.checked;
          if (isSupabaseSyncEnabled()) {
            apiRequest("/api/consents", {
              method: "POST",
              body: JSON.stringify({
                purpose: el.dataset.consentKey,
                status: el.checked ? "granted" : "revoked",
                scope: { profileName: prof.name }
              })
            }).catch(() => {});
          }
          showToast(`Updated consent for ${prof.name}`);
        }
      });
    });
  }

  // Global Chrome Listeners
  document.querySelectorAll("[data-header-lang]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextLang = btn.dataset.headerLang;
      if (nextLang === state.lang) return;
      state.lang = nextLang;
      savePrefs();
      applyStaticTranslations();
      render(false);
      showToast(state.lang === "hi" ? "भाषा हिन्दी में बदली गई" : "Language switched to English");
    });
  });

  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchTab(btn.dataset.tab);
    });
  });

  profilePillBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleProfileDrawer();
  });
  document.addEventListener("click", (e) => {
    if (state.profileExpanded && !e.target.closest(".app-header")) {
      setProfileDrawer(false);
    }
  });
  document.getElementById("modal-close-btn").addEventListener("click", closeModal);
  document.getElementById("switcher-close-btn").addEventListener("click", () => switcherModal.classList.remove("open"));
  modalOverlay.addEventListener("click", (e) => {
    if (e.target === modalOverlay) closeModal();
  });
  switcherModal.addEventListener("click", (e) => {
    if (e.target === switcherModal) switcherModal.classList.remove("open");
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (state.profileExpanded) setProfileDrawer(false);
    else if (switcherModal.classList.contains("open")) switcherModal.classList.remove("open");
    else if (modalOverlay.classList.contains("open")) closeModal();
  });

  // ---------------- ONE-TIME AUTHENTICATION (PHONE.EMAIL + MPIN) ----------------

  const phoneShellEl = document.getElementById("phone-shell");
  const authGateEl = document.getElementById("auth-gate");
  const authBannerEl = document.getElementById("auth-banner");
  const authLoginView = document.getElementById("auth-view-login");
  const authRegisterView = document.getElementById("auth-view-register");
  const authLangBtn = document.getElementById("auth-lang-btn");

  function escapeHtml(text) {
    return String(text || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function apiRequest(url, options = {}) {
    const res = await fetch(url, {
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function showAuthBanner(message, type = "error") {
    if (!authBannerEl) return;
    authBannerEl.textContent = message;
    authBannerEl.className = `auth-banner ${type}`;
  }

  function clearAuthBanner() {
    if (!authBannerEl) return;
    authBannerEl.textContent = "";
    authBannerEl.className = "auth-banner hidden";
  }

  function setAuthSubview(name) {
    clearAuthBanner();
    authLoginView.classList.toggle("hidden", name !== "login");
    authRegisterView.classList.toggle("hidden", name !== "register");
    const registrationMount = document.getElementById("pe-register-mount");
    if (name === "register") {
      modalBody.querySelector("#pe-login-mount, #pe-reset-mount")?.replaceChildren();
      mountPhoneEmailWidget(registrationMount.id, state.authConfig.phoneEmailClientId, true);
    } else {
      state.pendingRegistration = null;
      registrationMount.replaceChildren();
    }
  }

  function syncSignedInProfile(user) {
    state.authUser = user || null;
    const selfProfile = DATA.profiles.find((p) => p.id === "p_self");
    if (!selfProfile) return;
    if (user) {
      const fullName = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
      if (fullName) {
        selfProfile.name = fullName;
        selfProfile.initials = fullName
          .split(/\s+/)
          .map((w) => w[0])
          .join("")
          .slice(0, 2)
          .toUpperCase();
      }
      if (user.dob) {
        const dobDate = new Date(user.dob);
        if (!Number.isNaN(dobDate.getTime())) {
          const now = new Date();
          let age = now.getFullYear() - dobDate.getFullYear();
          const m = now.getMonth() - dobDate.getMonth();
          if (m < 0 || (m === 0 && now.getDate() < dobDate.getDate())) age--;
          if (age >= 0 && age <= 120) selfProfile.age = age;
          selfProfile.dob = user.dob;
        }
      }
    }
  }

  function enterAppWithUser(user) {
    syncSignedInProfile(user);
    const requestedTab = location.hash.slice(1);
    const destination = ["vault", "schemes", "settings", "book"].includes(requestedTab) ? requestedTab : "home";
    phoneShellEl.classList.remove("auth-checking", "auth-locked");
    authGateEl.classList.add("hidden");
    updateHeaderProfile();
    applyStaticTranslations();
    if (authLangBtn) authLangBtn.textContent = state.lang === "en" ? "हिन्दी" : "English";
    switchTab(destination);
    hydrateFromSupabase();
  }

  function lockToAuthGate(subview = "login") {
    state.authUser = null;
    setProfileDrawer(false);
    closeModal();
    switcherModal.classList.remove("open");
    phoneShellEl.classList.remove("auth-checking");
    phoneShellEl.classList.add("auth-locked");
    authGateEl.classList.remove("hidden");
    setAuthSubview(subview);
    applyStaticTranslations();
    if (authLangBtn) authLangBtn.textContent = state.lang === "en" ? "हिन्दी" : "English";
  }

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function playPhoneButtonSuccess() {
    const buttonId = state.phonePurpose === "register" ? "auth-reg-submit" : "pe-custom-login-btn";
    const btn = document.getElementById(buttonId);
    if (!btn) return;
    if (state.reduceMotion) {
      btn.classList.remove("is-loading", "is-circle-done");
      btn.classList.add("is-success");
      await wait(300);
      return;
    }
    btn.classList.remove("is-loading");
    btn.classList.add("is-circle-done");
    await wait(500);
    btn.classList.remove("is-circle-done");
    btn.classList.add("is-success");
    await wait(950);
  }

  function resetPhoneButton() {
    const buttonId = state.phonePurpose === "register" ? "auth-reg-submit" : "pe-custom-login-btn";
    const btn = document.getElementById(buttonId);
    if (!btn) return;
    btn.classList.remove("is-loading", "is-circle-done", "is-success");
  }

  function launchPhoneEmail(mount, customBtn) {
    if (["is-loading", "is-circle-done", "is-success"].some((className) => customBtn.classList.contains(className))) {
      return false;
    }
    const peBtn = mount.querySelector("#btn_ph_login");
    if (!peBtn) {
      showToast("Loading Phone.email OTP...");
      return false;
    }

    customBtn.classList.add("is-loading");
    state.pePopupVerifying = false;
    window.addEventListener("focus", () => {
      setTimeout(() => {
        if (!state.pePopupVerifying && customBtn.isConnected) customBtn.classList.remove("is-loading");
      }, 1500);
    }, { once: true });

    peBtn.click();
    return true;
  }

  function mountPhoneEmailWidget(mountId, clientId, registration = false) {
    const mount = document.getElementById(mountId);
    if (!mount || (!clientId && !registration)) return;
    mount.innerHTML = `
      ${clientId ? `<div class="pe-hidden-widget" aria-hidden="true">
        <div class="pe_signin_button" data-client-id="${escapeHtml(clientId)}"></div>
      </div>` : ""}
      <button class="pe-morph-btn" ${registration
        ? 'id="auth-reg-submit" type="submit" form="auth-register-form"'
        : 'id="pe-custom-login-btn" type="button"'}>
        <span class="pe-morph-btn__label">
          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.01-.24c1.12.37 2.33.57 3.58.57a1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.61 21 3 13.39 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.46.57 3.58a1 1 0 0 1-.25 1.01l-2.2 2.2Z"/>
          </svg>
          <span>Sign in With Phone</span>
        </span>
        <span class="pe-morph-btn__spinner" aria-hidden="true"></span>
        <span class="pe-morph-btn__success" aria-hidden="true">Successful</span>
      </button>
    `;

    if (!registration) {
      const customBtn = mount.querySelector("#pe-custom-login-btn");
      customBtn.addEventListener("click", () => launchPhoneEmail(mount, customBtn));
    }
    if (!clientId) return;

    const oldScript = document.getElementById("pe-signin-script");
    if (oldScript) oldScript.remove();
    const script = document.createElement("script");
    script.id = "pe-signin-script";
    script.src = "https://www.phone.email/sign_in_button_v1.js";
    script.async = true;
    mount.appendChild(script);
  }

  function renderClientIdSetupBlock() {
    return `
      <form id="pe-setup-form" style="display:flex;flex-direction:column;gap:10px">
        <div class="alert-banner alert-blue">
          <span>ℹ️</span>
          <div style="font-size:0.82rem">Enter your <strong>Phone.email Client ID</strong> from <code>admin.phone.email</code> to enable live SMS OTP verification.</div>
        </div>
        <div class="form-group">
          <label for="pe-client-id-input">Phone.email Client ID</label>
          <input id="pe-client-id-input" type="text" class="form-control" placeholder="e.g. 11451901254713599254" required />
        </div>
        <button type="submit" class="btn btn-primary btn-block">Save Client ID &amp; Load OTP Widget</button>
      </form>
    `;
  }

  function canConfigurePhoneEmailLocally() {
    return ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname);
  }

  function renderPhoneEmailAdminNotice() {
    return `<div class="alert-banner alert-blue"><span>ℹ️</span><div>Phone.email sign-in isn't configured yet. An administrator must add a valid <code>PHONE_EMAIL_CLIENT_ID</code> in Vercel Project Settings → Environment Variables.</div></div>`;
  }

  function bindClientIdSetupForm(onSaved) {
    const form = document.getElementById("pe-setup-form");
    if (!form) return;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const clientId = document.getElementById("pe-client-id-input").value.trim();
      try {
        const res = await apiRequest("/api/setup/phone-email", {
          method: "POST",
          body: JSON.stringify({ clientId })
        });
        state.authConfig.phoneEmailClientId = res.phoneEmailClientId;
        state.authConfig.phoneEmailConfigured = true;
        onSaved(res.phoneEmailClientId);
      } catch (err) {
        closeModal();
        showAuthBanner(err.message, "error");
      }
    });
  }

  function openOtpModal() {
    state.phonePurpose = "login";
    const clientId = state.authConfig.phoneEmailClientId;
    openModal(
      "One-Time Login with OTP",
      `
      <div style="display:flex;flex-direction:column;gap:12px">
        ${
          clientId
            ? `<div class="muted">Verify your mobile number via Phone.email. Your session stays active for 24 hours.</div>
               <div id="pe-login-mount" class="pe-mount-box"></div>`
          : `${canConfigurePhoneEmailLocally() ? renderClientIdSetupBlock() : renderPhoneEmailAdminNotice()}
               <div id="pe-login-mount" class="pe-mount-box hidden"></div>`
        }
      </div>
      `
    );
    if (clientId) {
      mountPhoneEmailWidget("pe-login-mount", clientId);
    } else if (canConfigurePhoneEmailLocally()) {
      bindClientIdSetupForm((savedId) => {
        const form = document.getElementById("pe-setup-form");
        if (form) form.remove();
        const mount = document.getElementById("pe-login-mount");
        mount.classList.remove("hidden");
        mountPhoneEmailWidget("pe-login-mount", savedId);
      });
    }
  }

  function openForgotMpinModal() {
    state.phonePurpose = "reset_mpin";
    const clientId = state.authConfig.phoneEmailClientId;
    openModal(
      "Reset MPIN",
      `
      <div style="display:flex;flex-direction:column;gap:12px">
        <div class="form-group">
          <label for="reset-new-mpin">New MPIN (4-6 digits)</label>
          <input id="reset-new-mpin" type="password" inputmode="numeric" maxlength="6" class="form-control" placeholder="Enter new 4-6 digit MPIN" required />
        </div>
        ${
          clientId
            ? `<div class="muted">Enter your new MPIN above, then verify your phone number via Phone.email to reset it.</div>
               <div id="pe-reset-mount" class="pe-mount-box"></div>`
          : `${canConfigurePhoneEmailLocally() ? renderClientIdSetupBlock() : renderPhoneEmailAdminNotice()}
               <div id="pe-reset-mount" class="pe-mount-box hidden"></div>`
        }
      </div>
      `
    );
    if (clientId) {
      mountPhoneEmailWidget("pe-reset-mount", clientId);
    } else if (canConfigurePhoneEmailLocally()) {
      bindClientIdSetupForm((savedId) => {
        const form = document.getElementById("pe-setup-form");
        if (form) form.remove();
        const mount = document.getElementById("pe-reset-mount");
        mount.classList.remove("hidden");
        mountPhoneEmailWidget("pe-reset-mount", savedId);
      });
    }
  }

  window.phoneEmailListener = async function (userObj) {
    if (state.pePopupVerifying) return;
    if (state.phonePurpose === "register" && !state.pendingRegistration) return;
    const userJsonUrl = userObj && userObj.user_json_url;
    if (!userJsonUrl) {
      resetPhoneButton();
      showAuthBanner("Phone.email did not return a user_json_url.", "error");
      return;
    }
    state.pePopupVerifying = true;

    try {
      if (state.phonePurpose === "reset_mpin") {
        const newMpinInput = document.getElementById("reset-new-mpin");
        const newMpin = newMpinInput ? newMpinInput.value.trim() : "";
        if (!/^\d{4,6}$/.test(newMpin)) {
          resetPhoneButton();
          showAuthBanner("Enter a 4-6 digit New MPIN before completing OTP verification.", "error");
          return;
        }
        const res = await apiRequest("/api/auth/reset-mpin", {
          method: "POST",
          body: JSON.stringify({ user_json_url: userJsonUrl, newMpin })
        });
        await playPhoneButtonSuccess();
        closeModal();
        showAuthBanner(res.message || "MPIN reset successfully.", "success");
        return;
      }

      if (state.phonePurpose === "register") {
        const reg = state.pendingRegistration;
        const result = await apiRequest("/api/auth/register", {
          method: "POST",
          body: JSON.stringify({
            ...reg,
            user_json_url: userJsonUrl
          })
        });
        state.pendingRegistration = null;
        document.getElementById("auth-register-form").reset();
        await playPhoneButtonSuccess();
        closeModal();
        enterAppWithUser(result.user);
        showToast("Phone verified! Queueless account created.");
        return;
      }

      const result = await apiRequest("/api/auth/verify-phone", {
        method: "POST",
        body: JSON.stringify({ user_json_url: userJsonUrl })
      });
      await playPhoneButtonSuccess();
      closeModal();
      enterAppWithUser(result.user);
      showToast("Phone verified! Signed in for 24 hours.");
    } catch (err) {
      resetPhoneButton();
      closeModal();
      showAuthBanner(err.message, "error");
    } finally {
      if (state.phonePurpose === "register") state.pendingRegistration = null;
      state.pePopupVerifying = false;
    }
  };

  if (authLangBtn) {
    authLangBtn.addEventListener("click", () => {
      state.lang = state.lang === "en" ? "hi" : "en";
      savePrefs();
      applyStaticTranslations();
      authLangBtn.textContent = state.lang === "en" ? "हिन्दी" : "English";
    });
  }

  document.getElementById("auth-toggle-mpin").addEventListener("click", () => {
    const input = document.getElementById("auth-login-mpin");
    input.type = input.type === "password" ? "text" : "password";
  });

  document.getElementById("auth-login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    clearAuthBanner();
    const btn = document.getElementById("auth-login-submit");
    btn.disabled = true;
    try {
      const phoneNumber = document.getElementById("auth-login-mobile").value;
      const mpin = document.getElementById("auth-login-mpin").value;
      const result = await apiRequest("/api/auth/login-mpin", {
        method: "POST",
        body: JSON.stringify({ phoneNumber, mpin })
      });
      enterAppWithUser(result.user);
      showToast(`Namaste, ${[result.user.firstName, result.user.lastName].filter(Boolean).join(" ")}`);
    } catch (err) {
      showAuthBanner(err.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("auth-otp-btn").addEventListener("click", openOtpModal);
  document.getElementById("auth-forgot-btn").addEventListener("click", openForgotMpinModal);
  document.getElementById("auth-go-register").addEventListener("click", () => setAuthSubview("register"));
  document.getElementById("auth-back-login").addEventListener("click", () => setAuthSubview("login"));

  const registrationDob = document.getElementById("auth-reg-dob");
  const registrationDobPicker = document.getElementById("auth-reg-dob-picker");
  const registrationMpin = document.getElementById("auth-reg-mpin");

  function registrationDobAsIso() {
    const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(registrationDob.value.trim());
    return match ? `${match[3]}-${match[2]}-${match[1]}` : "";
  }

  const today = new Date();
  registrationDobPicker.max = [
    today.getFullYear(),
    String(today.getMonth() + 1).padStart(2, "0"),
    String(today.getDate()).padStart(2, "0")
  ].join("-");

  registrationDob.addEventListener("input", (event) => {
    const sanitized = registrationDob.value.replace(/[^\d-]/g, "").slice(0, 10);
    const formatted = event.inputType?.startsWith("delete")
      ? sanitized
      : sanitized.replace(/^(\d{2})(\d{2})(\d{4})$/, "$1-$2-$3");
    if (registrationDob.value !== formatted) registrationDob.value = formatted;
    registrationDobPicker.value = registrationDobAsIso();
  });

  registrationDob.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      registrationMpin.focus();
    }
  });

  function openRegistrationDobPicker(event) {
    if (typeof registrationDobPicker.showPicker !== "function") return;
    try {
      registrationDobPicker.showPicker();
      event.preventDefault();
    } catch (_) {
      // Keep the browser's default date control available.
    }
  }

  registrationDobPicker.addEventListener("click", openRegistrationDobPicker);
  registrationDobPicker.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") openRegistrationDobPicker(event);
  });
  registrationDobPicker.addEventListener("change", () => {
    if (!registrationDobPicker.validity.valid || !registrationDobPicker.value) return;
    registrationDob.value = registrationDobPicker.value.split("-").reverse().join("-");
    registrationMpin.focus();
  });

  document.getElementById("auth-register-form").addEventListener("submit", (e) => {
    e.preventDefault();
    clearAuthBanner();
    const firstName = document.getElementById("auth-reg-first").value.trim();
    const lastName = document.getElementById("auth-reg-last").value.trim();
    const dob = registrationDobAsIso();
    const mpin = registrationMpin.value.trim();

    if (!firstName) {
      showAuthBanner("First name is required.", "error");
      return;
    }
    registrationDobPicker.value = dob;
    if (!dob || registrationDobPicker.value !== dob || !registrationDobPicker.validity.valid) {
      showAuthBanner("Please enter a valid date of birth.", "error");
      return;
    }
    if (!/^\d{4,6}$/.test(mpin)) {
      showAuthBanner("Create a 4 to 6 digit numeric MPIN.", "error");
      return;
    }

    const mount = document.getElementById("pe-register-mount");
    if (!state.authConfig.phoneEmailClientId && canConfigurePhoneEmailLocally()) {
      openModal("Set up Phone.email", renderClientIdSetupBlock());
      bindClientIdSetupForm((savedId) => {
        closeModal();
        mountPhoneEmailWidget(mount.id, savedId, true);
      });
      return;
    }
    if (!state.authConfig.phoneEmailClientId) {
      showAuthBanner("Phone.email sign-in isn't configured. An administrator must add PHONE_EMAIL_CLIENT_ID in Vercel Project Settings → Environment Variables.", "error");
      return;
    }

    const button = document.getElementById("auth-reg-submit");
    if (state.pePopupVerifying || button.classList.contains("is-loading") || button.classList.contains("is-success")) return;
    state.phonePurpose = "register";
    state.pendingRegistration = { firstName, lastName, dob, mpin };
    if (!launchPhoneEmail(mount, button)) state.pendingRegistration = null;
  });

  // Init
  async function init() {
    loadPrefs();
    loadIntegrations();
    applyAppearance();
    applyStaticTranslations();
    if (authLangBtn) authLangBtn.textContent = state.lang === "en" ? "हिन्दी" : "English";

    try {
      state.authConfig = await apiRequest("/api/config");
      const session = await apiRequest("/api/auth/session");
      if (session.authenticated && session.user) {
        enterAppWithUser(session.user);
      } else {
        lockToAuthGate("login");
      }
    } catch (_) {
      lockToAuthGate("login");
      showAuthBanner("Could not reach Queueless login server. Start with: node server.js", "error");
    }
  }

  init();
})();
