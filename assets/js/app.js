"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const cloneTemplate = (name) => $(name + "-template").content.cloneNode(true);
  const addBookButton = $("add");
  let lastLibrarySearch = "";
  function setSearchText(value) {
    const input = $("search");
    if (input.value !== value) input.value = value;
    $("library-search-clear").hidden = !value;
  }
  const config = window.LIBRARY_CONFIG;
  const appName = "Anna’s Annals";
  const appRoot = new URL(".", window.location.href);
  const mainRoutes = {
    scan: { path: "check", link: "mode-scan" },
    library: { path: "library", link: "mode-library" },
    loans: { path: "loans", link: "mode-loans" },
    settings: { path: "settings", link: "settings-open" },
  };
  const scrollTopButton = $("scroll-top");
  window.addEventListener(
    "scroll",
    () => {
      const hidden = window.scrollY < 300;
      if (scrollTopButton.hidden !== hidden) scrollTopButton.hidden = hidden;
    },
    { passive: true },
  );
  scrollTopButton.addEventListener("click", () =>
    window.scrollTo({ top: 0, behavior: "smooth" }),
  );

  // Google Sheets columns
  const scope = "https://www.googleapis.com/auth/drive.file";
  const headers = [
    "id",
    "isbn",
    "title",
    "author",
    "language",
    "notes",
    "created_at",
    "publisher",
    "publication_year",
    "shelf_location",
    "category",
    "description",
    "series_name",
    "volume_number",
    "pages",
    "updated_at",
    "illustrator",
  ];
  const preferredHeaders = [
    "title",
    "author",
    "illustrator",
    "series_name",
    "volume_number",
    "isbn",
    "publisher",
    "publication_year",
    "category",
    "language",
    "pages",
    "shelf_location",
    "description",
    "notes",
    "id",
    "created_at",
    "updated_at",
  ];
  const bookValuesPath = "/values/" + encodeURIComponent("'Books'!A:ZZ");
  let sheetHeaders = [],
    headerFrozen = false;
  function column(index) {
    let number = index + 1;
    let letters = "";
    while (number > 0) {
      number--;
      letters = String.fromCharCode(65 + (number % 26)) + letters;
      number = Math.floor(number / 26);
    }
    return letters;
  }
  function readHeaders(row) {
    const names = row || [];
    const positions = new Map();
    names.forEach((name, index) => {
      if (name)
        positions.set(name, [...(positions.get(name) || []), column(index)]);
    });
    const duplicates = [...positions].filter(([, cols]) => cols.length > 1);
    if (duplicates.length)
      throw new Error(
        "Duplicate column headers: " +
          duplicates
            .map(
              ([name, cols]) => "“" + name + "” in columns " + cols.join(", "),
            )
            .join("; ") +
          ". Rename or remove the duplicate headers in the Sheet, then refresh.",
      );
    for (const key of ["id", "title"])
      if (!names.includes(key))
        throw new Error("Missing required column: " + key);
    return names;
  }
  function missingHeaders() {
    return headers.filter((key) => !sheetHeaders.includes(key));
  }
  function desiredOrder(names) {
    return [
      ...preferredHeaders.filter((key) => names.includes(key)),
      ...names.filter((key) => !headers.includes(key)),
    ];
  }
  function needsUpdate() {
    return (
      !headerFrozen ||
      missingHeaders().length > 0 ||
      JSON.stringify(sheetHeaders) !==
        JSON.stringify(desiredOrder(sheetHeaders))
    );
  }
  function record(row, names) {
    const values = Object.fromEntries(
      names
        .map((key, index) => [key, String(row[index] ?? "")])
        .filter(([key]) => key),
    );
    for (const key of headers) if (!(key in values)) values[key] = "";
    return values;
  }

  // Saved preferences and session state
  const storageKey = "annas-annals-sheet-id";
  const sheetNameKey = "annas-annals-sheet-name";
  const sessionKey = "annas-annals-google-session";
  const expiredSheetKey = "annas-annals-expired-sheet";
  const rememberAccountKey = "annas-annals-remember-google-account";
  const reconnectAccountKey = "annas-annals-google-reconnect-account";
  const cacheKey = "annas-annals-catalog-snapshot";
  const loanCacheKey = "annas-annals-loans-snapshot";
  const editAccessKey = "annas-annals-edit-access";
  let token = "",
    sheetId = "",
    books = [],
    pickerReady = false,
    busy = false,
    creatingLibrary = false,
    libraryWidth = headers.length;
  const writesBlocked = () => busy || creatingLibrary;
  let rememberedSheet = "",
    rememberedSheetName = "";
  let catalogNavigation = null;
  let editingBook = null,
    duplicatesMode = false,
    sortField = "",
    sortDirection = 1;
  let connectionAttempt = 0;
  let reconnecting = false;
  let reconnectWithAccountChooser = false;
  let sessionExpiresAt, sessionExpiryTimer;
  let sessionExpired = false;
  const expiredSessionMessage =
    "Google authorization expired. Reconnect to your library.";
  const loansEnabledKey = "annas-annals-show-loans";
  let loansEnabled = true;
  try {
    loansEnabled = localStorage.getItem(loansEnabledKey) !== "false";
  } catch {}
  $("show-loans").checked = loansEnabled;
  $("mode-loans").hidden = !loansEnabled;
  $("mode-toggle").classList.toggle("loans-disabled", !loansEnabled);
  const fallbackCoverStorageKey = "annas-annals-show-fallback-covers";
  let showFallbackCovers = true;
  try {
    showFallbackCovers =
      localStorage.getItem(fallbackCoverStorageKey) !== "false";
  } catch {}
  $("show-fallback-covers").checked = showFallbackCovers;
  try {
    rememberedSheet = localStorage.getItem(storageKey) || "";
    sessionExpired = Boolean(
      rememberedSheet &&
        localStorage.getItem(expiredSheetKey) === rememberedSheet,
    );
  } catch {}
  rememberedSheetName = readRememberedSheetName(rememberedSheet);
  function remembersGoogleAccount() {
    try {
      return localStorage.getItem(rememberAccountKey) !== "false";
    } catch {
      return false;
    }
  }
  $("remember-google-account").checked = remembersGoogleAccount();
  const scanner = createLibraryScanner();
  const checkScanner = createLibraryScanner("check-qr-reader");
  const scanGuidance = $("check-guidance")
    .textContent.trim()
    .replace(/\s+/g, " ");
  const compactLayout = window.matchMedia?.("(max-width: 700px)");
  let mainView,
    libraryConnected = false,
    canEdit = false,
    checkSequence = 0;
  let showEditingTools = false;
  let keepBookEditVisible = false;
  let checkingEditAccess = true;
  let lendingTarget,
    lendingMetadata,
    lendingData = null,
    lendingRead,
    lendingWrite;
  let lendingError = "",
    lendingNotice = "";
  const loansView = createLoanView({
    connect: () => setMainView("library"),
    enable: () =>
      changeLending(async (targetApi, _metadata, target) => {
        const metadata = await loanSheet.enable(targetApi);
        if (isLendingTargetCurrent(target)) applyLendingMetadata(metadata);
      }, "Lending enabled."),
    checkout: (loan) =>
      changeLending(
        (targetApi, metadata) =>
          loanSheet.checkout(targetApi, metadata, { ...loan, now: new Date() }),
        "Book checked out.",
        true,
      ),
    returnLoan: (loan) =>
      changeLending(
        (targetApi, metadata) =>
          loanSheet.returnLoan(targetApi, metadata, {
            id: loan.id,
            bookId: loan.bookId,
            now: new Date(),
          }),
        "Return recorded.",
      ),
    openBook: showDetails,
    assignId: assignDetailsId,
  });
  let pendingHeaderUpdate;
  const headerStatus = $("status");
  const updateAppButton = $("update-app");
  const appUpdateFeedback = $("app-update-feedback");
  const catalogUpdateTime = new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  const status = (message, refreshing = false) => {
    if (message && !token) return;
    pendingHeaderUpdate = undefined;
    headerStatus.classList.toggle("is-refreshing", refreshing);
    headerStatus.textContent = message;
    renderLending();
  };
  function connectionStatus(message) {
    if (libraryConnected) {
      status(message);
      return;
    }
    const feedback = $(
      {
        library: "connect-status",
        scan: "check-status",
        loans: "loans-status",
        settings: "settings-connect-status",
      }[mainView],
    );
    feedback.textContent = message;
    feedback.hidden = false;
  }
  function updateLibraryCount() {
    const count = $("library-count");
    count.textContent =
      books.length.toLocaleString("en-US") +
      (books.length === 1 ? " Book" : " Books");
    count.hidden = false;
  }
  function isCatalogRefreshing() {
    return (
      !pendingHeaderUpdate && headerStatus.classList.contains("is-refreshing")
    );
  }
  const formStatus = (message) => {
    $("form-status").textContent = message;
  };
  function message(error) {
    return error?.message || "Something went wrong. Please try again.";
  }

  // Library connection and session
  function updateConnect() {
    const title = reconnecting
      ? "Reconnecting…"
      : rememberedSheet
        ? "Reconnect to " + (rememberedSheetName || "Google Sheet")
        : "Connect Google Sheet";
    const subtitle = reconnecting
      ? "Opening your Google Sheet."
      : sessionExpired
        ? "Google authorization expired."
        : !rememberedSheet
          ? "Choose a spreadsheet from Google Drive."
          : rememberedSheetName
            ? "Sign in to reopen your library."
            : "Sign in to reopen your last library.";
    $("signin-title").textContent = title;
    $("signin-subtitle").textContent = subtitle;
    $("signin").setAttribute("aria-busy", String(reconnecting));
    $("scan-start").setAttribute("aria-busy", String(reconnecting));
    if (!libraryConnected) {
      $("scan-start-title").textContent = title;
      $("scan-start-subtitle").textContent = subtitle;
    }
    for (const id of ["choose-sheet", "expire-session"]) {
      $(id).disabled = !libraryConnected;
    }
    $("disconnect").disabled = !libraryConnected && !rememberedSheet;
    renderLending();
  }
  function setReconnecting(value) {
    reconnecting = value;
    updateConnect();
  }
  function readRememberedSheetName(id) {
    if (!id) return "";
    try {
      const saved = JSON.parse(localStorage.getItem(sheetNameKey) || "null");
      if (saved?.id === id && typeof saved.name === "string")
        return saved.name.trim();
    } catch {}
    return "";
  }
  function rememberSheet(id, title) {
    if (id !== rememberedSheet) rememberedSheetName = "";
    rememberedSheet = id;
    if (id && typeof title === "string" && title.trim())
      rememberedSheetName = title.trim();
    try {
      if (id) localStorage.setItem(storageKey, id);
      else {
        localStorage.removeItem(storageKey);
        localStorage.removeItem(reconnectAccountKey);
      }
      if (id && rememberedSheetName)
        localStorage.setItem(
          sheetNameKey,
          JSON.stringify({ id, name: rememberedSheetName }),
        );
      else localStorage.removeItem(sheetNameKey);
    } catch {}
    updateConnect();
  }
  function setLibraryLinkLabel(title) {
    const link = $("library-link");
    const name = typeof title === "string" ? title.trim() : "";
    link.textContent = name || appName;
    link.title = name
      ? "Open “" + name + "” in Google Sheets (opens in a new tab)"
      : "Open the library in Google Sheets (opens in a new tab)";
  }
  function setLibraryConnected(connected) {
    libraryConnected = connected;
    updateDisplayStatus();
    $("connect").hidden = connected;
    updateConnect();
    $("header-meta").hidden = !connected && !appUpdateFeedback.textContent;
    for (const id of ["catalog-content"]) {
      $(id).hidden = !connected;
    }
    for (const id of ["duplicates-toggle", "export-csv"]) {
      $(id).disabled = !connected;
    }
    $("search").disabled = !connected;
    const sort = $("library-sort");
    sort.disabled = !connected;
    for (const id of [
      "check-isbn-open",
      "check-isbn",
      "check-photo-open",
      "check-photo",
    ]) {
      $(id).disabled = !connected;
    }
    updateScanButton();
    if (!connected) {
      $("import-open").disabled = true;
      $("import-open").classList.remove("awaiting-edit-access");
      updateLibraryTools();
      sort.value = "";
      addBookButton.classList.remove("awaiting-edit-access");
      addBookButton.hidden = false;
      addBookButton.disabled = true;
    }
  }
  function showDisconnectedView() {
    setLibraryConnected(false);
    renderMainView();
  }
  function showLibrary() {
    reconnectWithAccountChooser = false;
    setSessionExpired(false);
    setLibraryConnected(true);
    checkPermission();
    const link = $("library-link");
    link.href =
      "https://docs.google.com/spreadsheets/d/" +
      encodeURIComponent(sheetId) +
      "/edit";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    $("connect-status").hidden = true;
    $("settings-connect-status").hidden = true;
    $("check-status").textContent = "";
    renderMainView();
    rememberReconnectAccount();
  }
  updateConnect();
  function clearSession({ removeSavedSession = true, expired = false } = {}) {
    connectionAttempt++;
    reconnecting = false;
    canEdit = false;
    checkingEditAccess = true;
    clearTimeout(sessionExpiryTimer);
    sessionExpiresAt = undefined;
    if (expired || !rememberedSheet) setSessionExpired(expired);
    try {
      if (removeSavedSession) localStorage.removeItem(sessionKey);
    } catch {}
    try {
      sessionStorage.removeItem(cacheKey);
      sessionStorage.removeItem(loanCacheKey);
      sessionStorage.removeItem(editAccessKey);
    } catch {}
    token = "";
    sheetId = "";
    books = [];
    sheetHeaders = [];
    libraryDisplay = null;
    updateDisplayStatus();
    configureDisplay();
    resetLending();
    duplicatesMode = false;
    setSearchText("");
    $("check-isbn").value = "";
    $("all-books").hidden = true;
    $("library-count").hidden = true;
    status("");
    $("connect-status").hidden = true;
    const link = $("library-link");
    link.textContent = "No connected library";
    link.setAttribute("href", "#connect");
    for (const attribute of ["target", "rel", "title"])
      link.removeAttribute(attribute);
    $("books").replaceChildren();
    $("catalog-rows").replaceChildren();
    importReading++;
    for (const id of [
      "editor",
      "import-dialog",
      "upgrade-dialog",
      "new-library-dialog",
    ]) {
      const dialog = $(id);
      if (dialog.open) dialog.close();
    }
    showDisconnectedView();
    window.scrollTo?.(0, 0);
  }
  function readSavedSession() {
    try {
      return JSON.parse(localStorage.getItem(sessionKey) || "null");
    } catch {}
  }
  function readReconnectAccount(id) {
    if (!remembersGoogleAccount()) return "";
    try {
      const account = JSON.parse(
        localStorage.getItem(reconnectAccountKey) || "null",
      );
      if (account?.id === id && typeof account.email === "string")
        return account.email;
    } catch {}
    return "";
  }
  async function rememberReconnectAccount() {
    if (!libraryConnected || !token || !sheetId || !remembersGoogleAccount())
      return;
    const accessToken = token,
      id = sheetId;
    try {
      const response = await fetch(
        "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)",
        {
          headers: { Authorization: "Bearer " + accessToken },
        },
      );
      if (!response.ok) return;
      const { user } = await response.json();
      if (
        token !== accessToken ||
        sheetId !== id ||
        !remembersGoogleAccount() ||
        readSavedSession()?.token !== accessToken ||
        localStorage.getItem(storageKey) !== id
      )
        return;
      if (typeof user?.emailAddress === "string" && user.emailAddress.trim()) {
        localStorage.setItem(
          reconnectAccountKey,
          JSON.stringify({ id, email: user.emailAddress.trim() }),
        );
      } else {
        localStorage.removeItem(reconnectAccountKey);
      }
    } catch {
      /* Reconnect is still available without an account hint. */
    }
  }
  function setSessionExpired(expired) {
    sessionExpired = expired;
    try {
      if (expired && rememberedSheet)
        localStorage.setItem(expiredSheetKey, rememberedSheet);
      else if (!expired) localStorage.removeItem(expiredSheetKey);
    } catch {}
  }
  function expireSession(accessToken) {
    if (!token || token !== accessToken) return;
    clearSession({
      removeSavedSession: readSavedSession()?.token === accessToken,
      expired: true,
    });
  }
  function checkSessionExpiry() {
    if (token && Date.now() >= sessionExpiresAt) expireSession(token);
  }
  function activateSession(session) {
    clearTimeout(sessionExpiryTimer);
    token = session.token;
    sessionExpiresAt = session.expiresAt;
    if (Number.isFinite(sessionExpiresAt)) {
      sessionExpiryTimer = setTimeout(
        checkSessionExpiry,
        Math.max(0, sessionExpiresAt - Date.now()),
      );
    }
  }

  // Catalog data and refresh
  async function api(
    path,
    options = {},
    { id = sheetId, accessToken = token } = {},
  ) {
    const usesActiveSession = accessToken === token;
    if (usesActiveSession) checkSessionExpiry();
    if (!accessToken || (usesActiveSession && accessToken !== token))
      throw new Error(expiredSessionMessage);
    const response = await fetch(
      "https://sheets.googleapis.com/v4/spreadsheets/" +
        encodeURIComponent(id) +
        path,
      {
        ...options,
        headers: {
          Authorization: "Bearer " + accessToken,
          ...(options.body ? { "Content-Type": "application/json" } : {}),
        },
      },
    );
    if (response.status === 401) expireSession(accessToken);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(
        response.status === 401
          ? expiredSessionMessage
          : data.error?.message || "Google Sheets request failed.",
      );
      error.status = response.status;
      throw error;
    }
    if (usesActiveSession && accessToken !== token)
      throw new Error(expiredSessionMessage);
    return data;
  }
  async function loadCatalog(target) {
    const displayAtLoad = libraryDisplay;
    const displayRevision = displayAtLoad?.revision;
    const [data, spreadsheet] = await Promise.all([
      api(bookValuesPath, undefined, target),
      api(
        "?fields=properties(title,timeZone),sheets(properties(sheetId,title,gridProperties(frozenRowCount)))",
        undefined,
        target,
      ),
    ]);
    const rows = data.values || [];
    const catalogHeaders = readHeaders(rows[0] || []);
    const display = await readSharedDisplay(spreadsheet, target).catch(
      (error) => ({ error }),
    );
    return {
      display,
      displayAtLoad,
      displayRevision,
      headers: catalogHeaders,
      headerFrozen:
        (spreadsheet.sheets?.find((item) => item.properties?.title === "Books")
          ?.properties?.gridProperties?.frozenRowCount || 0) >= 1,
      books: rows
        .slice(1)
        .map((row) => record(row, catalogHeaders))
        .filter((book) => book.title)
        .sort(
          (a, b) =>
            (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0),
        ),
      title: spreadsheet.properties?.title,
      lending: {
        sheetId:
          spreadsheet.sheets?.find((item) => item.properties?.title === "Loans")
            ?.properties?.sheetId ?? null,
        timeZone: spreadsheet.properties?.timeZone || "UTC",
      },
    };
  }
  function applyCatalog(catalog, updatedAt) {
    if (!isLendingTargetCurrent(lendingTarget)) {
      resetLending();
      lendingTarget = { id: sheetId, accessToken: token };
    }
    applyLendingMetadata(catalog.lending);
    sheetHeaders = catalog.headers;
    libraryWidth = sheetHeaders.length;
    headerFrozen = catalog.headerFrozen;
    books = catalog.books;
    if (
      libraryDisplay?.id !== sheetId ||
      libraryDisplay.accessToken !== token
    ) {
      libraryDisplay = {
        id: sheetId,
        accessToken: token,
        revision: 0,
        edits: {},
      };
    }
    if (
      !libraryDisplay.remote ||
      (!libraryDisplay.saving &&
        catalog.displayAtLoad === libraryDisplay &&
        catalog.displayRevision === libraryDisplay.revision)
    ) {
      libraryDisplay.remote = catalog.display.error
        ? { ...libraryDisplay.remote, error: catalog.display.error }
        : catalog.display;
    }
    configureDisplay();
    updateDisplayStatus();
    setLibraryLinkLabel(catalog.title);
    const name = typeof catalog.title === "string" ? catalog.title.trim() : "";
    if (
      sheetId &&
      sheetId === rememberedSheet &&
      name &&
      name !== rememberedSheetName
    )
      rememberSheet(sheetId, name);
    try {
      sessionStorage.setItem(
        cacheKey,
        JSON.stringify({
          sheetId,
          title: catalog.title,
          books,
          updatedAt,
          sheetHeaders,
          headerFrozen,
          display: cachedLibraryDisplay(),
        }),
      );
    } catch {}
    updateLibraryTools();
    updateLibraryCount();
    renderCatalog();
  }
  function showCatalogUpdated(updatedAt) {
    status("Updated at " + catalogUpdateTime.format(updatedAt).toLowerCase());
  }
  async function refresh({
    minimumIndicatorTime = 1000,
    finishIndicatorInBackground = false,
  } = {}) {
    status("Refreshing", true);
    const minimumRefreshTime = minimumIndicatorTime
      ? new Promise((resolve) => setTimeout(resolve, minimumIndicatorTime))
      : undefined;
    const refreshSheet = sheetId,
      refreshToken = token;
    const catalog = await loadCatalog().finally(() =>
      finishIndicatorInBackground || token !== refreshToken
        ? undefined
        : minimumRefreshTime,
    );
    if (sheetId !== refreshSheet || token !== refreshToken) return;
    const updatedAt = Date.now();
    applyCatalog(catalog, updatedAt);
    if (finishIndicatorInBackground && minimumRefreshTime) {
      pendingHeaderUpdate = minimumRefreshTime;
      minimumRefreshTime.then(() => {
        if (pendingHeaderUpdate !== minimumRefreshTime) return;
        pendingHeaderUpdate = undefined;
        showCatalogUpdated(updatedAt);
      });
    } else {
      showCatalogUpdated(updatedAt);
    }
    if (lendingIsVisible()) await loadLending();
  }

  function isLendingTargetCurrent(target) {
    return Boolean(
      target &&
        target === lendingTarget &&
        target.id === sheetId &&
        target.accessToken === token,
    );
  }

  function applyLendingMetadata(metadata) {
    if (
      lendingMetadata?.sheetId !== metadata.sheetId ||
      lendingMetadata?.timeZone !== metadata.timeZone
    ) {
      lendingRead = undefined;
      lendingData = null;
      lendingError = "";
    }
    lendingMetadata = metadata;
    if (!lendingData) restoreLendingSnapshot();
  }

  function restoreLendingSnapshot() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(loanCacheKey) || "null");
      if (saved?.sheetId !== sheetId || !saved.metadata || !saved.data) return;
      if (
        lendingMetadata &&
        (saved.metadata.sheetId !== lendingMetadata.sheetId ||
          saved.metadata.timeZone !== lendingMetadata.timeZone)
      )
        return;
      const { data } = saved;
      if (
        typeof data.exists !== "boolean" ||
        !Array.isArray(data.loans) ||
        !Array.isArray(data.issues) ||
        !Array.isArray(data.blockedBookIds) ||
        typeof data.timeZone !== "string"
      )
        return;
      const fields = [
        "id",
        "bookId",
        "borrower",
        "checkedOutAt",
        "dueOn",
        "returnedAt",
        "titleAtCheckout",
      ];
      if (
        !data.loans.every(
          (loan) =>
            loan && fields.every((field) => typeof loan[field] === "string"),
        )
      )
        return;
      const byBook = new Map();
      for (const loan of data.loans) {
        if (!byBook.has(loan.bookId)) byBook.set(loan.bookId, []);
        byBook.get(loan.bookId).push(loan);
      }
      lendingMetadata = saved.metadata;
      lendingData = {
        ...data,
        byBook,
        blockedBookIds: new Set(data.blockedBookIds),
      };
    } catch {}
  }

  function resetLending() {
    if (lendingWrite) busy = false;
    lendingTarget = lendingMetadata = lendingRead = lendingWrite = undefined;
    lendingData = null;
    lendingError = lendingNotice = "";
    loansView.reset();
  }

  function lendingIsVisible() {
    return (
      loansEnabled && (mainView === "loans" || ($("editor").open && !editMode))
    );
  }

  function renderLending() {
    updateBookNavigation();
    $("show-loans").disabled = writesBlocked();
    const connected = libraryConnected && Boolean(sheetId && token);
    let showEditingControls = canEdit;
    if (checkingEditAccess && connected) {
      try {
        const saved = JSON.parse(
          sessionStorage.getItem(editAccessKey) || "null",
        );
        showEditingControls ||=
          saved?.sheetId === sheetId && saved.canEdit === true;
      } catch {}
    }
    loansView.render({
      visible: loansEnabled && mainView === "loans",
      connected,
      canEdit,
      showEditingControls,
      checkingEditAccess,
      showFallbackCovers,
      busy: writesBlocked(),
      loading:
        Boolean(lendingRead) ||
        (connected && !lendingMetadata && !lendingError),
      data: lendingData,
      error: lendingError,
      notice: lendingNotice,
      books,
      book:
        loansEnabled && connected && $("editor").open && !editMode
          ? editingBook
          : null,
    });
  }

  function lendingApi(target) {
    return (path, options) => {
      if (!isLendingTargetCurrent(target))
        throw new Error(
          "The connected library changed. Reopen Loans to continue.",
        );
      return api(path, options, target);
    };
  }

  function loadLending({ replace = false } = {}) {
    if (
      !loansEnabled ||
      !libraryConnected ||
      !lendingMetadata ||
      !isLendingTargetCurrent(lendingTarget)
    )
      return;
    if (lendingRead && !replace) return lendingRead.promise;
    const target = lendingTarget;
    const request = {};
    lendingRead = request;
    lendingError = "";
    renderLending();
    request.promise = (async () => {
      try {
        const data = await loanSheet.read(lendingApi(target), lendingMetadata);
        if (lendingRead === request && isLendingTargetCurrent(target)) {
          lendingData = data;
          try {
            sessionStorage.setItem(
              loanCacheKey,
              JSON.stringify({
                sheetId,
                metadata: lendingMetadata,
                data: {
                  ...data,
                  byBook: undefined,
                  blockedBookIds: [...(data.blockedBookIds || [])],
                },
              }),
            );
          } catch {}
        }
      } catch (error) {
        if (lendingRead === request && isLendingTargetCurrent(target))
          lendingError = message(error);
      } finally {
        if (lendingRead === request) {
          lendingRead = undefined;
          renderLending();
        }
      }
    })();
    return request.promise;
  }

  async function changeLending(action, confirmation, rejectFailure = false) {
    const target = lendingTarget;
    if (
      !loansEnabled ||
      !libraryConnected ||
      !canEdit ||
      writesBlocked() ||
      !lendingMetadata ||
      !isLendingTargetCurrent(target)
    ) {
      if (rejectFailure)
        throw new Error(
          "Lending is unavailable. Refresh the library and try again.",
        );
      return;
    }
    try {
      sessionStorage.removeItem(loanCacheKey);
    } catch {}
    const operation = {};
    lendingWrite = operation;
    busy = true;
    lendingNotice = "";
    lendingError = "";
    renderLending();
    try {
      await action(lendingApi(target), lendingMetadata, target);
      if (isLendingTargetCurrent(target)) lendingNotice = confirmation;
    } catch (error) {
      if (isLendingTargetCurrent(target)) lendingNotice = message(error);
      if (rejectFailure) throw error;
    } finally {
      if (lendingWrite === operation) {
        await loadLending({ replace: true });
        if (lendingWrite === operation) {
          lendingWrite = undefined;
          busy = false;
          renderLending();
        }
      }
    }
  }
  const standalone =
    window.navigator?.standalone ||
    window.matchMedia?.("(display-mode: standalone)")?.matches;
  const userAgent = window.navigator?.userAgent || "";
  const isIPhone = /iPhone/i.test(userAgent);
  const isIOS =
    /iPhone|iPad|iPod/i.test(userAgent) ||
    (/Macintosh/i.test(userAgent) && window.navigator.maxTouchPoints > 1);
  const isSafari = /Version\/[\d.]+\s+(?:Mobile\/\S+\s+)?Safari\//i.test(
    userAgent,
  );
  const isAndroid = /Android/i.test(userAgent);
  const installGuidance = $("home-screen-install");
  const iphoneGuidance = $("home-screen-iphone");
  const androidGuidance = $("home-screen-android");
  if (installGuidance)
    installGuidance.hidden = Boolean(standalone) || !(isIPhone || isAndroid);
  if (iphoneGuidance) iphoneGuidance.hidden = isAndroid;
  if (androidGuidance) androidGuidance.hidden = isIPhone;
  if (standalone) enablePullToRefresh();
  function enablePullToRefresh() {
    const page = $("app-page");
    const indicator = $("pull-refresh");
    const spokes = $("pull-refresh-spokes").children;
    const revealStart = 48,
      refreshThreshold = 144;
    let origin,
      distance = 0,
      refreshing = false,
      hasPulsed = false;
    page.classList.add("has-pull-refresh");

    function resetPull() {
      origin = undefined;
      distance = 0;
      hasPulsed = false;
      page.classList.remove("is-pulling");
      if (!refreshing) {
        page.style.setProperty("--pull-distance", "0px");
        indicator.classList.remove("is-armed");
        indicator.hidden = true;
      }
    }

    window.addEventListener(
      "touchstart",
      (event) => {
        resetPull();
        if (
          busy ||
          refreshing ||
          isCatalogRefreshing() ||
          window.scrollY > 0 ||
          event.touches.length !== 1 ||
          event.target.closest?.(
            "dialog, input, textarea, select, [contenteditable], .mode-toggle",
          )
        )
          return;
        origin = event.touches[0];
      },
      { passive: true },
    );

    window.addEventListener(
      "touchmove",
      (event) => {
        if (!origin) return;
        const touch = event.touches[0];
        if (
          !event.cancelable ||
          event.touches.length !== 1 ||
          touch.identifier !== origin.identifier ||
          window.scrollY > 0
        ) {
          resetPull();
          return;
        }
        const down = touch.clientY - origin.clientY;
        const across = Math.abs(touch.clientX - origin.clientX);
        if (!distance && Math.max(Math.abs(down), across) < 8) return;
        if (!distance && down <= across) {
          resetPull();
          return;
        }
        event.preventDefault();
        const resistance = Math.max(0, down) * 0.55;
        const height = window.innerHeight;
        distance = (height * resistance) / (height + resistance);
        page.classList.add("is-pulling");
        page.style.setProperty("--pull-distance", distance + "px");
        indicator.hidden = distance <= revealStart;
        const armed = distance >= refreshThreshold;
        indicator.classList.toggle("is-armed", armed);
        if (armed && !hasPulsed) {
          hasPulsed = true;
          window.navigator?.vibrate?.(12);
        }
        const progress =
          (distance - revealStart) / (refreshThreshold - revealStart);
        for (let index = 0; index < spokes.length; index++) {
          const opacity = Math.max(
            0,
            Math.min(1, progress * spokes.length - index),
          );
          spokes[index].style.setProperty("--spoke-opacity", opacity);
        }
      },
      { passive: false },
    );

    window.addEventListener(
      "touchend",
      async (event) => {
        if (
          !origin ||
          event.changedTouches[0]?.identifier !== origin.identifier
        )
          return;
        if (distance < refreshThreshold || busy || isCatalogRefreshing()) {
          resetPull();
          return;
        }
        refreshing = true;
        resetPull();
        page.style.setProperty("--pull-distance", "0px");
        indicator.classList.add("is-refreshing");
        const spinnerExit = indicator.getAnimations?.()[0]?.finished;
        try {
          if (sheetId) await refresh({ finishIndicatorInBackground: true });
          else window.location.reload();
        } catch (error) {
          if (sheetId) status("Catalog refresh failed: " + message(error));
        } finally {
          await spinnerExit?.catch(() => {});
          indicator.classList.remove("is-refreshing");
          refreshing = false;
          resetPull();
        }
      },
      { passive: true },
    );
    window.addEventListener("touchcancel", resetPull, { passive: true });
  }

  // Catalog search, sorting, and display
  function catalogSearch(query) {
    const isbnQuery = query.replace(/[\s-]/g, "");
    return (book) =>
      [
        book.title,
        book.author,
        book.illustrator,
        book.isbn,
        book.shelf_location,
        book.category,
        book.series_name,
        book.description,
        book.notes,
      ].some((value) => value.toLocaleLowerCase().includes(query)) ||
      Boolean(
        isbnQuery &&
          book.isbn
            .toLocaleLowerCase()
            .replace(/[\s-]/g, "")
            .includes(isbnQuery),
      );
  }
  function collectDuplicateReasons() {
    const reasons = new Map();
    if (!duplicatesMode) return reasons;

    for (const group of findDuplicateGroups(books, normalizeIsbn)) {
      for (const book of group.books) {
        if (!reasons.has(book)) reasons.set(book, []);
        reasons.get(book).push(group.reason);
      }
    }
    return reasons;
  }

  function compareBooks(leftBook, rightBook, field, direction) {
    const left = leftBook[field].trim();
    const right = rightBook[field].trim();
    if (!left && !right) return 0;
    if (!left) return 1;
    if (!right) return -1;
    return (
      direction *
      left.localeCompare(right, undefined, {
        numeric: true,
        sensitivity: "base",
      })
    );
  }

  const displayDefaults = {
    scan: ["title", "author", "illustrator", "category", "publication_year"],
    mobile: [["title"], ["author"]],
    desktop: [
      "title",
      "author",
      "illustrator",
      "category",
      "shelf_location",
      null,
    ],
  };
  const fieldLabels = new Map([
    [null, "Actions"],
    ["isbn", "ISBN"],
    ["id", "ID"],
    ["publication_year", "Year"],
    ["shelf_location", "Location"],
  ]);
  function fieldLabel(key) {
    return (
      fieldLabels.get(key) ??
      key.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase())
    );
  }
  const preferenceKey = (view) => "annas-annals-display-" + view;
  const cardLayouts = {};
  let libraryDisplay, catalogControls, desktopFields;
  const displayRange = "/values/" + encodeURIComponent("'Settings'!A1");
  function restoreColumnWidths() {
    catalogControls?.restore();
  }

  function cachedLibraryDisplay() {
    const remote = libraryDisplay?.remote;
    if (!remote?.layouts) return undefined;
    return { id: remote.id, layouts: remote.layouts };
  }

  function isDisplaySnapshot(display) {
    return (
      display &&
      (display.id === null || Number.isInteger(display.id)) &&
      display.layouts &&
      typeof display.layouts === "object" &&
      (Object.keys(display.layouts).length === 0 ||
        isSharedLayout(display.layouts))
    );
  }

  function isSharedLayout(saved) {
    return (
      Boolean(saved) &&
      Object.keys(displayDefaults).every(
        (view) =>
          Array.isArray(saved[view]) &&
          saved[view].every(
            (line) =>
              Array.isArray(line) &&
              line.every(
                (key) =>
                  typeof key === "string" ||
                  (view === "desktop" && key === null),
              ),
          ),
      )
    );
  }

  async function readSharedDisplay(spreadsheet, target) {
    const id = spreadsheet.sheets?.find(
      (item) => item.properties?.title === "Settings",
    )?.properties?.sheetId;
    if (id == null) return { id: null, layouts: {} };
    const result = await api(
      displayRange + "?valueRenderOption=FORMULA",
      undefined,
      target,
    );
    const raw = result.values?.[0]?.[0];
    if (raw == null || raw === "") return { id, layouts: {} };
    let saved;
    try {
      saved = JSON.parse(raw);
    } catch {}
    if (!isSharedLayout(saved)) {
      throw new Error("The Settings tab contains unrecognized data in A1.");
    }
    return { id, layouts: saved };
  }

  function canChangeDisplay() {
    return (
      libraryConnected &&
      canEdit &&
      libraryDisplay?.remote &&
      !libraryDisplay.remote.error &&
      !libraryDisplay.saving
    );
  }

  function hasUnsavedDisplayChanges() {
    return Object.keys(libraryDisplay?.edits || {}).length > 0;
  }

  function canSaveDisplay() {
    return (
      canChangeDisplay() &&
      (hasUnsavedDisplayChanges() ||
        !isSharedLayout(libraryDisplay.remote.layouts))
    );
  }

  function updateDisplayStatus() {
    const state = libraryDisplay;
    const editable = Boolean(canChangeDisplay());
    $("display-unsaved").hidden = !hasUnsavedDisplayChanges();
    $("library-display-editors").inert = !editable;
    $("library-display-save").disabled = !canSaveDisplay();
    $("library-settings-status").textContent = !libraryConnected
      ? "Connect a library to save and sync its display settings."
      : !state?.remote
        ? "Loading display settings…"
        : state.remote.error
          ? "Could not load display settings. " + message(state.remote.error)
          : state.saving
            ? "Saving display settings…"
            : checkingEditAccess
              ? "Checking edit access…"
              : !canEdit
                ? "You need edit access to change this library’s display settings."
                : state.notice ||
                  (hasUnsavedDisplayChanges()
                    ? "Unsaved changes. Save to keep them after reloading and sync them to other devices."
                    : isSharedLayout(state.remote.layouts)
                      ? "All display settings are saved."
                      : "These layouts haven’t been saved to Google Sheets yet.");
  }

  async function saveSharedDisplaySettings() {
    if (!canSaveDisplay()) return;
    const state = libraryDisplay;
    const target = { id: state.id, accessToken: state.accessToken };
    const current = () =>
      libraryDisplay === state &&
      sheetId === target.id &&
      token === target.accessToken;
    state.saving = true;
    updateDisplayStatus();
    try {
      const spreadsheet = await api(
        "?fields=sheets(properties(sheetId,title))",
        undefined,
        target,
      );
      const remote = await readSharedDisplay(spreadsheet, target);
      if (!current() || !canEdit)
        throw new Error("The library or its edit access changed.");
      const layouts = {
        scan: cardLayouts.scan.filter((line) => line.length),
        mobile: cardLayouts.mobile.filter((line) => line.length),
        desktop: [desktopFields],
        ...remote.layouts,
        ...state.edits,
      };
      const requests = [];
      let id = remote.id;
      if (id === null) {
        const used = new Set(
          spreadsheet.sheets?.map((item) => item.properties?.sheetId),
        );
        id = 0;
        while (used.has(id)) id++;
        requests.push({
          addSheet: { properties: { sheetId: id, title: "Settings" } },
        });
      }
      requests.push({
        updateCells: {
          start: { sheetId: id, rowIndex: 0, columnIndex: 0 },
          rows: [
            {
              values: [
                { userEnteredValue: { stringValue: JSON.stringify(layouts) } },
              ],
            },
          ],
          fields: "userEnteredValue",
        },
      });
      await api(
        ":batchUpdate",
        { method: "POST", body: JSON.stringify({ requests }) },
        target,
      );
      if (!current()) return;
      state.remote = { id, layouts };
      state.revision++;
      try {
        const snapshot = JSON.parse(sessionStorage.getItem(cacheKey) || "null");
        if (snapshot?.sheetId === state.id) {
          snapshot.display = cachedLibraryDisplay();
          sessionStorage.setItem(cacheKey, JSON.stringify(snapshot));
        }
      } catch {}
      state.edits = {};
      state.notice = "Display settings saved to this library.";
      configureDisplay();
      renderCatalog();
    } catch (error) {
      state.notice = "Display settings are still unsaved. " + message(error);
    } finally {
      state.saving = false;
      if (libraryDisplay === state) updateDisplayStatus();
    }
  }

  function readLayout(
    view,
    keys,
    { defaultsOnly = false, ignoreEdits = false } = {},
  ) {
    const name = preferenceKey(view);
    function read(suffix) {
      if (defaultsOnly || libraryDisplay?.remote?.id != null) return null;
      try {
        return JSON.parse(localStorage.getItem(name + suffix));
      } catch {
        return null;
      }
    }
    // Existing browser layouts can seed the first save for a library.
    const saved = defaultsOnly
      ? null
      : (!ignoreEdits && libraryDisplay?.edits[view]) ||
        libraryDisplay?.remote?.layouts?.[view] ||
        read("-lines");
    const remaining = new Set(keys);
    if (Array.isArray(saved) && saved.every(Array.isArray)) {
      const lines = saved
        .map((line) => line.filter((key) => remaining.delete(key)))
        .filter((line) => line.length);
      if (lines.flat().some((key) => key !== null))
        return view === "desktop" ? [lines.flat()] : lines;
      return [["title"]];
    }
    if (view === "mobile") {
      return displayDefaults.mobile
        .map((line) => line.filter((key) => remaining.has(key)))
        .filter((line) => line.length);
    }
    // Migrate the previous switches and ordering, preserving adjacent scan pairs.
    const selected = read(""),
      order = read("-order");
    const enabled = new Set(
      Array.isArray(selected) ? selected : displayDefaults[view],
    );
    const fields = [
      ...(Array.isArray(order) ? order : displayDefaults[view]),
      ...keys,
    ].filter((key) => enabled.has(key) && remaining.delete(key));
    if (!fields.some((key) => key !== null)) fields.unshift("title");
    if (view === "desktop") return [fields];
    const lines = [];
    for (const key of fields) {
      const previous = lines.at(-1)?.[0];
      if (
        [
          ["author", "illustrator"],
          ["category", "publication_year"],
        ].some((pair) => pair.includes(key) && pair.includes(previous))
      )
        lines.at(-1).push(key);
      else lines.push([key]);
    }
    return lines;
  }

  function bindTag(tag, list, line, index, move) {
    const grip = tag.querySelector(".field-grip");
    grip.addEventListener("keydown", (event) => {
      const delta = {
        ArrowLeft: [0, -1],
        ArrowRight: [0, 1],
        ArrowUp: [-1, 0],
        ArrowDown: [1, 0],
      }[event.key];
      if (!delta) return;
      event.preventDefault();
      move(line + delta[0], index + delta[1]);
    });
    let drag;
    function clearMarker() {
      drag.marker?.classList.remove("drop-before");
      drag.target?.classList.remove("drop-line");
    }
    function preview() {
      clearMarker();
      const rows = [...list.children];
      const dest = rows.findIndex(
        (row) => drag.y <= row.getBoundingClientRect().bottom,
      );
      drag.line = dest < 0 ? rows.length - 1 : dest;
      drag.target = rows[drag.line];
      drag.target.classList.add("drop-line");
      const tags = drag.target.querySelectorAll(".field-tag");
      drag.index = 0;
      for (const item of tags) {
        if (item === tag) continue;
        const box = item.getBoundingClientRect();
        if (
          drag.y < box.top ||
          (drag.y <= box.bottom && drag.x < box.left + box.width / 2)
        )
          break;
        drag.index++;
      }
      drag.marker =
        [...tags].filter((item) => item !== tag)[drag.index] ||
        drag.target.querySelector(".field-add");
      drag.marker.classList.add("drop-before");
      tag.style.transform =
        "translate(" +
        (drag.x - drag.startX) +
        "px," +
        (drag.y - drag.startY + window.scrollY - drag.scroll) +
        "px)";
    }
    function scroll() {
      if (!drag || !tag.isConnected) return;
      const speed = drag.y < 48 ? -9 : drag.y > window.innerHeight - 48 ? 9 : 0;
      if (speed) {
        window.scrollBy(0, speed);
        preview();
      }
      drag.frame = window.requestAnimationFrame(scroll);
    }
    grip.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || drag) return;
      grip.setPointerCapture(event.pointerId);
      drag = {
        id: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        scroll: window.scrollY,
      };
    });
    grip.addEventListener("pointermove", (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      drag.x = event.clientX;
      drag.y = event.clientY;
      if (!drag.target) {
        if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 5) return;
        tag.classList.add("dragging");
        drag.frame = window.requestAnimationFrame(scroll);
      }
      preview();
    });
    function finish(event) {
      if (!drag || drag.id !== event.pointerId) return;
      const { target, line, index, frame } = drag;
      clearMarker();
      drag = null;
      if (!target) return;
      window.cancelAnimationFrame(frame);
      tag.style.transform = "";
      tag.classList.remove("dragging");
      if (event.type === "pointerup") move(line, index);
    }
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
      grip.addEventListener(type, finish);
  }

  const picker = $("field-picker");
  $("picker-close").addEventListener("click", () => picker.close());
  function showFields(keys, choose) {
    const choices = $("field-choices");
    choices.replaceChildren();
    for (const key of keys) {
      const button = cloneTemplate("field-choice").firstElementChild;
      button.textContent = fieldLabel(key);
      button.addEventListener("click", () => {
        picker.close();
        choose(key);
      });
      choices.append(button);
    }
    picker.showModal();
  }

  function configureDisplay() {
    const available = sheetHeaders.length
      ? desiredOrder(sheetHeaders).filter(Boolean)
      : preferredHeaders;
    for (const view of Object.keys(displayDefaults)) {
      const multiline = view !== "desktop";
      const keys = multiline ? available : [...available, null];
      const list = $(view + "-fields");
      let lines = readLayout(view, keys);
      function commit(focusKey) {
        lines = lines.filter((line) => line.length);
        if (libraryDisplay && libraryConnected) {
          const saved = readLayout(view, keys, { ignoreEdits: true });
          if (JSON.stringify(lines) === JSON.stringify(saved)) {
            delete libraryDisplay.edits[view];
          } else {
            libraryDisplay.edits[view] = lines.map((line) => [...line]);
          }
          libraryDisplay.notice = "";
          updateDisplayStatus();
        }
        draw(focusKey);
        if (view !== "scan") renderCatalog();
      }
      function draw(focusKey) {
        const visible = lines.flat();
        const unused = keys.filter((key) => !visible.includes(key));
        const fieldCount = visible.filter((key) => key !== null).length;
        const count = (n, unit) => n + " " + unit + (n === 1 ? "" : "s");
        $(view + "-count").textContent = multiline
          ? count(fieldCount, "field") + " · " + count(lines.length, "line")
          : count(visible.length, "column");
        list.replaceChildren();
        let focus;
        lines.forEach((fields, i) => {
          const row = cloneTemplate("field-line").firstElementChild;
          const number = row.querySelector(".line-number");
          number.hidden = !multiline;
          number.textContent = "Line " + (i + 1);
          const removeLine = row.querySelector(".line-remove");
          removeLine.hidden = fields.length > 0;
          removeLine.setAttribute("aria-label", "Remove empty line");
          removeLine.addEventListener("click", () => commit());
          const tags = row.querySelector(".field-tags");
          fields.forEach((key, j) => {
            const tag = cloneTemplate("field-option").firstElementChild;
            const label =
              key === "series_name"
                ? "Series"
                : key === "volume_number"
                  ? "Volume"
                  : fieldLabel(key);
            tag.querySelector("span").textContent = label;
            const grip = tag.querySelector(".field-grip");
            grip.setAttribute(
              "aria-label",
              "Move " +
                label +
                (multiline ? ", line " + (i + 1) : "") +
                ", position " +
                (j + 1),
            );
            if (key === focusKey) focus = grip;
            const remove = tag.querySelector(".field-remove");
            remove.disabled = key !== null && fieldCount === 1;
            remove.setAttribute("aria-label", "Remove " + label);
            remove.addEventListener("click", () => {
              fields.splice(j, 1);
              commit(fields[j] ?? fields[j - 1]);
            });
            bindTag(tag, list, i, j, (dest, pos) => {
              if (
                !lines[dest] ||
                pos < 0 ||
                (dest === i && pos >= fields.length)
              )
                return;
              fields.splice(j, 1);
              lines[dest].splice(pos, 0, key);
              commit(key);
            });
            tags.append(tag);
          });
          const add = cloneTemplate("field-add").firstElementChild;
          add.hidden = !unused.length;
          if (multiline && i > 0 && fields.length) {
            add.textContent = "+";
            add.classList.add("compact-add");
            add.title = "Add field";
          }
          add.setAttribute(
            "aria-label",
            multiline ? "Add field to line " + (i + 1) : "Add column",
          );
          add.addEventListener("click", () =>
            showFields(unused, (key) => {
              fields.push(key);
              commit(key);
            }),
          );
          tags.append(add);
          list.append(row);
        });
        if (multiline) {
          cardLayouts[view] = lines;
          $(view + "-add-line").disabled =
            lines.some((line) => !line.length) ||
            (fieldCount < 2 && !unused.length);
          renderCardPreview(view);
        } else {
          configureColumns(visible);
        }
        focus?.focus?.({ preventScroll: true });
      }
      if (multiline)
        $(view + "-add-line").onclick = () => {
          lines.push([]);
          draw();
        };
      $(view + "-reset").onclick = () => {
        lines = readLayout(view, keys, { defaultsOnly: true });
        commit();
      };
      draw();
    }
  }

  function configureColumns(columns) {
    if (JSON.stringify(columns) === JSON.stringify(desktopFields)) return;
    desktopFields = columns;
    if (!columns.includes(sortField)) sortField = "";
    const table = $("catalog-table");
    const group = table.querySelector("colgroup");
    const row = table.querySelector("thead").querySelector("tr");
    group.replaceChildren();
    row.replaceChildren();
    table.classList.remove("columns-resized");
    for (const [index, key] of columns.entries()) {
      const template = cloneTemplate("catalog-column");
      group.append(template.querySelector("col"));
      const cell = template.querySelectorAll("th")[key === null ? 1 : 0];
      if (key !== null) {
        cell.setAttribute("data-sort", key);
        cell.querySelector("[data-sort-label]").textContent = fieldLabel(key);
        const handle = cell.querySelector(".column-resize");
        if (index === columns.length - 1 || columns[index + 1] === null)
          handle.remove();
        else
          handle.setAttribute(
            "aria-label",
            "Resize " +
              fieldLabel(key) +
              " and " +
              fieldLabel(columns[index + 1]) +
              " columns",
          );
      }
      row.append(cell);
    }
    catalogControls?.dispose();
    catalogControls = createTableControls(table, {
      storageKey: "annas-annals-column-widths-" + JSON.stringify(columns),
      onSort({ field, direction }) {
        sortField = field;
        sortDirection = direction;
        renderCatalog();
      },
    });
  }
  $("library-display-save").addEventListener(
    "click",
    saveSharedDisplaySettings,
  );
  configureDisplay();

  function createCatalogEntry(book, list, duplicateReasons, sequence) {
    const open = (editable) =>
      openEditor(book, editable, { sequence, index: sequence.indexOf(book) });
    const entry = cloneTemplate(
      list ? "book-row" : "book-card",
    ).firstElementChild;
    entry.querySelector(".book-cover").hidden = !showFallbackCovers;
    entry.addEventListener("click", () => open(false));
    const title = entry.querySelector(".book-title-button");
    if (list) {
      const [primary, actions] = entry.children;
      const primaryField = desktopFields.includes("title")
        ? "title"
        : desktopFields.find((key) => key !== null);
      title.textContent = book[primaryField] || "—";
      entry.replaceChildren();
      for (const field of desktopFields) {
        if (field === primaryField) {
          entry.append(primary);
          continue;
        }
        if (field === null) entry.append(actions);
        else {
          const cell = cloneTemplate("catalog-cell").firstElementChild;
          cell.textContent = book[field] || "—";
          entry.append(cell);
        }
      }
      title.setAttribute("aria-label", "View " + book.title);
    }
    if (!list) fillMobileCard(entry, book);
    title.addEventListener("click", (event) => {
      event.stopPropagation();
      open(false);
    });
    const reason = entry.querySelector(".duplicate-reason");
    reason.hidden = !duplicateReasons;
    if (duplicateReasons) reason.textContent = duplicateReasons.join(" · ");

    const edit = entry.querySelector("[data-edit-book]");
    if (!edit) return entry;
    updateBookEditButton(edit);
    edit.setAttribute(
      "aria-label",
      (book.id ? "Edit " : "Assign ID to ") + book.title,
    );
    if (!book.id) {
      edit.textContent = "Assign ID";
      edit.classList.remove("icon-button");
      if (list) edit.title = "Assign ID";
      else entry.querySelector(".hint").hidden = false;
    }
    edit.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!canEdit) return;
      if (book.id) open(true);
      else assignBookId(book, edit);
    });
    return entry;
  }

  function updateBookEditButton(button) {
    button.hidden = !canEdit && !keepBookEditVisible;
    button.disabled = !canEdit;
    button.classList.toggle("awaiting-edit-access", keepBookEditVisible);
  }

  function updateCatalogEditButtons() {
    for (const container of [$("books"), $("catalog-rows")]) {
      for (const entry of container.children) {
        const edit = entry.querySelector("[data-edit-book]");
        if (edit) updateBookEditButton(edit);
      }
    }
  }

  function renderCatalog() {
    $("duplicates-toggle").setAttribute("aria-pressed", String(duplicatesMode));
    $("all-books").hidden = !duplicatesMode;
    const duplicateReasons = collectDuplicateReasons();
    lastLibrarySearch = $("search").value;
    const query = lastLibrarySearch.trim().toLocaleLowerCase();
    const matchesSearch = catalogSearch(query);
    const filtered = books.filter(
      (book) =>
        (!duplicatesMode || duplicateReasons.has(book)) && matchesSearch(book),
    );

    const compact = compactLayout?.matches;
    const list = !compact;
    const field = compact ? $("library-sort").value : list ? sortField : "";
    if (field) {
      const direction = compact ? 1 : sortDirection;
      filtered.sort((left, right) =>
        compareBooks(left, right, field, direction),
      );
    }

    const cards = $("books");
    const rows = $("catalog-rows");
    cards.hidden = list;
    $("catalog-table").hidden = !list;
    if (list) catalogControls.updateSort(sortField, sortDirection);
    cards.replaceChildren();
    rows.replaceChildren();
    const container = list ? rows : cards;
    for (const book of filtered) {
      container.append(
        createCatalogEntry(book, list, duplicateReasons.get(book), filtered),
      );
    }
    if (list) restoreColumnWidths();

    const empty = $("library-empty");
    empty.hidden = filtered.length > 0;
    if (query)
      empty.textContent =
        "No books match your search. Try a different title, author, or keyword.";
    else
      empty.textContent = duplicatesMode
        ? "No duplicates found."
        : "Your library is empty.";
  }

  $("search").addEventListener("input", () => {
    setSearchText($("search").value);
    renderCatalog();
  });
  $("library-search-clear").addEventListener("click", () => {
    setSearchText("");
    renderCatalog();
    $("search").focus?.();
  });
  $("duplicates-toggle").addEventListener("click", () => {
    duplicatesMode = true;
    setMainView("library");
    renderCatalog();
  });
  $("all-books").addEventListener("click", () => {
    duplicatesMode = false;
    renderCatalog();
  });
  $("library-sort").addEventListener("change", renderCatalog);
  compactLayout?.addEventListener?.("change", renderCatalog);
  $("show-loans").addEventListener("change", () => {
    if (writesBlocked()) {
      $("show-loans").checked = loansEnabled;
      return;
    }
    setLoansEnabled($("show-loans").checked);
  });
  function setLoansEnabled(enabled) {
    loansEnabled = enabled;
    $("show-loans").checked = enabled;
    try {
      localStorage.setItem(loansEnabledKey, String(loansEnabled));
    } catch {}
    $("mode-loans").hidden = !loansEnabled;
    $("mode-toggle").classList.toggle("loans-disabled", !loansEnabled);
    if (!loansEnabled) {
      lendingRead = undefined;
      loansView.reset();
      if (mainView === "loans") setMainView("library");
    }
    renderLending();
    if (loansEnabled && lendingIsVisible()) loadLending();
  }
  $("show-fallback-covers").addEventListener("change", () => {
    showFallbackCovers = $("show-fallback-covers").checked;
    renderCardPreview("scan");
    renderCardPreview("mobile");
    renderLending();
    try {
      localStorage.setItem(fallbackCoverStorageKey, String(showFallbackCovers));
    } catch {}
    if ($("editor").open) updateBookCover();
    renderCatalog();
  });
  async function removeLegacyServiceWorkers() {
    try {
      const registrations =
        (await window.navigator?.serviceWorker?.getRegistrations?.()) || [];
      for (const registration of registrations) {
        try {
          const worker =
            registration.active ||
            registration.installing ||
            registration.waiting;
          const path = worker?.scriptURL
            ? new URL(worker.scriptURL).pathname
            : "";
          if (path.endsWith("/service-worker.js"))
            await registration.unregister?.();
        } catch {}
      }
    } catch {}
  }
  removeLegacyServiceWorkers();
  async function warmAppAssets(url) {
    const assets =
      $("app-assets")?.content?.querySelectorAll?.("link, script") || [];
    if (!assets.length) return;
    const version = url.searchParams.get("_update");
    const urls = [
      url.href,
      ...Array.from(assets, (source) => {
        const asset = new URL(
          source.getAttribute("src") || source.getAttribute("href"),
          appRoot,
        );
        asset.searchParams.set("v", version);
        return asset.href;
      }),
    ];
    // Keep the current interface visible while the browser downloads the new files.
    // A slow or failed download must never prevent the actual reload.
    let timer;
    try {
      await Promise.race([
        Promise.allSettled(
          urls.map(async (href) => {
            const response = await fetch(href);
            if (response.ok) await response.arrayBuffer();
          }),
        ),
        new Promise((resolve) => {
          timer = setTimeout(resolve, 2500);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  updateAppButton.addEventListener("click", async () => {
    updateAppButton.disabled = true;
    $("header-meta").hidden = false;
    appUpdateFeedback.textContent = "Reloading app…";
    try {
      await removeLegacyServiceWorkers();
      const url = new URL(window.location.href);
      url.searchParams.set("_update", String(Date.now()));
      await warmAppAssets(url);
      window.location.replace(url.href);
    } catch {
      appUpdateFeedback.textContent =
        "Could not reload the app. Check your connection and try again.";
      updateAppButton.disabled = false;
    }
  });
  function updateLibraryTools() {
    $("import-open").hidden = libraryConnected && !showEditingTools;
    $("upgrade-library").disabled =
      !libraryConnected || !canEdit || !needsUpdate();
    renderLending();
  }
  async function checkPermission() {
    const currentSheet = sheetId,
      currentToken = token;
    const importButton = $("import-open");
    let cachedAccess;
    try {
      const saved = JSON.parse(sessionStorage.getItem(editAccessKey) || "null");
      if (saved?.sheetId === currentSheet && typeof saved.canEdit === "boolean")
        cachedAccess = saved.canEdit;
    } catch {}
    // Keep the saved layout while Drive verifies editing access for this session.
    canEdit = false;
    checkingEditAccess = true;
    updateDisplayStatus();
    keepBookEditVisible = cachedAccess === true;
    updateCatalogEditButtons();
    addBookButton.disabled = true;
    addBookButton.hidden = cachedAccess === false;
    addBookButton.classList.toggle(
      "awaiting-edit-access",
      cachedAccess !== false,
    );
    updateCheckActions();
    importButton.disabled = true;
    importButton.classList.toggle(
      "awaiting-edit-access",
      cachedAccess !== false,
    );
    showEditingTools = cachedAccess !== false;
    updateLibraryTools();
    try {
      const response = await fetch(
        "https://www.googleapis.com/drive/v3/files/" +
          encodeURIComponent(currentSheet) +
          "?fields=capabilities(canEdit)",
        { headers: { Authorization: "Bearer " + currentToken } },
      );
      if (response.status === 401) expireSession(currentToken);
      const data = await response.json();
      if (sheetId !== currentSheet || token !== currentToken) return;
      const access = data.capabilities?.canEdit;
      canEdit = response.ok && access === true;
      if (response.ok && typeof access === "boolean") {
        showEditingTools = access;
        try {
          sessionStorage.setItem(
            editAccessKey,
            JSON.stringify({ sheetId: currentSheet, canEdit }),
          );
        } catch {}
      }
      updateCheckActions();
      updateLibraryTools();
    } catch {
      if (sheetId === currentSheet && token === currentToken)
        status(
          "Could not check editing access. You can still browse and scan.",
        );
    } finally {
      if (sheetId === currentSheet && token === currentToken) {
        checkingEditAccess = false;
        updateDisplayStatus();
        keepBookEditVisible = false;
        renderLending();
        updateCatalogEditButtons();
        importButton.classList.remove("awaiting-edit-access");
        importButton.disabled = !canEdit;
        addBookButton.classList.remove("awaiting-edit-access");
        addBookButton.hidden = !canEdit;
        addBookButton.disabled = !canEdit;
      }
    }
  }

  // Main navigation
  function viewFromUrl() {
    const path = new URL(window.location.href).pathname;
    return Object.keys(mainRoutes).find((view) => {
      const routePath = appRoot.pathname + mainRoutes[view].path;
      return path === routePath || path === routePath + ".html";
    });
  }
  function updateMainViewUrl(view, historyMethod) {
    const nextView = view === "loans" && !loansEnabled ? "library" : view;
    const currentUrl = new URL(window.location.href);
    const nextUrl = new URL(mainRoutes[nextView].path, appRoot);
    if (
      historyMethod === "replaceState" ||
      nextUrl.pathname === currentUrl.pathname
    ) {
      nextUrl.search = currentUrl.search;
      nextUrl.hash = currentUrl.hash;
      if (nextUrl.searchParams.has("_update"))
        nextUrl.searchParams.delete("_update");
    }
    if (nextUrl.href !== currentUrl.href)
      window.history[historyMethod](null, "", nextUrl.href);
    return nextView;
  }
  function setMainView(view, historyMethod = "pushState") {
    renderMainView(updateMainViewUrl(view, historyMethod));
  }
  function renderMainView(view = mainView) {
    const previousView = mainView;
    mainView = view;
    if (
      previousView === "settings" &&
      view !== "settings" &&
      !updateAppButton.disabled &&
      appUpdateFeedback.textContent
    ) {
      appUpdateFeedback.textContent = "";
      $("header-meta").hidden = !libraryConnected;
    }
    $("scan-view").hidden = view !== "scan";
    $("library").hidden = view !== "library";
    $("loans-view").hidden = view !== "loans";
    $("settings-dialog").hidden = view !== "settings";
    for (const [name, route] of Object.entries(mainRoutes)) {
      const link = $(route.link);
      if (name === view) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    const navigation = $("mode-toggle");
    navigation.removeAttribute("data-initializing");
    if (!navigation.classList.contains("navigation-ready")) {
      window.requestAnimationFrame?.(() =>
        window.requestAnimationFrame(() =>
          navigation.classList.add("navigation-ready"),
        ),
      );
    }
    if (view !== "scan" || !libraryConnected) {
      resetOwnershipCheck();
      checkScanner.stop?.().catch(() => {});
      setCameraPermissionHelp();
    } else {
      refreshCameraPermission();
    }
    if (
      libraryConnected &&
      view === "library" &&
      lastLibrarySearch !== $("search").value
    )
      renderCatalog();
    else if (libraryConnected && view === "library") restoreColumnWidths();
    if (view === "loans") {
      renderLending();
      loadLending();
    }
    if (view !== previousView) window.scrollTo?.(0, 0);
    document.documentElement?.removeAttribute("data-app-loading");
  }
  for (const [view, route] of Object.entries(mainRoutes)) {
    $(route.link).addEventListener("click", (event) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      event.preventDefault();
      setMainView(view);
    });
  }
  window.addEventListener("popstate", () => {
    setMainView(viewFromUrl() || "library", "replaceState");
  });

  // ISBN checks and scanner controls
  const previewIsbn = $("check-preview-isbn");
  const photoPreview = $("check-photo-preview");
  const photoStatus = $("check-photo-status");
  const checkResult = $("check-result");
  const checkResultTitle = $("check-result-title");
  const checkResultDetail = $("check-result-detail");
  const checkTitleStatus = $("check-title-status");
  const checkResultActions = $("check-result-actions");
  const addEditionButton = $("check-add-edition");
  const checkSaveStatus = $("check-save-status");
  const ownedEditions = $("owned-editions");
  const ownedEditionList = $("owned-edition-list");
  let cameraOpen = false,
    cameraFrozen = false,
    copyFeedbackTimer;
  let saveCheckedEdition, photoUrl;
  addEditionButton.addEventListener("click", () => saveCheckedEdition?.());
  previewIsbn.addEventListener("click", async () => {
    const isbn = previewIsbn.value;
    const sequence = checkSequence;
    if (!isbn || previewIsbn.hidden) return;
    let copied = true;
    try {
      await window.navigator.clipboard.writeText(isbn);
    } catch {
      copied = false;
    }
    if (sequence !== checkSequence || previewIsbn.hidden) return;
    $("check-announcement").textContent = copied
      ? "ISBN copied"
      : "Couldn’t copy ISBN";
    clearTimeout(copyFeedbackTimer);
    previewIsbn.toggleAttribute("data-copied", copied);
    if (copied)
      copyFeedbackTimer = setTimeout(
        () => previewIsbn.removeAttribute("data-copied"),
        1500,
      );
  });
  function clearCheckResult() {
    checkResult.hidden = true;
    checkResultTitle.textContent = "";
    checkResultDetail.textContent = "";
    checkTitleStatus.textContent = "";
    checkTitleStatus.hidden = true;
    checkTitleStatus.classList.remove("is-checking");
    showOwnedEditions([]);
    checkResultActions.hidden = true;
    addEditionButton.hidden = true;
    addEditionButton.disabled = false;
    checkSaveStatus.textContent = "";
    saveCheckedEdition = undefined;
    $("check-announcement").textContent = "";
    clearTimeout(copyFeedbackTimer);
    previewIsbn.removeAttribute("data-copied");
    previewIsbn.hidden = true;
    previewIsbn.value = "";
    previewIsbn.textContent = "";
    updateScanButton();
  }

  function showCheckResult(announcement) {
    const firstResult = checkResult.hidden;
    checkResult.hidden = false;
    updateScanButton();
    if (firstResult && !cameraFrozen)
      checkResultTitle.focus?.({ preventScroll: true });
    const liveStatus = $("check-announcement");
    if (liveStatus.textContent !== announcement)
      liveStatus.textContent = announcement;
  }
  function showIsbnForm(show) {
    $("check-isbn-form").hidden = !show;
    $("check-isbn-open").setAttribute("aria-expanded", String(show));
    $("check-isbn-error").textContent = "";
    if (show) $("check-isbn").focus();
  }
  function clearCheckPhoto() {
    photoStatus.textContent = "";
    if (!photoUrl) return;
    photoPreview.hidden = true;
    photoPreview.removeAttribute("src");
    URL.revokeObjectURL(photoUrl);
    photoUrl = undefined;
  }
  function resetOwnershipCheck() {
    checkSequence++;
    setCameraOpen(false);
    clearCheckResult();
    showIsbnForm(false);
    clearCheckPhoto();
  }
  function returnToCheck() {
    setSearchText("");
    $("check-isbn").value = "";
    resetOwnershipCheck();
    window.scrollTo?.(0, 0);
  }
  $("check-isbn-open").addEventListener("click", async () => {
    const sequence = await closeCheckScanner();
    if (sequence === checkSequence && mainView === "scan") {
      clearCheckResult();
      showIsbnForm(true);
    }
  });
  $("check-isbn-cancel").addEventListener("click", () => {
    showIsbnForm(false);
    $("check-isbn-open").focus();
  });
  $("check-isbn-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const isbn = normalizeIsbn($("check-isbn").value);
    if (!isbn) {
      $("check-isbn-error").textContent = "Enter a valid ISBN-10 or ISBN-13.";
      $("check-isbn").focus();
      return;
    }
    checkIsbn(isbn);
  });
  function renderCardPreview(view) {
    const sample = {
      title: "The Lantern Garden",
      author: "Ada Webb",
      illustrator: "Kit Lin",
      category: "Fiction",
      publication_year: "1911",
      shelf_location: "Reading nook",
      language: "English",
      series_name: "Garden Tales",
      volume_number: "2",
    };
    const book = books[0] || sample;
    $(view + "-preview-label").textContent = books.length
      ? "Live preview"
      : "Live preview · Sample book";
    const mobile = view === "mobile";
    const card = cloneTemplate(
      mobile ? "book-card" : "owned-edition",
    ).firstElementChild;
    if (mobile) {
      card.querySelector(".book-actions").remove();
      card.querySelector(".book-cover").hidden = !showFallbackCovers;
      fillMobileCard(card, book);
    } else {
      fillScanCard(card.querySelector(".owned-book"), book);
    }
    card.querySelector("button").setAttribute("tabindex", "-1");
    $(view + "-preview").replaceChildren(card);
  }

  function cardLines(view, book) {
    return cardLayouts[view]
      .map((fields) =>
        fields
          .map((key) => {
            const value = book[key]?.trim();
            if (!value) return "";
            if (view === "mobile") {
              if (key === "shelf_location") return "Shelf: " + value;
              if (key === "volume_number") return "Vol. " + value;
              if (key === "series_name") return value;
            }
            return displayDefaults.scan.includes(key)
              ? value
              : fieldLabel(key) + ": " + value;
          })
          .filter(Boolean)
          .join(" · "),
      )
      .filter(Boolean);
  }

  function fillMobileCard(entry, book) {
    const lines = cardLines("mobile", book);
    const title = entry.querySelector(".book-title-button");
    title.textContent = lines.shift() || book.title;
    title.setAttribute("aria-label", "View " + book.title);
    const details = entry.querySelector(".book-details");
    const reason = details.querySelector(".duplicate-reason");
    reason.remove();
    for (const line of lines) {
      const text = cloneTemplate("card-line").firstElementChild;
      text.textContent = line;
      details.append(text);
    }
    details.append(reason);
  }

  function fillScanCard(link, book) {
    link.querySelector(".book-cover").hidden = !showFallbackCovers;
    const lines = cardLines("scan", book);
    link.querySelector("strong").textContent = lines.shift() || book.title;
    const details = link.querySelectorAll("small");
    for (const detail of details) {
      detail.textContent = lines.shift() || "";
      detail.hidden = !detail.textContent;
    }
    for (const line of lines) {
      const detail = document.createElement("small");
      detail.className = "small-text muted";
      detail.textContent = line;
      link.children[1].append(detail);
    }
  }

  function showOwnedEditions(matchingBooks, { exact = false } = {}) {
    ownedEditionList.replaceChildren();
    ownedEditions.hidden = !matchingBooks.length;
    if (ownedEditions.hidden) return;

    const heading = $("owned-editions-title");
    heading.textContent =
      matchingBooks.length === 1 ? "Edition you own" : "Editions you own";
    heading.hidden = exact;
    ownedEditions.classList.toggle("exact-match", exact);
    for (const book of matchingBooks) {
      const edition = cloneTemplate("owned-edition").firstElementChild;
      const link = edition.querySelector(".owned-book");
      link.addEventListener("click", () => showDetails(book));
      fillScanCard(link, book);
      ownedEditionList.append(edition);
    }
  }

  async function checkIsbn(value) {
    if (!libraryConnected) return;
    const sequence = ++checkSequence;
    const isbn = normalizeIsbn(value);
    const isCurrent = () => sequence === checkSequence && mainView === "scan";
    clearCheckResult();
    showIsbnForm(false);

    function showExact(matches) {
      checkResultTitle.textContent = "Match Found";
      checkResultDetail.textContent = "Same ISBN in your library";
      checkTitleStatus.hidden = true;
      showOwnedEditions(matches, { exact: true });
      showCheckResult("Match Found. You own this edition.");
    }
    if (!isbn) {
      checkResultTitle.textContent = "Invalid ISBN";
      checkResultDetail.textContent = "Enter a valid ISBN-10 or ISBN-13.";
      showCheckResult(checkResultTitle.textContent);
      return;
    }
    previewIsbn.value = isbn;
    previewIsbn.textContent = "ISBN-13: " + isbn;
    previewIsbn.setAttribute("aria-label", "Copy ISBN-13: " + isbn);
    previewIsbn.hidden = false;
    const localMatch = matchBook(isbn, null, books);
    if (localMatch.kind === "exact") {
      showExact(localMatch.books);
      return;
    }

    checkResultActions.hidden = false;
    checkResultTitle.textContent = "Checking for a Match…";
    checkResultDetail.textContent = "No matching ISBN in your library";
    checkTitleStatus.hidden = false;
    let metadata;
    let shownKind;
    let saving = false;
    let finished = false;
    const graceTimer = setTimeout(() => {
      if (!isCurrent()) return;
      checkTitleStatus.textContent = "Checking for the same title and author…";
      checkTitleStatus.classList.add("is-checking");
      showCheckResult(
        [checkResultDetail.textContent, checkTitleStatus.textContent].join(
          ". ",
        ),
      );
    }, 250);

    function publish(values, { allowSave = true } = {}) {
      if (!isCurrent() || finished) return;
      clearTimeout(graceTimer);
      metadata = values;
      const match = matchBook(isbn, metadata, books);
      checkTitleStatus.classList.remove("is-checking");
      if (match.kind === "exact") {
        finished = true;
        addEditionButton.hidden = true;
        saveCheckedEdition = undefined;
        showExact(match.books);
        return;
      }
      const hasTitle = Boolean(metadata?.title?.trim());
      checkResultTitle.textContent = {
        possible: "Possible Match Found",
        none: "No Match Found",
        unknown: "No ISBN Match Found",
      }[match.kind];
      checkResultDetail.textContent = {
        possible: match.books.some((book) => normalizeIsbn(book.isbn))
          ? "Same title and author, different ISBN"
          : "Same title and author, no valid ISBN on file",
        none: "No match by ISBN or by title and author",
        unknown: "No matching ISBN. Couldn’t check title and author",
      }[match.kind];
      checkTitleStatus.textContent =
        match.kind === "possible"
          ? ""
          : hasTitle
            ? [
                metadata.title,
                metadata.author,
                metadata.illustrator &&
                  "Illustrated by " + metadata.illustrator,
              ]
                .filter(Boolean)
                .join(" · ")
            : "Couldn’t find book details. Use + in Library to add it manually.";
      checkTitleStatus.hidden = !checkTitleStatus.textContent;
      if (shownKind !== match.kind) {
        showOwnedEditions(match.books);
        shownKind = match.kind;
      }
      saveCheckedEdition = hasTitle && allowSave ? saveEdition : undefined;
      if (!saving)
        addEditionButton.textContent =
          match.kind === "possible" ? "Add this edition" : "Add book";
      updateCheckActions();
      showCheckResult(
        [checkResultDetail.textContent, checkTitleStatus.textContent]
          .filter(Boolean)
          .join(". "),
      );
    }

    async function saveEdition() {
      if (
        !canEdit ||
        writesBlocked() ||
        finished ||
        !isCurrent() ||
        !metadata?.title?.trim()
      )
        return;
      saving = busy = true;
      renderLending();
      const label = addEditionButton.textContent;
      const moveFocus = document.activeElement === addEditionButton;
      addEditionButton.disabled = true;
      addEditionButton.textContent = "Adding…";
      checkSaveStatus.textContent = "";
      checkScanner.stop({ keepFrame: true }).catch(() => {});
      try {
        if (missingHeaders().length)
          throw new Error("Update the library before adding this book.");
        const data = await api(bookValuesPath);
        const rows = data.values || [];
        if (JSON.stringify(rows[0] || []) !== JSON.stringify(sheetHeaders))
          throw new Error(
            "The Books headers changed. Refresh the library before trying again.",
          );
        const isbnColumn = sheetHeaders.indexOf("isbn");
        const existing = rows
          .slice(1)
          .filter((row) => normalizeIsbn(row[isbnColumn]) === isbn);
        if (existing.length) {
          finished = true;
          if (isCurrent())
            showExact(existing.map((row) => record(row, sheetHeaders)));
        } else {
          const timestamp = new Date().toISOString();
          const book = Object.fromEntries(
            headers.map((key) => [key, String(metadata[key] ?? "").trim()]),
          );
          Object.assign(book, {
            id: crypto.randomUUID(),
            isbn,
            created_at: timestamp,
            updated_at: timestamp,
          });
          await appendBook(book);
          books.unshift(book);
          updateLibraryCount();
          renderCatalog();
          finished = true;
          if (isCurrent()) {
            checkResultTitle.textContent = "Added to your library";
            checkResultDetail.textContent = [
              book.title,
              book.author,
              book.illustrator && "Illustrated by " + book.illustrator,
            ]
              .filter(Boolean)
              .join(" · ");
            checkTitleStatus.hidden = true;
            showOwnedEditions([]);
            showCheckResult(checkResultTitle.textContent);
          }
        }
        if (isCurrent()) {
          addEditionButton.hidden = true;
          saveCheckedEdition = undefined;
          updateCheckActions();
          if (moveFocus) $("scan-start").focus?.({ preventScroll: true });
        }
        try {
          await refresh({ minimumIndicatorTime: 0 });
        } catch (error) {
          status("Could not refresh the library: " + message(error));
        }
      } catch (error) {
        if (isCurrent())
          checkSaveStatus.textContent =
            "Couldn’t confirm the save. " + message(error);
      } finally {
        saving = busy = false;
        renderLending();
        if (isCurrent()) {
          addEditionButton.disabled = false;
          addEditionButton.textContent = label;
        }
      }
    }

    try {
      const lookup = await bookLookup.lookupBookMetadata(
        isbn,
        ({ metadata: google }) => {
          if (google.title?.trim() && google.author?.trim())
            publish(google, { allowSave: false });
        },
      );
      publish(lookup.metadata);
    } catch {
      publish(metadata);
    }
  }
  function updateCheckActions() {
    addEditionButton.hidden = !saveCheckedEdition || !canEdit;
    updateScanButton();
  }
  function updateScanButton() {
    const button = $("scan-start");
    button.classList.toggle("connect-button", !libraryConnected);
    $("scan-start-subtitle").hidden = libraryConnected;
    const hasResult = !checkResult.hidden;
    if (libraryConnected)
      $("scan-start-title").textContent = cameraOpen
        ? "Close scanner"
        : hasResult || cameraFrozen
          ? "Scan another book"
          : "Scan book";
    button.setAttribute("aria-expanded", String(cameraOpen));
  }
  const cameraPermissionToggle = $("camera-permission-toggle");
  const cameraPermissionPanel = $("camera-permission-panel");
  const cameraPermissionTitle = $("camera-permission-title");
  const cameraPermissionClose = $("camera-permission-close");
  const isMacSafari = !isIOS && /Macintosh/i.test(userAgent) && isSafari;
  $("camera-permission-copy-ios").hidden = !isIOS;
  $("camera-permission-copy-mac-safari").hidden = !isMacSafari;
  $("camera-permission-copy-android").hidden = !isAndroid;
  $("camera-permission-copy-browser").hidden =
    isIOS || isMacSafari || isAndroid;
  let cameraPermissionState = null;
  let cameraPermissionRequest = 0;
  let cameraRequestDenied = false;
  function showCameraPermissionPanel(kind) {
    if (kind) {
      cameraPermissionTitle.textContent =
        kind === "denied" ? "Camera access denied" : "Repeated camera prompts";
      cameraPermissionPanel.classList.toggle("is-denied", kind === "denied");
    }
    cameraPermissionPanel.hidden = !kind;
    cameraPermissionClose.hidden = !kind;
    cameraPermissionToggle.setAttribute(
      "aria-expanded",
      String(kind === "prompt"),
    );
  }
  function setCameraPermissionHelp(state, { reopen = false } = {}) {
    cameraPermissionRequest++;
    if (state === "granted") cameraRequestDenied = false;
    if (state === cameraPermissionState && !reopen) return;
    cameraPermissionState = state;
    cameraPermissionToggle.hidden = state !== "prompt";
    showCameraPermissionPanel(
      state === "denied" && !photoUrl ? "denied" : undefined,
    );
  }
  async function refreshCameraPermission() {
    // Let the Scan action be the first camera interaction in iOS Home Screen apps.
    if ((isIOS && standalone) || !libraryConnected || mainView !== "scan")
      return;
    const request = ++cameraPermissionRequest;
    let permission;
    try {
      permission = await window.navigator.permissions?.query({
        name: "camera",
      });
    } catch {
      /* Camera permission queries are unavailable in some browsers. */
    }
    if (request !== cameraPermissionRequest) return;
    const state = permission?.state;
    // Safari can still report "prompt" after a live camera request was denied.
    const keepDenial =
      cameraRequestDenied &&
      (!state || (state === "prompt" && (isIOS || isMacSafari)));
    setCameraPermissionHelp(keepDenial ? "denied" : state);
  }
  cameraPermissionToggle.addEventListener("click", () => {
    showCameraPermissionPanel(
      cameraPermissionPanel.hidden ? "prompt" : undefined,
    );
  });
  cameraPermissionClose.addEventListener("click", () => {
    showCameraPermissionPanel();
    const returnFocus =
      cameraPermissionState === "denied"
        ? $("scan-start")
        : cameraPermissionToggle;
    returnFocus.focus?.({ preventScroll: true });
  });
  function setCameraOpen(open, frozen = false) {
    cameraOpen = open;
    cameraFrozen = frozen;
    $("check-camera").hidden = !open && !frozen;
    $("check-camera").classList.toggle("camera-frozen", frozen);
    $("check-camera").inert = frozen;
    $("check-preview").classList.toggle("recognized", frozen);
    $("check-status").textContent = "";
    updateScanButton();
  }
  async function closeCheckScanner() {
    const sequence = ++checkSequence;
    setCameraOpen(false);
    clearCheckPhoto();
    await checkScanner.stop();
    return sequence;
  }
  async function startCheckScanner() {
    if (!libraryConnected) return;
    const scanId = ++checkSequence;
    if (cameraFrozen || !$("check-result").hidden) $("check-isbn").value = "";
    showIsbnForm(false);
    clearCheckResult();
    clearCheckPhoto();
    setCameraOpen(true);
    $("check-preview").classList.add("loading");
    $("scan-start").focus?.({ preventScroll: true });
    try {
      await checkScanner.start(
        (value) => {
          if (scanId !== checkSequence || $("check-camera").hidden) return;
          checkScanner.hold(30000);
          setCameraOpen(false, true);
          checkIsbn(value);
        },
        (value) => {
          if (
            scanId === checkSequence &&
            cameraOpen &&
            value !== "Starting camera…" &&
            value !== scanGuidance
          ) {
            $("check-status").textContent = value;
          }
        },
      );
      if (scanId === checkSequence) {
        $("check-preview").classList.remove("loading");
        setCameraPermissionHelp("granted");
      }
    } catch (error) {
      if (scanId !== checkSequence || $("check-camera").hidden) return;
      $("check-preview").classList.remove("loading");
      if (error.name === "NotAllowedError") {
        cameraRequestDenied = true;
        setCameraOpen(false);
        setCameraPermissionHelp("denied", { reopen: true });
        $("check-announcement").textContent = cameraPermissionTitle.textContent;
      } else {
        $("check-status").textContent = message(error);
      }
    }
  }
  $("scan-start").addEventListener("click", () => {
    if (!libraryConnected) return connect();
    return cameraOpen ? closeCheckScanner() : startCheckScanner();
  });
  function refreshForegroundState() {
    if (document.hidden) return;
    checkSessionExpiry();
    refreshCameraPermission();
  }
  window.addEventListener("pageshow", refreshForegroundState);
  window.addEventListener("focus", refreshForegroundState);
  document.addEventListener?.("visibilitychange", () => {
    if (!document.hidden) {
      refreshForegroundState();
      return;
    }
    if ($("check-camera").hidden) return;
    if (cameraOpen) {
      checkSequence++;
      setCameraOpen(false);
      checkScanner.stop().catch(() => {});
    } else checkScanner.stop({ keepFrame: true }).catch(() => {});
  });
  $("check-photo-open").addEventListener("click", () =>
    $("check-photo").click(),
  );
  $("check-photo").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = "";
    const sequence = await closeCheckScanner();
    if (sequence !== checkSequence || mainView !== "scan") return;
    clearCheckResult();
    showIsbnForm(false);
    showCameraPermissionPanel();
    photoStatus.textContent = "Reading barcode…";
    try {
      photoUrl = URL.createObjectURL(file);
      photoPreview.src = photoUrl;
      photoPreview.hidden = false;
      const value = await checkScanner.scanFile(file);
      if (sequence !== checkSequence || mainView !== "scan") return;
      photoStatus.textContent = "";
      if (value) checkIsbn(value);
    } catch {
      if (sequence === checkSequence)
        photoStatus.textContent =
          "No barcode found. Try another photo or enter the ISBN manually.";
    }
  });

  // Google Sheets and library setup
  async function assignBookId(book, button) {
    if (writesBlocked()) return;
    if (!sheetHeaders.includes("updated_at")) {
      status(
        "Update the library before assigning an ID so the update time can be recorded.",
      );
      return;
    }
    busy = true;
    if (button) button.disabled = true;
    status("Checking the book before assigning an ID…");
    try {
      const data = await api(bookValuesPath);
      const rows = data.values || [];
      if (JSON.stringify(rows[0] || []) !== JSON.stringify(sheetHeaders))
        throw new Error("The headers changed. Refresh and try again.");
      const matches = [];
      rows.slice(1).forEach((row, index) => {
        const candidate = record(row, sheetHeaders);
        if (
          !candidate.id &&
          headers.every((key) => candidate[key] === book[key])
        )
          matches.push(index + 2);
      });
      if (matches.length !== 1)
        throw new Error(
          matches.length
            ? "More than one matching row has no ID. Make the rows distinct in the Sheet first."
            : "This row changed or already has an ID. Refresh and try again.",
        );
      const id = crypto.randomUUID();
      const timestamp = new Date().toISOString();
      await api("/values:batchUpdate", {
        method: "POST",
        body: JSON.stringify({
          valueInputOption: "RAW",
          data: [
            {
              range:
                "'Books'!" + column(sheetHeaders.indexOf("id")) + matches[0],
              values: [[id]],
            },
            {
              range:
                "'Books'!" +
                column(sheetHeaders.indexOf("updated_at")) +
                matches[0],
              values: [[timestamp]],
            },
          ],
        }),
      });
      try {
        await refresh();
        status("ID assigned. You can now edit the book.");
      } catch (error) {
        status("ID assigned, but refresh failed: " + message(error));
      }
      return id;
    } catch (error) {
      status(
        "Could not confirm ID assignment: " +
          message(error) +
          " Refresh before trying again.",
      );
    } finally {
      busy = false;
      if (button) button.disabled = false;
      renderLending();
    }
  }
  async function assignDetailsId(book) {
    if (
      !canEdit ||
      !libraryConnected ||
      !$("editor").open ||
      editMode ||
      editingBook !== book ||
      book.id
    )
      return;
    const id = await assignBookId(book);
    if (id && $("editor").open && !editMode && editingBook === book) {
      editingBook = { ...book, id };
      updateNavigationRecord();
      $("edit-from-details").hidden = !canEdit;
      renderLending();
    }
  }
  function useGoogleSession(session) {
    activateSession(session);
    try {
      sessionStorage.removeItem(cacheKey);
      sessionStorage.removeItem(loanCacheKey);
      sessionStorage.removeItem(editAccessKey);
    } catch {}
    try {
      localStorage.setItem(sessionKey, JSON.stringify(session));
    } catch {}
  }
  function resetLibraryViewState() {
    duplicatesMode = false;
    sortField = "";
    sortDirection = 1;
    $("library-sort").value = "";
    setSearchText("");
    $("check-isbn").value = "";
    resetOwnershipCheck();
    checkScanner.stop?.().catch(() => {});
  }
  function openPicker(session, attempt) {
    if (attempt !== connectionAttempt) return;
    const mine = new google.picker.DocsView(google.picker.ViewId.SPREADSHEETS);
    const shared = new google.picker.DocsView(
      google.picker.ViewId.SPREADSHEETS,
    ).setOwnedByMe(false);
    new google.picker.PickerBuilder()
      .addView(mine)
      .addView(shared)
      .setOAuthToken(session.token)
      .setDeveloperKey(config.apiKey)
      .setAppId(config.appId)
      .setCallback(async (result) => {
        if (
          attempt !== connectionAttempt ||
          result.action !== google.picker.Action.PICKED
        )
          return;
        if (writesBlocked()) {
          connectionStatus(
            "Finish the current library action before switching libraries.",
          );
          return;
        }
        const id = result.docs?.[0]?.id;
        if (!id) return;
        busy = true;
        renderLending();
        try {
          const catalog = await loadCatalog({ id, accessToken: session.token });
          if (attempt !== connectionAttempt) return;
          const switchingLibrary = id !== sheetId;
          if (libraryConnected && switchingLibrary) resetLibraryViewState();
          canEdit = false;
          useGoogleSession(session);
          sheetId = id;
          rememberSheet(id, catalog.title);
          const updatedAt = Date.now();
          applyCatalog(catalog, updatedAt);
          if (switchingLibrary)
            setLoansEnabled(catalog.lending.sheetId !== null);
          showLibrary();
          showCatalogUpdated(updatedAt);
        } catch (error) {
          if (attempt === connectionAttempt)
            connectionStatus(
              "Could not open the selected Sheet: " + message(error),
            );
        } finally {
          busy = false;
          renderLending();
        }
      })
      .build()
      .setVisible(true);
  }
  function loadPicker(session, attempt) {
    if (pickerReady) {
      openPicker(session, attempt);
      return;
    }
    gapi.load("picker", {
      callback: () => {
        pickerReady = true;
        openPicker(session, attempt);
      },
      onerror: () => {
        if (attempt === connectionAttempt)
          connectionStatus("Google Picker could not load. Please try again.");
      },
      timeout: 10000,
      ontimeout: () => {
        if (attempt === connectionAttempt)
          connectionStatus(
            "Google Picker took too long to load. Please try again.",
          );
      },
    });
  }
  async function createLibrary(name) {
    if (creatingLibrary) return;
    creatingLibrary = true;
    try {
      const accessToken = token;
      checkSessionExpiry();
      if (token !== accessToken) return;
      connectionStatus("Creating your library…");
      let response;
      try {
        response = await fetch(
          "https://sheets.googleapis.com/v4/spreadsheets",
          {
            method: "POST",
            headers: {
              Authorization: "Bearer " + accessToken,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              properties: { title: name },
              sheets: [
                {
                  properties: {
                    title: "Books",
                    gridProperties: { frozenRowCount: 1 },
                  },
                  data: [
                    {
                      startRow: 0,
                      startColumn: 0,
                      rowData: [
                        {
                          values: preferredHeaders.map((header) => ({
                            userEnteredValue: { stringValue: header },
                          })),
                        },
                      ],
                    },
                  ],
                },
                loanSheet.definition(),
              ],
            }),
          },
        );
      } catch {
        throw new Error(
          "Could not confirm creation. Check Google Drive before trying again.",
        );
      }
      if (response.status === 401) expireSession(accessToken);
      const data = await response.json().catch(() => ({}));
      if (token !== accessToken) return;
      if (!response.ok || !data.spreadsheetId)
        throw new Error(
          data.error?.message ||
            "The creation result could not be confirmed. Check Google Drive before trying again.",
        );
      const newId = data.spreadsheetId;
      let catalog;
      try {
        catalog = await loadCatalog({ id: newId, accessToken });
      } catch (error) {
        throw new Error(
          "The new spreadsheet was created, but could not be opened. Find it in Google Drive and reconnect. " +
            message(error),
        );
      }
      if (token !== accessToken) return;
      // Activate the new spreadsheet only after its headers and catalog are ready,
      // so a write can never target it with the previous library's header order.
      sheetId = newId;
      rememberSheet(newId, catalog.title || data.properties?.title || name);
      setLoansEnabled(false);
      const updatedAt = Date.now();
      applyCatalog(catalog, updatedAt);
      resetLibraryViewState();
      showLibrary();
      showCatalogUpdated(updatedAt);
      status("New library created.");
    } finally {
      creatingLibrary = false;
      renderLending();
    }
  }
  async function reconnectLibrary(session, id, attempt) {
    try {
      const catalog = await loadCatalog({ id, accessToken: session.token });
      if (attempt !== connectionAttempt) return;
      useGoogleSession(session);
      sheetId = id;
      const updatedAt = Date.now();
      applyCatalog(catalog, updatedAt);
      showLibrary();
      showCatalogUpdated(updatedAt);
    } catch (error) {
      if (attempt !== connectionAttempt) return;
      if ([401, 403, 404].includes(error.status)) {
        try {
          if (readSavedSession()?.token === session.token)
            localStorage.removeItem(sessionKey);
        } catch {}
      }
      if (error.status === 403 || error.status === 404) {
        reconnectWithAccountChooser = true;
        connectionStatus(
          "Could not open the saved Sheet. Tap Reconnect to choose another Google account.",
        );
      } else {
        connectionStatus(
          "Could not open the remembered Sheet: " + message(error),
        );
      }
    } finally {
      if (attempt === connectionAttempt) setReconnecting(false);
    }
  }
  function connect(mode = "connect", libraryName = "") {
    if (writesBlocked() || reconnecting) return;
    if (mode === "choose") {
      checkSessionExpiry();
      if (!libraryConnected || !token) return;
    }
    const attempt = ++connectionAttempt;
    $("connect-status").hidden = true;
    $("settings-connect-status").hidden = true;
    if (!libraryConnected) $("check-status").textContent = "";
    if (!config.clientId || !config.apiKey || !config.appId) {
      connectionStatus(
        "Setup needed: add the Google Cloud identifiers to assets/js/config.js. See the setup guide.",
      );
      return;
    }
    if (mode === "choose") {
      if (window.gapi)
        loadPicker({ token, expiresAt: sessionExpiresAt }, attempt);
      else
        connectionStatus("Google Picker is still loading. Please try again.");
      return;
    }
    const reconnectSheet = mode === "connect" ? rememberedSheet : "";
    const preferRecentAccount = reconnectSheet && !reconnectWithAccountChooser;
    const savedSession = preferRecentAccount ? readSavedSession() : undefined;
    if (
      savedSession?.token &&
      Number.isFinite(savedSession.expiresAt) &&
      savedSession.expiresAt > Date.now() + 30000
    ) {
      setReconnecting(true);
      return reconnectLibrary(savedSession, reconnectSheet, attempt);
    }
    if (!window.google?.accounts?.oauth2 || !window.gapi) {
      connectionStatus("Google sign-in is still loading. Please try again.");
      return;
    }
    const loginHint = preferRecentAccount
      ? readReconnectAccount(reconnectSheet)
      : "";
    const failAuthorization = (text) => {
      if (attempt !== connectionAttempt) return;
      connectionAttempt++;
      if (reconnectSheet) setReconnecting(false);
      connectionStatus(text);
    };
    if (reconnectSheet) setReconnecting(true);
    try {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: config.clientId,
        scope,
        error_callback: ({ type }) => {
          if (type === "popup_closed")
            failAuthorization("Google sign-in was closed. Please try again.");
          else if (type === "popup_failed_to_open")
            failAuthorization(
              "Google sign-in could not open. Allow popups for this site and try again.",
            );
          else
            failAuthorization(
              "Google sign-in could not complete. Please try again.",
            );
        },
        callback: async (response) => {
          if (attempt !== connectionAttempt) return;
          if (response.error || !response.access_token) {
            if (
              loginHint &&
              [
                "account_selection_required",
                "login_required",
                "interaction_required",
                "consent_required",
              ].includes(response.error)
            ) {
              reconnectWithAccountChooser = true;
              failAuthorization("Tap Reconnect to choose your Google account.");
            } else {
              failAuthorization(
                "Google authorization was not completed" +
                  (response.error ? ": " + response.error : "."),
              );
            }
            return;
          }
          const session = {
            token: response.access_token,
            expiresAt: Date.now() + Number(response.expires_in) * 1000,
          };
          if (mode === "create") {
            useGoogleSession(session);
            try {
              await createLibrary(libraryName);
            } catch (error) {
              connectionStatus(message(error));
            }
            return;
          }
          if (reconnectSheet)
            return reconnectLibrary(session, reconnectSheet, attempt);
          loadPicker(session, attempt);
        },
      });
      const options = { prompt: preferRecentAccount ? "" : "select_account" };
      if (loginHint) options.login_hint = loginHint;
      client.requestAccessToken(options);
    } catch {
      failAuthorization("Google sign-in could not start. Please try again.");
    }
  }
  async function restoreSession() {
    const session = rememberedSheet ? readSavedSession() : null;
    const restorable =
      session?.token &&
      Number.isFinite(session.expiresAt) &&
      session.expiresAt > Date.now() + 30000;
    const view =
      viewFromUrl() || (restorable && compactLayout?.matches ? "scan" : "library");
    mainView = updateMainViewUrl(view, "replaceState");
    if (!rememberedSheet) {
      showDisconnectedView();
      return;
    }
    if (session?.token && session.expiresAt <= Date.now()) {
      clearSession({ expired: true });
      return;
    }
    if (!restorable) {
      try {
        localStorage.removeItem(sessionKey);
      } catch {}
      showDisconnectedView();
      return;
    }
    activateSession(session);
    sheetId = rememberedSheet;
    let cached = false;
    try {
      const snapshot = JSON.parse(sessionStorage.getItem(cacheKey) || "null");
      if (
        snapshot?.sheetId === sheetId &&
        isDisplaySnapshot(snapshot.display) &&
        Array.isArray(snapshot.books) &&
        snapshot.books.every((book) =>
          headers.every((key) => typeof book[key] === "string"),
        ) &&
        Number.isFinite(snapshot.updatedAt) &&
        Array.isArray(snapshot.sheetHeaders)
      ) {
        sheetHeaders = readHeaders(snapshot.sheetHeaders);
        headerFrozen = snapshot.headerFrozen === true;
        libraryWidth = sheetHeaders.length;
        books = snapshot.books;
        libraryDisplay = {
          id: sheetId,
          accessToken: token,
          revision: 0,
          edits: {},
          remote: snapshot.display,
        };
        configureDisplay();
        lendingTarget = { id: sheetId, accessToken: token };
        restoreLendingSnapshot();
        updateLibraryCount();
        setLibraryLinkLabel(snapshot.title);
        if (!rememberedSheetName) rememberSheet(sheetId, snapshot.title);
        showLibrary();
        renderCatalog();
        cached = true;
      }
    } catch {}
    try {
      if (cached) {
        await refresh();
      } else {
        await refresh({ minimumIndicatorTime: 0 });
        if (token === session.token && sheetId) showLibrary();
      }
    } catch (error) {
      if (token !== session.token) return;
      if (cached && error.status !== 401 && error.status !== 403) {
        status("Showing saved catalog; refresh failed: " + message(error));
        lendingError =
          "Could not load lending. Refresh the library and try again.";
        renderLending();
      } else {
        clearSession();
        connectionStatus(
          "Could not restore your session: " +
            message(error) +
            " Reconnect to try again.",
        );
      }
    }
  }
  $("library-link").addEventListener("click", (event) => {
    if (libraryConnected) return;
    event.preventDefault();
    setMainView("library");
    connect();
  });
  $("signin").addEventListener("click", () => connect());
  $("choose-sheet").addEventListener("click", () => connect("choose"));
  const newLibraryDialog = $("new-library-dialog");
  const newLibraryName = $("new-library-name");
  const visualViewport = window.visualViewport;
  function positionNewLibraryDialog() {
    newLibraryDialog.style.setProperty(
      "--new-library-viewport-top",
      visualViewport.offsetTop + "px",
    );
    newLibraryDialog.style.setProperty(
      "--new-library-viewport-height",
      visualViewport.height + "px",
    );
  }
  if (visualViewport) {
    const repositionOpenDialog = () => {
      if (newLibraryDialog.open) positionNewLibraryDialog();
    };
    visualViewport.addEventListener("resize", repositionOpenDialog);
    visualViewport.addEventListener("scroll", repositionOpenDialog);
  }
  function requestNewLibrary() {
    if (creatingLibrary) return;
    newLibraryName.value = "My Library";
    if (visualViewport) positionNewLibraryDialog();
    newLibraryDialog.showModal();
    newLibraryName.focus();
    newLibraryName.select();
  }
  $("cancel-new-library").addEventListener("click", () =>
    newLibraryDialog.close(),
  );
  $("new-library-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const name = newLibraryName.value.trim();
    if (!name || creatingLibrary) return;
    newLibraryDialog.close();
    if (token)
      createLibrary(name).catch((error) => connectionStatus(message(error)));
    else connect("create", name);
  });
  $("new-library").addEventListener("click", requestNewLibrary);
  $("remember-google-account").addEventListener("change", () => {
    try {
      if ($("remember-google-account").checked) {
        localStorage.setItem(rememberAccountKey, "true");
        return rememberReconnectAccount();
      }
      localStorage.setItem(rememberAccountKey, "false");
      localStorage.removeItem(reconnectAccountKey);
    } catch {
      $("remember-google-account").checked = remembersGoogleAccount();
      connectionStatus(
        "Could not save your reconnect preference in this browser.",
      );
    }
  });
  $("disconnect").addEventListener("click", () => {
    rememberSheet("");
    clearSession();
    setMainView("library");
  });
  $("expire-session").addEventListener("click", () => expireSession(token));
  window.addEventListener("storage", (event) => {
    const sheetForgottenWhileReconnecting =
      reconnecting && event.key === storageKey && !event.newValue;
    if (
      !sheetForgottenWhileReconnecting &&
      (event.key !== sessionKey || event.newValue || !token)
    )
      return;
    try {
      const savedSheet = localStorage.getItem(storageKey) || "";
      if (savedSheet && JSON.parse(event.oldValue || "null")?.token !== token)
        return;
      rememberedSheet = savedSheet;
      rememberedSheetName = readRememberedSheetName(savedSheet);
    } catch {}
    clearSession({
      removeSavedSession: false,
      expired: Boolean(rememberedSheet),
    });
  });

  // Library upgrades and CSV transfer
  $("upgrade-library").addEventListener("click", () => {
    if (
      !libraryConnected ||
      !canEdit ||
      writesBlocked() ||
      !libraryWidth ||
      !needsUpdate()
    )
      return;
    const labels = {
      illustrator: "Illustrator",
      publisher: "Publisher",
      publication_year: "Publication year",
      shelf_location: "Shelf location",
      category: "Category",
      description: "Description",
      series_name: "Series name",
      volume_number: "Volume number",
      pages: "Pages",
      updated_at: "Updated at",
    };
    const changes = missingHeaders().map(
      (key) => "Add " + (labels[key] || key),
    );
    if (!headerFrozen) changes.push("Freeze the header row.");
    if (
      JSON.stringify(sheetHeaders) !==
        JSON.stringify(desiredOrder(sheetHeaders)) ||
      missingHeaders().length
    )
      changes.push(
        "Reorder library columns into the standard layout; custom columns follow.",
      );
    const list = $("upgrade-columns");
    list.replaceChildren();
    for (const change of changes) {
      const item = cloneTemplate("upgrade-item").firstElementChild;
      item.textContent = change;
      list.append(item);
    }
    $("upgrade-dialog").showModal();
  });
  $("cancel-upgrade").addEventListener("click", () =>
    $("upgrade-dialog").close(),
  );
  $("confirm-upgrade").addEventListener("click", async () => {
    if (
      !libraryConnected ||
      !canEdit ||
      writesBlocked() ||
      !libraryWidth ||
      !needsUpdate()
    )
      return;
    $("upgrade-dialog").close();
    busy = true;
    $("upgrade-library").disabled = true;
    try {
      status("Checking library columns…");
      const [data, metadata] = await Promise.all([
        api(bookValuesPath + "?valueRenderOption=FORMULA"),
        api(
          "?fields=sheets(properties(sheetId,title,gridProperties(frozenRowCount,columnCount)))",
        ),
      ]);
      const rows = data.values || [],
        names = readHeaders(rows[0] || []);
      if (JSON.stringify(names) !== JSON.stringify(sheetHeaders))
        throw new Error("The headers changed. Refresh before updating.");
      if (
        names.some((name) => !name) ||
        rows.some((row) =>
          row.slice(names.length).some((value) => value !== ""),
        )
      )
        throw new Error(
          "Some columns with data have no header. Give each column a unique name before updating.",
        );
      if (
        rows.some((row) =>
          row.some(
            (value) => typeof value === "string" && value.startsWith("="),
          ),
        )
      )
        throw new Error(
          "The Books tab contains formulas. Review their references before changing the columns.",
        );
      const sheet = metadata.sheets?.find(
        (item) => item.properties?.title === "Books",
      );
      if (!sheet) throw new Error("Books tab not found.");
      const id = sheet.properties.sheetId,
        missing = missingHeaders(),
        current = [...names, ...missing],
        requests = [];
      const columnCount = sheet.properties.gridProperties?.columnCount || 0;
      if (missing.length) {
        const deficit = names.length + missing.length - columnCount;
        if (deficit > 0)
          requests.push({
            appendDimension: {
              sheetId: id,
              dimension: "COLUMNS",
              length: deficit,
            },
          });
        requests.push({
          updateCells: {
            start: { sheetId: id, rowIndex: 0, columnIndex: names.length },
            rows: [
              {
                values: missing.map((value) => ({
                  userEnteredValue: { stringValue: value },
                })),
              },
            ],
            fields: "userEnteredValue",
          },
        });
      }
      desiredOrder(current).forEach((key, target) => {
        const source = current.indexOf(key);
        if (source === target) return;
        requests.push({
          moveDimension: {
            source: {
              sheetId: id,
              dimension: "COLUMNS",
              startIndex: source,
              endIndex: source + 1,
            },
            destinationIndex: target,
          },
        });
        current.splice(target, 0, current.splice(source, 1)[0]);
      });
      requests.push({
        updateSheetProperties: {
          properties: {
            sheetId: id,
            gridProperties: {
              frozenRowCount: Math.max(
                1,
                sheet.properties.gridProperties?.frozenRowCount || 0,
              ),
            },
          },
          fields: "gridProperties.frozenRowCount",
        },
      });
      if (requests.length)
        await api(":batchUpdate", {
          method: "POST",
          body: JSON.stringify({ requests }),
        });
      await refresh();
      status("Library updated.");
    } catch (error) {
      status("Library update failed: " + message(error));
    } finally {
      busy = false;
      updateLibraryTools();
    }
  });
  let importRows = [],
    importReading = 0;
  $("import-open").addEventListener("click", () => {
    if (!libraryConnected || !canEdit) return;
    importRows = [];
    $("import-file").value = "";
    $("import-status").textContent = "Select a CSV file.";
    $("import-confirm").disabled = true;
    $("import-dialog").showModal();
  });
  $("import-cancel").addEventListener("click", () => {
    if (!busy) {
      importReading++;
      $("import-dialog").close();
    }
  });
  $("import-dialog").addEventListener("cancel", (event) => {
    if (busy) event.preventDefault();
    else importReading++;
  });
  $("import-file").addEventListener("change", async (event) => {
    const file = event.target.files[0],
      request = ++importReading;
    importRows = [];
    $("import-confirm").disabled = true;
    if (!file) {
      $("import-status").textContent = "Select a CSV file.";
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      $("import-status").textContent = "CSV must be 2 MB or smaller.";
      return;
    }
    try {
      const rows = parseCsv(await file.text());
      if (request !== importReading) return;
      const columns = rows.shift()?.map((value) => value.trim()) || [];
      if (!columns.includes("title"))
        throw new Error("CSV must include a title column.");
      if (
        new Set(columns).size !== columns.length ||
        columns.some((key) => !sheetHeaders.includes(key))
      )
        throw new Error("CSV contains duplicate or unrecognized column names.");
      if (rows.length > 1000)
        throw new Error("Import at most 1,000 books at a time.");
      if (rows.some((row) => row.length > columns.length))
        throw new Error("A CSV row has more fields than the header.");
      importRows = rows.map((row) =>
        Object.fromEntries(
          columns.map((key, i) => [key, (row[i] || "").trim()]),
        ),
      );
      if (!importRows.length || importRows.some((book) => !book.title))
        throw new Error("Every imported row needs a title.");
      if (importRows.some((book) => book.isbn && !normalizeIsbn(book.isbn)))
        throw new Error(
          "A row has an invalid ISBN. Correct it or leave it blank.",
        );
      $("import-status").textContent =
        importRows.length +
        " books ready to check. Existing matches will be skipped; new IDs are assigned.";
      $("import-confirm").disabled = false;
    } catch (error) {
      if (request === importReading)
        $("import-status").textContent = message(error);
    }
  });
  $("import-confirm").addEventListener("click", async () => {
    if (!libraryConnected || writesBlocked() || !importRows.length) return;
    if (missingHeaders().length) {
      $("import-status").textContent = "Update the library before importing.";
      return;
    }
    busy = true;
    $("import-confirm").disabled = true;
    $("import-cancel").disabled = true;
    $("import-file").disabled = true;
    renderLending();
    try {
      $("import-status").textContent = "Checking current library…";
      const data = await api(bookValuesPath);
      const rows = data.values || [];
      if (JSON.stringify(rows[0] || []) !== JSON.stringify(sheetHeaders))
        throw new Error("Sheet headers changed. Refresh before importing.");
      const existing = rows.slice(1).map((row) => record(row, sheetHeaders));
      const isbns = new Set(
        existing.map((book) => normalizeIsbn(book.isbn)).filter(Boolean),
      );
      const titleAuthors = new Set(
        existing
          .filter((book) => !normalizeIsbn(book.isbn) && book.title)
          .map(titleAuthorIdentity),
      );
      const timestamp = new Date().toISOString(),
        additions = [];
      for (const book of importRows) {
        const isbn = book.isbn ? normalizeIsbn(book.isbn) : "";
        const identity = titleAuthorIdentity(book);
        if (isbn) {
          if (isbns.has(isbn)) continue;
          isbns.add(isbn);
        } else {
          if (titleAuthors.has(identity)) continue;
          titleAuthors.add(identity);
        }
        const values = {
          ...book,
          isbn,
          id: crypto.randomUUID(),
          created_at: timestamp,
          updated_at: timestamp,
        };
        additions.push(sheetHeaders.map((key) => values[key] || ""));
      }
      if (!additions.length) {
        $("import-status").textContent =
          "No new books to import; all rows match existing books or earlier rows in the file.";
        return;
      }
      $("import-status").textContent =
        "Importing " + additions.length + " books…";
      await api(
        bookValuesPath +
          ":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS",
        { method: "POST", body: JSON.stringify({ values: additions }) },
      );
      const skipped = importRows.length - additions.length;
      importRows = [];
      const result =
        "Imported " +
        additions.length +
        " books" +
        (skipped ? "; skipped " + skipped + " matches." : ".");
      $("import-dialog").close();
      refresh()
        .then(() => status(result))
        .catch((error) =>
          status(result + " Catalog refresh failed: " + message(error)),
        );
    } catch (error) {
      $("import-status").textContent =
        "Import failed or could not be confirmed: " +
        message(error) +
        " Refresh and check the Sheet before retrying.";
    } finally {
      busy = false;
      $("import-confirm").disabled = !importRows.length;
      $("import-cancel").disabled = false;
      $("import-file").disabled = false;
      renderLending();
    }
  });
  $("export-csv").addEventListener("click", () => {
    const exportHeaders = sheetHeaders.length ? sheetHeaders : headers;
    const csv = formatCsv([
      exportHeaders,
      ...books.map((book) => exportHeaders.map((key) => book[key] || "")),
    ]);
    const url = URL.createObjectURL(
      new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "library-export.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  // Book details and editor
  let editorGeneration = 0;
  let editMode = false,
    detailsScrollTop = 0,
    deleteArmed = false,
    deleteTimer;
  function resetDelete() {
    deleteArmed = false;
    clearTimeout(deleteTimer);
    $("delete").textContent = "Delete book";
    $("delete").classList.remove("upgrade-button");
    $("delete").classList.add("secondary");
  }
  const editableFields = [
    "isbn",
    "title",
    "author",
    "illustrator",
    "publisher",
    "publication_year",
    "language",
    "shelf_location",
    "category",
    "description",
    "series_name",
    "volume_number",
    "pages",
    "notes",
  ];
  function hasBookEdits() {
    const { elements } = $("book-form");
    return editableFields.some(
      (key) => elements[key].value !== (editingBook?.[key] || ""),
    );
  }
  function updateBookSaveButton() {
    const canSave = editingBook
      ? hasBookEdits()
      : Boolean($("book-form").elements.title.value.trim());
    $("save").disabled = writesBlocked() || (editMode && !canSave);
  }
  $("book-form").addEventListener("input", updateBookSaveButton);

  function renderBookDetails(book) {
    const value = (key) => String(book[key] ?? "").trim();
    $("book-details-title").textContent = value("title");
    const author = $("book-details-author");
    author.textContent = value("author");
    author.hidden = !author.textContent;
    const illustrator = $("book-details-illustrator");
    illustrator.textContent = value("illustrator")
      ? "Illustrated by " + value("illustrator")
      : "";
    illustrator.hidden = !illustrator.textContent;
    const summary = $("book-details-summary");
    const pages = value("pages");
    summary.textContent = [
      value("category"),
      value("publication_year"),
      pages && pages + (pages === "1" ? " page" : " pages"),
    ]
      .filter(Boolean)
      .join(" · ");
    summary.hidden = !summary.textContent;
    const description = value("description");
    $("book-details-description").textContent = description;
    $("book-description-section").hidden = !description;
    for (const section of ["copy", "edition"]) {
      const list = $("book-details-" + section);
      let hasValues = false;
      for (const row of list.querySelectorAll("[data-detail]")) {
        const key = row.getAttribute("data-detail");
        let text = value(key);
        if (
          key === "language" &&
          /^[a-z]{2,3}$/i.test(text) &&
          Intl.DisplayNames
        ) {
          text =
            new Intl.DisplayNames("en", {
              type: "language",
              fallback: "none",
            }).of(text) || text;
        }
        row.querySelector("dd").textContent = text;
        row.hidden = !text;
        if (text) hasValues = true;
      }
      $("book-" + section + "-section").hidden = !hasValues;
    }
  }
  function setEditorMode(editable) {
    editorGeneration++;
    resetBookDetailsMotion();
    resetDelete();
    editMode = editable;
    const editor = $("editor");
    const title = $("editor-title");
    editor.classList.toggle("view-mode", !editable);
    title.classList.toggle("visually-hidden", !editable);
    title.textContent = editingBook
      ? editable
        ? "Edit book"
        : "Book details"
      : "Add a book";
    title.autofocus = editable;
    $("book-details-heading").hidden = editable;
    $("book-details-content").hidden = editable;
    $("book-primary-fields").hidden = !editable;
    $("book-editor-fields").hidden = !editable;
    $("book-edition-fields").open = !editingBook;
    $("book-notes-fields").open = false;
    $("lookup-results").hidden = true;
    $("lookup-suggestions").replaceChildren();
    $("book-options").open = false;
    $("book-options").hidden = !editable || !canEdit || !editingBook?.id;
    $("close-editor").hidden = editable;
    const backLabel = { library: "Library", loans: "Loans", scan: "Check" }[
      mainView
    ];
    $("close-editor-label").textContent = backLabel || "Close";
    $("close-editor-arrow").hidden = !backLabel;
    $("save").hidden = !editable;
    $("cancel-edit").hidden = !editable;
    $("edit-from-details").hidden = !canEdit || editable || !editingBook?.id;
    if (!editable) renderBookDetails(editingBook);
    updateBookCover();
    updateBookSaveButton();
    renderLending();
    if (!editable && editor.open) loadLending();
    $("editor-body").scrollTop = editable ? 0 : detailsScrollTop;
    if (editable && editor.open) title.focus?.({ preventScroll: true });
  }
  function updateNavigationRecord() {
    if (!catalogNavigation) return;
    const sequence = catalogNavigation.sequence.slice();
    sequence[catalogNavigation.index] = editingBook;
    catalogNavigation = { ...catalogNavigation, sequence };
  }
  function updateBookNavigation() {
    const nav = $("book-navigation");
    const { sequence = [], index = -1 } = catalogNavigation || {};
    nav.hidden = sequence.length < 2 || index < 0 || editMode;
    const position = $("book-navigation-position");
    const label = nav.hidden ? "" : index + 1 + " of " + sequence.length;
    if (position.textContent !== label) position.textContent = label;
    $("previous-book").disabled = nav.hidden || writesBlocked();
    $("next-book").disabled = nav.hidden || writesBlocked();
  }
  function navigateBook(direction, retainControlFocus = false) {
    if (writesBlocked() || editMode || !editorDialog.open || !catalogNavigation)
      return;
    const { sequence, index } = catalogNavigation;
    if (sequence.length < 2 || index < 0) return;
    const nextIndex = (index + direction + sequence.length) % sequence.length;
    const book = sequence[nextIndex];
    // Keep the original list order, but use the latest record for a unique ID.
    const matches = book.id
      ? books.filter((candidate) => candidate.id === book.id)
      : [];
    openEditor(matches.length === 1 ? matches[0] : book, false, {
      sequence,
      index: nextIndex,
    });
    const control = $(direction < 0 ? "previous-book" : "next-book");
    if (retainControlFocus && !control.disabled)
      control.focus?.({ preventScroll: true });
  }
  $("previous-book").addEventListener("click", (event) =>
    navigateBook(-1, event?.detail === 0),
  );
  $("next-book").addEventListener("click", (event) =>
    navigateBook(1, event?.detail === 0),
  );
  function showDetails(book) {
    openEditor(book, false);
  }
  $("edit-from-details").addEventListener("click", () => {
    if (busy || !canEdit || !editingBook?.id) return;
    detailsScrollTop = $("editor-body").scrollTop;
    formStatus("");
    setEditorMode(true);
  });
  function cancelBookDraft() {
    if (busy || !editMode) return;
    if (hasBookEdits() && !window.confirm("Discard unsaved changes?")) return;
    if (!editingBook) {
      closeEditor();
      return;
    }
    stopScanner().catch(() => {});
    const { elements } = $("book-form");
    for (const key of editableFields)
      elements[key].value = editingBook[key] || "";
    formStatus("");
    setEditorMode(false);
    $("edit-from-details").focus?.({ preventScroll: true });
  }
  $("cancel-edit").addEventListener("click", cancelBookDraft);
  function updateBookCover() {
    $("book-cover-panel").hidden =
      !showFallbackCovers || (editMode && Boolean(editingBook));
  }
  function openEditor(book = null, editable = true, navigation = null) {
    if (busy) return;
    catalogNavigation = navigation;
    detailsScrollTop = 0;
    editingBook = book ? { ...book } : null;
    const form = $("book-form");
    form.reset();
    for (const key of editableFields)
      form.elements[key].value = book?.[key] || "";
    formStatus("");
    setEditorMode(editable);
    if (!editorDialog.open) {
      editorDialog.showModal();
      if (!editable) slideBookDetails("translateX(100%)", "translateX(0)");
    }
    if (!editable) {
      $("book-details-title").focus?.({ preventScroll: true });
      renderLending();
      loadLending();
    }
  }
  addBookButton.addEventListener("click", () => {
    if (canEdit && !writesBlocked()) openEditor();
  });
  async function readFreshRows() {
    const data = await api(bookValuesPath);
    const rows = data.values || [];
    if (JSON.stringify(rows[0] || []) !== JSON.stringify(sheetHeaders))
      throw new Error(
        "The Books headers changed. Refresh and check the Sheet before continuing.",
      );
    return rows;
  }
  async function findUnchangedBook(original) {
    const rows = await readFreshRows();
    const matches = [];
    rows.slice(1).forEach((row, index) => {
      if (String(row[sheetHeaders.indexOf("id")] ?? "") === original.id)
        matches.push({ row, number: index + 2 });
    });
    if (matches.length !== 1)
      throw new Error(
        matches.length
          ? "This book ID appears more than once in the Sheet. Resolve the duplicates before editing."
          : "This book was removed or its ID changed. Close this window and refresh the catalog.",
      );
    const current = headers.map(
      (key) => record(matches[0].row, sheetHeaders)[key],
    );
    if (
      current.some(
        (value, index) => value !== String(original[headers[index]] ?? ""),
      )
    )
      throw new Error(
        "This book changed in the Sheet since you opened it. Your changes were not saved. Close this window, refresh, and review the latest version.",
      );
    return matches[0].number;
  }
  // The Sheets values API cannot compare-and-swap, so a collaborator can still
  // move a row or reorder columns between the check above and a write. Re-read
  // after the write and report a conflict instead of claiming success.
  function rowConflict(action) {
    refresh({ minimumIndicatorTime: 0 }).catch(() => {});
    return new Error(
      "This book moved in the Sheet while " +
        action +
        ". Your change may not have been applied. Refresh and review the row.",
    );
  }
  async function assertRowIdentity(rowNumber, expectedId, action) {
    const data = await api(bookValuesPath);
    const rows = data.values || [];
    const freshHeaders = rows[0] || [];
    if (JSON.stringify(freshHeaders) !== JSON.stringify(sheetHeaders))
      throw rowConflict(action);
    const idColumn = freshHeaders.indexOf("id");
    const actualId = String(rows[rowNumber - 1]?.[idColumn] ?? "");
    if (idColumn < 0 || actualId !== (expectedId || ""))
      throw rowConflict(action);
  }
  function appendBook(book) {
    const values = [sheetHeaders.map((key) => book[key] || "")];
    return api(
      bookValuesPath +
        ":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS",
      {
        method: "POST",
        body: JSON.stringify({ values }),
      },
    );
  }
  async function finishChange(label) {
    $("editor").close();
    try {
      await refresh();
    } catch (error) {
      status(label + " Refresh failed: " + message(error));
    }
  }
  function setBookSavePending(pending) {
    busy = pending;
    updateBookSaveButton();
    $("save-label").textContent = pending ? "Saving…" : "Save";
    $("cancel-edit").disabled = pending;
    $("close-editor").disabled = pending;
    $("edit-from-details").disabled = pending;
    $("editor-body").inert = pending;
    renderLending();
  }
  function setBookDeletePending(pending) {
    busy = pending;
    updateBookSaveButton();
    $("delete").disabled = pending;
    $("delete").textContent = pending ? "Deleting…" : "Delete book";
    $("cancel-edit").disabled = pending;
    $("close-editor").disabled = pending;
    $("edit-from-details").disabled = pending;
    $("editor-body").inert = pending;
    renderLending();
  }
  $("delete").addEventListener("click", async () => {
    if (writesBlocked() || !canEdit || !editingBook?.id) return;
    if (!deleteArmed) {
      deleteArmed = true;
      $("delete").textContent = "Confirm delete";
      $("delete").classList.remove("secondary");
      $("delete").classList.add("upgrade-button");
      formStatus("Click Confirm delete to remove this book.");
      deleteTimer = setTimeout(() => {
        resetDelete();
        formStatus("");
      }, 5000);
      return;
    }
    resetDelete();
    setBookDeletePending(true);
    formStatus("Checking for changes…");
    try {
      const targetApi = lendingApi(lendingTarget);
      const metadata = await loanSheet.getMetadata(targetApi);
      const loans = await loanSheet.read(targetApi, metadata);
      if (loanSheet.hasOpenLoan(loans, editingBook.id))
        throw new Error("Resolve the open loan before deleting this book.");
      const rowNumber = await findUnchangedBook(editingBook);
      const ranges = sheetHeaders.map(
        (key) => "'Books'!" + column(sheetHeaders.indexOf(key)) + rowNumber,
      );
      await api("/values:batchClear", {
        method: "POST",
        body: JSON.stringify({ ranges }),
      });
      await assertRowIdentity(rowNumber, "", "deleting");
      await finishChange("Book deleted.");
    } catch (error) {
      formStatus(message(error));
    } finally {
      setBookDeletePending(false);
    }
  });
  let editorScanSequence = 0;
  async function stopScanner() {
    editorScanSequence++;
    $("scan-area").hidden = true;
    await scanner.stop();
  }
  const editorDialog = $("editor");
  editorDialog.addEventListener("keydown", (event) => {
    if (
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      !editorDialog.open ||
      editMode ||
      writesBlocked() ||
      $("book-navigation").hidden ||
      event.target?.closest?.("input, textarea, select, [contenteditable]")
    )
      return;
    const direction =
      event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!direction) return;
    event.preventDefault();
    navigateBook(direction);
  });
  function closeEditor() {
    if (!busy) editorDialog.close();
  }
  editorDialog.addEventListener("click", (event) => {
    if (!editorDialog.open || event.target !== editorDialog) return;
    const rect = editorDialog.getBoundingClientRect();
    const margin = 20;
    const outsideFrame =
      event.clientX < rect.left - margin ||
      event.clientX > rect.right + margin ||
      event.clientY < rect.top - margin ||
      event.clientY > rect.bottom + margin;
    if (!outsideFrame) return;
    if (editMode) cancelBookDraft();
    else closeEditor();
  });
  $("close-editor").addEventListener("click", () => {
    if (busy) return;
    const from = bookDetailsAnimation
      ? getComputedStyle(editorDialog).transform
      : editorDialog.style.transform || "translateX(0)";
    slideBookDetails(from, "translateX(100%)", closeEditor);
  });

  let backSwipe, bookDetailsAnimation;
  function resetBookDetailsMotion() {
    const animation = bookDetailsAnimation;
    backSwipe = undefined;
    bookDetailsAnimation = undefined;
    animation?.cancel();
    editorDialog.style.transform = "";
    editorDialog.classList.remove("is-sliding");
  }

  function slideBookDetails(from, to, onFinish) {
    resetBookDetailsMotion();
    if (
      !compactLayout?.matches ||
      !editorDialog.animate ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
    ) {
      onFinish?.();
      return;
    }
    editorDialog.classList.add("is-sliding");
    const animation = editorDialog.animate(
      [{ transform: from }, { transform: to }],
      {
        duration: 360,
        easing: "cubic-bezier(0.32, 0.08, 0.24, 1)",
        fill: "both",
      },
    );
    bookDetailsAnimation = animation;
    animation.finished.then(
      () => {
        if (bookDetailsAnimation !== animation) return;
        if (editorDialog.open) onFinish?.();
        resetBookDetailsMotion();
      },
      () => {
        if (bookDetailsAnimation === animation) resetBookDetailsMotion();
      },
    );
  }

  function settleBackSwipe(dismiss) {
    if (!backSwipe?.distance) {
      resetBookDetailsMotion();
      return;
    }
    if (dismiss)
      slideBookDetails(
        editorDialog.style.transform,
        "translateX(100%)",
        closeEditor,
      );
    else slideBookDetails(editorDialog.style.transform, "translateX(0)");
  }

  editorDialog.addEventListener("pointerdown", (event) => {
    if (bookDetailsAnimation) return;
    if (backSwipe) {
      settleBackSwipe(false);
      return;
    }
    if (
      !compactLayout?.matches ||
      !editorDialog.open ||
      editMode ||
      busy ||
      event.pointerType !== "touch" ||
      !event.isPrimary ||
      event.clientX > 36 ||
      event.target.closest?.("button, a")
    )
      return;
    backSwipe = { id: event.pointerId, x: event.clientX, y: event.clientY };
  });
  function moveBackSwipe(event) {
    if (event.pointerId !== backSwipe?.id) return;
    const across = event.clientX - backSwipe.x;
    const vertical = Math.abs(event.clientY - backSwipe.y);
    if (backSwipe.distance === undefined) {
      if (Math.max(Math.abs(across), vertical) < 8) return;
      if (across <= vertical) {
        backSwipe = undefined;
        return;
      }
      editorDialog.classList.add("is-sliding");
    }
    backSwipe.distance = Math.max(0, across);
    editorDialog.style.transform = "translateX(" + backSwipe.distance + "px)";
  }
  editorDialog.addEventListener("pointermove", moveBackSwipe);
  editorDialog.addEventListener("pointerup", (event) => {
    if (event.pointerId !== backSwipe?.id) return;
    moveBackSwipe(event);
    if (!backSwipe) return;
    const vertical = Math.abs(event.clientY - backSwipe.y);
    settleBackSwipe(
      backSwipe.distance >= 72 && backSwipe.distance > vertical * 1.5,
    );
  });
  editorDialog.addEventListener("pointercancel", (event) => {
    if (event.pointerId === backSwipe?.id) settleBackSwipe(false);
  });
  editorDialog.addEventListener("cancel", (event) => {
    if (busy || editMode) event.preventDefault();
    if (editMode) cancelBookDraft();
  });
  editorDialog.addEventListener("close", () => {
    catalogNavigation = null;
    resetBookDetailsMotion();
    editorGeneration++;
    resetDelete();
    stopScanner().catch(() => {});
    renderLending();
  });
  $("book-edition-fields").addEventListener("toggle", () => {
    if (!$("book-edition-fields").open && !$("scan-area").hidden)
      stopScanner().catch(() => {});
  });
  $("scan").addEventListener("click", async () => {
    const scanId = ++editorScanSequence;
    const generation = editorGeneration;
    $("scan-area").hidden = false;
    $("scan-status").textContent = scanGuidance;
    $("editor-preview").classList.remove("recognized");
    $("editor-preview").classList.add("loading");
    try {
      await scanner.start(
        async (text) => {
          if (scanId !== editorScanSequence || $("scan-area").hidden) return;
          $("editor-preview").classList.add("recognized");
          await new Promise((resolve) => setTimeout(resolve, 500));
          if (scanId !== editorScanSequence || $("scan-area").hidden) return;
          $("book-form").elements.isbn.value = text;
          updateBookSaveButton();
          await stopScanner();
          if (!busy && generation === editorGeneration)
            formStatus(
              "Barcode captured. Look up the ISBN or enter the details.",
            );
        },
        (text) => {
          if (text !== "Starting camera…") $("scan-status").textContent = text;
        },
      );
      if (scanId === editorScanSequence)
        $("editor-preview").classList.remove("loading");
    } catch (error) {
      if (scanId === editorScanSequence && !$("scan-area").hidden) {
        $("editor-preview").classList.remove("loading");
        $("scan-status").textContent = message(error);
      }
    }
  });
  $("stop-scan").addEventListener("click", () =>
    stopScanner().catch((error) => formStatus(message(error))),
  );
  $("photo").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = "";
    const generation = editorGeneration;
    try {
      const result = await scanner.scanFile(file);
      if (generation !== editorGeneration || busy || !result) return;
      $("book-form").elements.isbn.value = result;
      updateBookSaveButton();
      await stopScanner();
      if (!busy && generation === editorGeneration)
        formStatus("Barcode captured. Look up the ISBN or enter the details.");
    } catch {
      if (generation === editorGeneration)
        $("scan-status").textContent =
          "No barcode found. Try a clearer photo or enter the ISBN manually.";
    }
  });
  $("lookup").addEventListener("click", async () => {
    const form = $("book-form");
    const isbn = normalizeIsbn(form.elements.isbn.value);
    const results = $("lookup-results"),
      resultStatus = $("lookup-status"),
      suggestions = $("lookup-suggestions");
    results.hidden = false;
    suggestions.replaceChildren();
    if (!isbn) {
      resultStatus.textContent = "Enter a valid ISBN-10 or ISBN-13.";
      return;
    }
    form.elements.isbn.value = isbn;
    updateBookSaveButton();
    resultStatus.textContent = "Looking up book details…";
    $("lookup").disabled = true;
    const currentBook = editingBook,
      generation = editorGeneration,
      autoFilled = {},
      userChanged = new Set();
    const isCurrent = () =>
      !busy &&
      editingBook === currentBook &&
      editorGeneration === generation &&
      normalizeIsbn(form.elements.isbn.value) === isbn &&
      $("editor").open;
    function showLookupResult({ metadata, fieldSources }, pending) {
      if (!isCurrent() || !metadata) return;
      suggestions.replaceChildren();
      const values = [
        ["title", "Title", metadata.title],
        ["author", "Author", metadata.author],
        ["illustrator", "Illustrator", metadata.illustrator],
        ["publisher", "Publisher", metadata.publisher],
        ["publication_year", "Publication year", metadata.publication_year],
        ["language", "Language", metadata.language],
        ["pages", "Pages", metadata.pages],
        ["category", "Category", metadata.category],
        ["series_name", "Series name", metadata.series_name],
        ["description", "Description", metadata.description],
      ];
      let filled = 0,
        alternatives = 0;
      for (const [key, label, value] of values) {
        if (!value) continue;
        const current = form.elements[key].value.trim();
        if (autoFilled[key] !== undefined && current !== autoFilled[key]) {
          delete autoFilled[key];
          userChanged.add(key);
        }
        if (
          !userChanged.has(key) &&
          (!current || current === autoFilled[key])
        ) {
          form.elements[key].value = value;
          autoFilled[key] = value;
          filled++;
          continue;
        }
        if (!current) continue;
        if (form.elements[key].value.trim() === value) continue;
        alternatives++;
        const item = cloneTemplate("lookup-suggestion").firstElementChild;
        item.querySelector("p").textContent = label + ": " + value;
        item.querySelector(".lookup-source").textContent =
          "Source: " + fieldSources[key];
        const button = item.querySelector("button");
        button.textContent = "Use this " + label.toLowerCase();
        button.addEventListener("click", () => {
          form.elements[key].value = value;
          updateBookSaveButton();
          item.remove();
        });
        suggestions.append(item);
      }
      updateBookSaveButton();
      resultStatus.textContent = filled
        ? "Filled " +
          filled +
          (filled === 1 ? " empty field." : " empty fields.") +
          " Review the details and save."
        : "No empty fields were filled. Review the details and save.";
      if (alternatives)
        resultStatus.textContent +=
          " The lookup also suggested alternatives below.";
      const usedSources = ["Google Books", "Open Library"].filter((source) =>
        Object.values(fieldSources).includes(source),
      );
      if (usedSources.length)
        resultStatus.textContent +=
          " Sources: " + usedSources.join(" and ") + ".";
      if (pending)
        resultStatus.textContent +=
          " Checking Open Library for missing details…";
    }
    try {
      const result = await bookLookup.lookupBookMetadata(isbn, (partial) =>
        showLookupResult(partial, true),
      );
      if (!isCurrent()) return;
      if (!result.metadata) {
        resultStatus.textContent =
          "No match found. You can enter the details manually.";
        return;
      }
      showLookupResult(result, false);
    } catch (error) {
      if (isCurrent()) resultStatus.textContent = message(error);
    } finally {
      $("lookup").disabled = false;
    }
  });
  $("book-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    if (writesBlocked() || !editMode || (editingBook && !hasBookEdits()))
      return;
    if (missingHeaders().length) {
      formStatus(
        "Update the library before saving book details. Close this window and choose Update library.",
      );
      return;
    }
    const form = event.currentTarget,
      enteredIsbn = form.elements.isbn.value.trim();
    const isbn = normalizeIsbn(enteredIsbn);
    if (enteredIsbn && !isbn) {
      $("book-edition-fields").open = true;
      form.elements.isbn.focus?.();
      formStatus("Enter a valid ISBN-10 or ISBN-13, or leave it blank.");
      return;
    }
    if (isbn) form.elements.isbn.value = isbn;
    if (
      isbn &&
      books.some(
        (book) =>
          book.id !== editingBook?.id && normalizeIsbn(book.isbn) === isbn,
      )
    ) {
      formStatus("This ISBN is already in the catalog.");
      return;
    }
    setBookSavePending(true);
    formStatus("Saving…");
    stopScanner().catch(() => {});
    try {
      const timestamp = new Date().toISOString();
      const valuesByHeader = Object.fromEntries(
        editableFields.map((field) => [
          field,
          form.elements[field].value.trim(),
        ]),
      );
      valuesByHeader.isbn = isbn;
      valuesByHeader.id = editingBook?.id || crypto.randomUUID();
      valuesByHeader.created_at = editingBook?.created_at || timestamp;
      valuesByHeader.updated_at = timestamp;
      if (!valuesByHeader.title) throw new Error("Enter a title.");
      if (editingBook) {
        const changed = editableFields.filter((field) => {
          const next =
            field === "isbn" ? isbn : form.elements[field].value.trim();
          return next !== (editingBook[field] || "");
        });
        const rowNumber = await findUnchangedBook(editingBook);
        const data = changed
          .filter((key) => sheetHeaders.includes(key))
          .map((key) => ({
            range: "'Books'!" + column(sheetHeaders.indexOf(key)) + rowNumber,
            values: [[valuesByHeader[key]]],
          }));
        data.push({
          range:
            "'Books'!" + column(sheetHeaders.indexOf("updated_at")) + rowNumber,
          values: [[timestamp]],
        });
        await api("/values:batchUpdate", {
          method: "POST",
          body: JSON.stringify({ valueInputOption: "RAW", data }),
        });
        await assertRowIdentity(rowNumber, editingBook.id, "saving");
        editingBook = valuesByHeader;
        updateNavigationRecord();
        for (const key of editableFields)
          form.elements[key].value = editingBook[key];
        setEditorMode(false);
        formStatus("Changes saved.");
        $("editor-body").inert = false;
        $("book-details-title").focus?.({ preventScroll: true });
        books = books.map((book) =>
          book.id === editingBook.id ? editingBook : book,
        );
        renderCatalog();
        try {
          await refresh({ minimumIndicatorTime: 0 });
        } catch (error) {
          status("Book saved. Catalog refresh failed: " + message(error));
        }
      } else {
        const rows = await readFreshRows();
        const isbnColumn = sheetHeaders.indexOf("isbn");
        if (
          isbn &&
          rows.slice(1).some((row) => normalizeIsbn(row[isbnColumn]) === isbn)
        )
          throw new Error("This ISBN is already in the catalog.");
        await appendBook(valuesByHeader);
        returnToCheck();
        $("library-sort").value = "";
        sortField = "";
        duplicatesMode = false;
        books.unshift(valuesByHeader);
        updateLibraryCount();
        renderCatalog();
        await finishChange("Book saved.");
      }
    } catch (error) {
      formStatus(
        "Save failed or could not be confirmed. Refresh the catalog before retrying: " +
          message(error),
      );
    } finally {
      setBookSavePending(false);
    }
  });
  restoreSession();
})();
