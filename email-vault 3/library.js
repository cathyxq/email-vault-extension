let allEmails = [];
let selectedId = null;
const selectedEmailIds = new Set();
const previewUrls = new Map();
const campaignEvidence = new Map();
const UNTAGGED = "untagged";

const grid = document.querySelector("#grid");
const empty = document.querySelector("#empty");
const search = document.querySelector("#search");
const companyFilter = document.querySelector("#company");
const campaignFilter = document.querySelector("#campaign");
const lifecycleFilter = document.querySelector("#lifecycle");
const LIFECYCLE_TYPES = ["Welcome", "Onboarding", "Activation", "Engagement", "Feature adoption", "Upgrade / upsell", "Churn prevention", "Winback", "Promotion", "Event / webinar", "Newsletter / content", "Transactional", "Other"];
const sort = document.querySelector("#sort");
const dialog = document.querySelector("#detail");

const escapeHtml = (value = "") => value.replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[char]));

function readSvgText(capture) {
  const comma = capture.indexOf(",");
  if (comma < 0) throw new Error("The saved preview is malformed.");
  const payload = capture.slice(comma + 1);
  if (!capture.slice(0, comma).includes(";base64")) return decodeURIComponent(payload);
  return new TextDecoder().decode(Uint8Array.from(atob(payload), (byte) => byte.charCodeAt(0)));
}

function campaignFromLinks(links) {
  const tags = new Map();
  for (const { href, label } of links) {
    let url;
    try { url = new URL(href); } catch { continue; }
    if (!["https:", "http:"].includes(url.protocol)) continue;
    const feedback = /feedback|was this helpful|rate this email/i.test(label + " " + url.pathname);
    // Gmail and some mail platforms wrap the original destination in another URL.
    for (let depth = 0; depth < 3 && url; depth++) {
      for (const [parameter, value] of url.searchParams) {
        const key = parameter.toLowerCase();
        if (key !== "utm_campaign" && key !== "campaign") continue;
        const tag = value.trim();
        if (!tag || tag.length > 180 || /[\u0000-\u001f\u007f]/.test(tag)) continue;
        const score = (feedback ? 4 : 0) + (key === "utm_campaign" ? 2 : 1);
        const previous = tags.get(tag);
        if (!previous || score > previous.score) tags.set(tag, { tag, key, score });
      }
      const redirect = ["url", "q", "redirect_url", "destination"]
        .map((parameter) => url.searchParams.get(parameter))
        .find((value) => /^https?:\/\//i.test(value || ""));
      try { url = redirect ? new URL(redirect) : null; } catch { url = null; }
    }
  }
  const ranked = [...tags.values()].sort((a, b) => b.score - a.score);
  const best = ranked[0];
  const leadingCampaigns = new Set(ranked.filter(({ score }) => score === best?.score).map(({ tag }) => campaignFamily(tag)));
  const ambiguous = leadingCampaigns.size > 1;
  return { detected: ambiguous ? "" : leadingCampaigns.values().next().value || "", tags: ranked, ambiguous };
}

function campaignFamily(tag) {
  if (/^(?:EML[-_])?Bellwether(?:[-_]Editorial)?(?:[-_]Email)?(?:[-_]V\d+)?$/i.test(tag)) return "Bellwether";
  if (/^EML[-_]WhatsNew(?:[-_].+)?$|^(?:email[-_])?what['’]?s[-_ ]new(?:[-_]issue\d+)?$/i.test(tag)) return "What's New";
  // These OpenAI recurring-image tags encode an installment number before REC_EX.
  return /^EML_FE_NTF_CN_ChatGPTImages\d+_REC_EX$/i.test(tag)
    ? "ChatGPT Images recurring"
    : tag;
}

function evidenceFor(email) {
  if (!campaignEvidence.has(email.id)) {
    let links = [];
    if (email.screenshot?.startsWith("data:image/svg+xml")) {
      try {
        const snapshot = new DOMParser().parseFromString(readSvgText(email.screenshot), "image/svg+xml");
        links = [...snapshot.querySelectorAll("a[href]")].map((link) => ({
          href: link.getAttribute("href"), label: link.textContent || ""
        }));
      } catch {
        // A damaged or image-only capture can still be assigned manually.
      }
    }
    campaignEvidence.set(email.id, campaignFromLinks(links));
  }
  return campaignEvidence.get(email.id);
}

function campaignFor(email) {
  return email.campaignOverride ? campaignFamily(email.campaignOverride) : evidenceFor(email).detected;
}

function lifecycleFor(email) {
  if (LIFECYCLE_TYPES.includes(email.lifecycleOverride)) return email.lifecycleOverride;
  const campaign = campaignFor(email);
  const signal = `${campaign} ${email.subject}`;
  if (/win[\s_-]?back|re[\s_-]?activat(?:ion|e)|we miss you|come back/i.test(signal)) return "Winback";
  if (/\bwelcome\b|(?:^|[-_])welcome(?:[-_]|$)/i.test(signal)) return "Welcome";
  if (campaign === "Bellwether") return "Engagement";
  if (campaign === "ChatGPT Images recurring" || campaign === "What's New") return "Feature adoption";
  return LIFECYCLE_TYPES.includes(email.lifecycleType) ? email.lifecycleType : "Other";
}

function campaignKey(email) {
  const campaign = campaignFor(email);
  return campaign ? JSON.stringify([email.company, campaign]) : UNTAGGED;
}

function frameThumbnail(root, frame, wrapper, message) {
  const width = Number(root.getAttribute("width"));
  const height = Number(root.getAttribute("height"));
  if (!(width > 0 && height > 0)) return false;

  const padding = parseFloat(wrapper.style.paddingLeft) || 0;
  const available = width - 2 * padding;
  // Marketing emails often put a fixed-width, centered table inside a wide background.
  const contentWidth = [...message.querySelectorAll("table")]
    .filter((table) => {
      const parent = table.parentElement;
      return table.getAttribute("align")?.toLowerCase() === "center" ||
        parent?.getAttribute("align")?.toLowerCase() === "center" ||
        parent?.localName === "center" ||
        (table.style.marginLeft === "auto" && table.style.marginRight === "auto");
    })
    .map((table) => {
      const size = table.style.width || table.getAttribute("width") || "";
      return /^\d+(?:\.\d+)?(?:px)?$/.test(size) ? parseFloat(size) : 0;
    })
    .filter((size) => size >= 280 && size <= available)
    .reduce((largest, size) => Math.max(largest, size), 0);

  const cropWidth = contentWidth > 0 ? Math.min(available, Math.ceil(contentWidth + 16)) : available;
  if (!(cropWidth > 0)) return false;
  // Keep the document's layout width while narrowing the visible area.
  frame.setAttribute("width", String(width));
  frame.setAttribute("height", String(height));
  root.setAttribute("viewBox", `${(width - cropWidth) / 2} 0 ${cropWidth} ${height}`);
  root.setAttribute("width", String(cropWidth));
  wrapper.firstElementChild.remove();
  wrapper.style.paddingTop = "0";
  return true;
}

function previewSvg(email, thumbnail = false) {
  const contents = readSvgText(email.screenshot);
  // Older captures stored the temporary offscreen wrapper inside the SVG.
  const svg = new DOMParser().parseFromString(contents, "image/svg+xml");
  const namespace = "http://www.w3.org/2000/svg";
  if (svg.documentElement.namespaceURI !== namespace || svg.documentElement.localName !== "svg" || svg.querySelector("parsererror")) {
    throw new Error("The saved preview is malformed.");
  }
  const frame = svg.getElementsByTagNameNS(namespace, "foreignObject")[0];
  const wrapper = frame?.firstElementChild;
  let adjusted = false;
  if (wrapper?.style.position === "fixed" && wrapper.style.left === "-10000px") {
    for (const property of ["position", "left", "top", "z-index"]) {
      wrapper.style.removeProperty(property);
    }
    adjusted = true;
  }
  // Saved SVGs retain the original message width even if their outer frame was capped.
  const message = wrapper?.lastElementChild;
  if (wrapper?.localName === "section" && wrapper.firstElementChild?.localName === "header" && message?.style && message !== wrapper.firstElementChild) {
    const messageWidth = [message.style.width, message.style.minWidth]
      .filter((value) => /^\d+(?:\.\d+)?px$/.test(value))
      .reduce((maximum, value) => Math.max(maximum, parseFloat(value)), 0);
    const padding = (parseFloat(wrapper.style.paddingLeft) || 0) + (parseFloat(wrapper.style.paddingRight) || 0);
    const width = Math.ceil(messageWidth + padding);
    if (messageWidth > 0 && width > Number(svg.documentElement.getAttribute("width"))) {
      svg.documentElement.setAttribute("width", String(width));
      wrapper.style.width = `${width}px`;
      adjusted = true;
    }
    if (thumbnail && frameThumbnail(svg.documentElement, frame, wrapper, message)) adjusted = true;
  }
  return adjusted ? new XMLSerializer().serializeToString(svg) : contents;
}

async function previewUrl(email, thumbnail = false) {
  if (!email?.screenshot) throw new Error("This capture has no preview data.");
  if (!email.screenshot.startsWith("data:image/svg+xml")) return email.screenshot;
  const cacheKey = `${email.id}:${thumbnail ? "thumbnail" : "full"}`;
  if (previewUrls.has(cacheKey)) return previewUrls.get(cacheKey);
  const contents = previewSvg(email, thumbnail);
  const objectUrl = URL.createObjectURL(new Blob([contents], { type: "image/svg+xml;charset=utf-8" }));
  previewUrls.set(cacheKey, objectUrl);
  return objectUrl;
}

async function hydratePreviews(emails) {
  await Promise.all(emails.map(async (email) => {
    const image = grid.querySelector(`img[data-preview-id="${CSS.escape(email.id)}"]`);
    if (!image) return;
    try {
      image.src = await previewUrl(email, true);
    } catch (error) {
      image.src = chrome.runtime.getURL("icon128.png");
      image.classList.add("preview-fallback");
      image.alt = `Preview unavailable: ${error.message}`;
    }
  }));
}

function populateFilters() {
  const currentCompany = companyFilter.value;
  const currentCampaign = campaignFilter.value;
  const currentLifecycle = lifecycleFilter.value;
  const companies = [...new Set(allEmails.map((e) => e.company).filter(Boolean))].sort();
  companyFilter.innerHTML = `<option value="">All companies</option>${companies.map((v) => `<option>${escapeHtml(v)}</option>`).join("")}`;
  companyFilter.value = companies.includes(currentCompany) ? currentCompany : "";
  const companyEmails = allEmails.filter((email) => !companyFilter.value || email.company === companyFilter.value);
  const stageCounts = new Map();
  for (const email of companyEmails) {
    const lifecycle = lifecycleFor(email);
    stageCounts.set(lifecycle, (stageCounts.get(lifecycle) || 0) + 1);
  }
  lifecycleFilter.replaceChildren(new Option("All lifecycle types", ""),
    ...LIFECYCLE_TYPES.filter((type) => stageCounts.has(type)).map((type) => new Option(`${type} (${stageCounts.get(type)})`, type)));
  lifecycleFilter.value = stageCounts.has(currentLifecycle) ? currentLifecycle : "";
  const groups = new Map();
  let hasUntagged = false;
  const hasCompany = Boolean(companyFilter.value);
  for (const email of hasCompany ? companyEmails : []) {
    if (lifecycleFilter.value && lifecycleFor(email) !== lifecycleFilter.value) continue;
    const key = campaignKey(email);
    if (key === UNTAGGED) hasUntagged = true;
    else groups.set(key, campaignFor(email));
  }
  const options = [...groups].sort((a, b) => a[1].localeCompare(b[1]));
  if (hasUntagged) options.push([UNTAGGED, "Untagged"]);
  campaignFilter.disabled = !hasCompany;
  campaignFilter.replaceChildren(new Option(hasCompany ? "All campaigns" : "Select a company first", ""),
    ...options.map(([key, label]) => new Option(label, key)));
  campaignFilter.value = options.some(([key]) => key === currentCampaign) ? currentCampaign : "";
  document.querySelector("#company-count").textContent = companies.length;
  document.querySelector("#campaign-count").textContent = new Set(allEmails.map(campaignKey).filter((key) => key !== UNTAGGED)).size;
  document.querySelector("#email-count").textContent = allEmails.length;
  renderNavigation(companies);
}

function renderNavigation(companies) {
  const companyButtons = companies.map((company) => {
    const count = allEmails.filter((email) => email.company === company).length;
    return `<button class="side-folder ${companyFilter.value === company ? "active" : ""}" data-value="${escapeHtml(company)}"><span>□</span><span>${escapeHtml(company)}</span><b>${count}</b></button>`;
  }).join("");
  document.querySelector("#sidebar-companies").innerHTML = companyButtons || "<span class='folder-empty'>Captured companies appear here.</span>";

  document.querySelectorAll(".side-folder").forEach((folder) => folder.addEventListener("click", () => {
    companyFilter.value = companyFilter.value === folder.dataset.value ? "" : folder.dataset.value;
    campaignFilter.value = "";
    populateFilters();
    render();
  }));
}

function visibleEmails() {
  const q = search.value.trim().toLowerCase();
  const rows = allEmails.filter((email) => {
    const detectedTags = evidenceFor(email).tags.map(({ tag }) => tag);
    const lifecycle = lifecycleFor(email);
    const haystack = [email.subject, email.company, email.senderName, email.senderEmail, campaignFor(email), lifecycle, ...detectedTags, ...(email.tags || [])].join(" ").toLowerCase();
    return (!q || haystack.includes(q)) && (!companyFilter.value || email.company === companyFilter.value) &&
      (!lifecycleFilter.value || lifecycle === lifecycleFilter.value) &&
      (!campaignFilter.value || campaignKey(email) === campaignFilter.value);
  });
  return rows.sort((a, b) => sort.value === "oldest" ? a.capturedAt.localeCompare(b.capturedAt) : sort.value === "company" ? a.company.localeCompare(b.company) : b.capturedAt.localeCompare(a.capturedAt));
}

function render() {
  const rows = visibleEmails();
  document.querySelector("#count").textContent = rows.length === allEmails.length ? `${allEmails.length} saved ${allEmails.length === 1 ? "email" : "emails"}` : `${rows.length} of ${allEmails.length} emails`;
  const filtersActive = Boolean(search.value.trim() || companyFilter.value || campaignFilter.value || lifecycleFilter.value);
  document.querySelector("#clear-filters").hidden = !filtersActive;
  empty.hidden = rows.length !== 0;
  empty.querySelector("h2").textContent = allEmails.length ? "No emails match these filters" : "No saved emails yet";
  empty.querySelector("p").textContent = allEmails.length ? "Try another company, lifecycle type, campaign, or search term." : "Use Search Gmail to find emails to add to your vault.";
  grid.innerHTML = rows.map((email) => `
    <article class="email-card" data-id="${email.id}" tabindex="0">
      ${selectAll ? `<input type="checkbox" class="select-email" aria-label="Select ${escapeHtml(email.subject)}"${selectedEmailIds.has(email.id) ? " checked" : ""}>` : ""}
      <div class="thumbnail"><img data-preview-id="${email.id}" alt="${escapeHtml(email.subject)}"></div>
      <div class="card-content">
        <div class="card-meta"><span class="company-pill">${escapeHtml(email.company)}</span><span>${escapeHtml(lifecycleFor(email))}</span></div>
        <p style="overflow-wrap:anywhere">${escapeHtml(campaignFor(email) || "Untagged")}</p>
        <h2>${escapeHtml(email.subject)}</h2>
        <p>${escapeHtml(email.senderName)} · ${new Date(email.capturedAt).toLocaleDateString()}</p>
        ${(email.tags || []).length ? `<div class="tags">${email.tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div>` : ""}
      </div>
    </article>`).join("");
  grid.querySelectorAll(".email-card").forEach((card) => {
    const open = () => openDetail(card.dataset.id);
    card.addEventListener("click", (event) => { if (!event.target.matches(".select-email")) open(); });
    card.addEventListener("keydown", (event) => { if (event.target === card && event.key === "Enter") open(); });
  });
  updateSelectionControls();
  hydratePreviews(rows);
}

async function openDetail(id) {
  const email = allEmails.find((item) => item.id === id);
  if (!email) return;
  selectedId = id;
  const detailImage = document.querySelector("#detail-image");
  detailImage.removeAttribute("src");
  try {
    detailImage.src = await previewUrl(email);
  } catch {
    detailImage.src = chrome.runtime.getURL("icon128.png");
    detailImage.classList.add("preview-fallback");
  }
  document.querySelector("#detail-subject").textContent = email.subject;
  document.querySelector("#edit-company").value = email.company;
  document.querySelector("#edit-campaign").value = email.campaignOverride ?? "";
  const editLifecycle = document.querySelector("#edit-lifecycle");
  editLifecycle.replaceChildren(new Option(`Automatic (${lifecycleFor({ ...email, lifecycleOverride: null })})`, ""),
    ...LIFECYCLE_TYPES.map((type) => new Option(type, type)));
  editLifecycle.value = email.lifecycleOverride || "";
  document.querySelector("#edit-tags").value = (email.tags || []).join(", ");
  document.querySelector("#edit-notes").value = email.notes || "";
  const sourceLink = document.querySelector("#source-link");
  sourceLink.hidden = !email.sourceUrl;
  if (email.sourceUrl) sourceLink.href = email.sourceUrl;
  else sourceLink.removeAttribute("href");
  const evidence = evidenceFor(email);
  const linkTags = evidence.tags.map(({ key, tag }) => `${key}=${tag}`).join(" · ");
  document.querySelector("#inference").textContent = evidence.ambiguous
    ? `Multiple campaign tags found. Enter a campaign to group this email. ${linkTags}`
    : linkTags ? `Campaign tags found in the email: ${linkTags}` : "No campaign tag was found in the saved links.";
  document.querySelector("#edit-campaign").placeholder = evidence.detected || "Assign a campaign";
  dialog.showModal();
}

async function load() {
  const response = await chrome.runtime.sendMessage({ type: "LIST_EMAILS" });
  if (!response?.ok) throw new Error(response?.error || "Could not load saved emails.");
  allEmails = response?.emails || [];
  const savedIds = new Set(allEmails.map(({ id }) => id));
  for (const id of selectedEmailIds) {
    if (!savedIds.has(id)) selectedEmailIds.delete(id);
  }
  populateFilters();
  render();
}

const exportVault = document.querySelector("#export-vault");
const importVault = document.querySelector("#import-vault");
const vaultFile = document.querySelector("#vault-file");
const transferStatus = document.querySelector("#transfer-status");
const selectAll = document.querySelector("#select-all");
const clearSelection = document.querySelector("#clear-selection");
const selectionCount = document.querySelector("#selection-count");
const exportSelected = document.querySelector("#export-selected");
const exportImages = document.querySelector("#export-images");
let transferBusy = false;

function updateSelectionControls() {
  if (!selectAll) return;
  const checkboxes = grid.querySelectorAll(".select-email");
  const selectedVisible = [...checkboxes].filter((checkbox) => checkbox.checked).length;
  const selected = selectedEmailIds.size;
  const outsideFilters = selected - selectedVisible;
  selectAll.textContent = checkboxes.length < allEmails.length ? "Select all results" : "Select all";
  selectAll.disabled = selectedVisible === checkboxes.length;
  clearSelection.disabled = selected === 0;
  exportSelected.disabled = transferBusy || selected === 0;
  if (exportImages) {
    exportImages.disabled = transferBusy || (selected === 0 && checkboxes.length === 0);
    exportImages.textContent = selected ? "Export selected images (.zip)"
      : checkboxes.length < allEmails.length ? "Export result images (.zip)" : "Export images (.zip)";
  }
  selectionCount.textContent = outsideFilters ? `${selected} selected · ${outsideFilters} outside filters` : `${selected} selected`;
}

grid.addEventListener("change", (event) => {
  if (!event.target.matches(".select-email")) return;
  const { id } = event.target.closest(".email-card").dataset;
  if (event.target.checked) selectedEmailIds.add(id);
  else selectedEmailIds.delete(id);
  updateSelectionControls();
});

selectAll?.addEventListener("click", () => {
  for (const checkbox of grid.querySelectorAll(".select-email")) {
    checkbox.checked = true;
    selectedEmailIds.add(checkbox.closest(".email-card").dataset.id);
  }
  updateSelectionControls();
});

clearSelection?.addEventListener("click", () => {
  selectedEmailIds.clear();
  for (const checkbox of grid.querySelectorAll(".select-email:checked")) checkbox.checked = false;
  updateSelectionControls();
});

function validateBackup(backup) {
  if (backup?.format !== "email-vault-backup" || backup.version !== 1 || !Array.isArray(backup.emails)) {
    throw new Error("Choose an Email Vault backup JSON file.");
  }
  return backup.emails.map((entry, index) => {
    if (!entry || typeof entry.id !== "string" || !/^[a-z0-9:-]{1,100}$/i.test(entry.id) ||
        typeof entry.subject !== "string" || typeof entry.company !== "string" ||
        typeof entry.capturedAt !== "string" || !Number.isFinite(Date.parse(entry.capturedAt)) ||
        typeof entry.screenshot !== "string" ||
        !/^data:image\/(?:svg\+xml|jpe?g|png|webp|gif)(?:;[^,]*)?,/i.test(entry.screenshot)) {
      throw new Error(`Invalid email record ${index + 1}. No emails were imported.`);
    }
    const email = {
      id: entry.id, subject: entry.subject, company: entry.company, capturedAt: entry.capturedAt,
      screenshot: entry.screenshot,
      tags: Array.isArray(entry.tags) ? entry.tags.filter((tag) => typeof tag === "string") : []
    };
    const textFields = ["senderName", "senderEmail", "emailDate", "lifecycleType", "lifecycleOverride", "confidence", "notes", "campaignOverride"];
    for (const key of textFields) {
      if (typeof entry[key] === "string") email[key] = entry[key];
    }
    email.senderName ??= "";
    if (Array.isArray(entry.inferenceClues)) email.inferenceClues = entry.inferenceClues.filter((clue) => typeof clue === "string");
    try {
      const sourceUrl = new URL(entry.sourceUrl);
      if (sourceUrl.origin === "https://mail.google.com") email.sourceUrl = sourceUrl.href;
    } catch {
      // A capture can be viewed without an original Gmail link.
    }
    return email;
  });
}

function setTransferBusy(busy) {
  transferBusy = busy;
  exportVault.disabled = busy;
  importVault.disabled = busy;
  updateSelectionControls();
}

function downloadFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function exportBackup(ids) {
  setTransferBusy(true);
  try {
    const response = await chrome.runtime.sendMessage({ type: "LIST_EMAILS" });
    if (!response?.ok) throw new Error(response?.error || "Could not read the vault.");
    const emails = ids ? response.emails.filter(({ id }) => ids.has(id)) : response.emails;
    if (ids && !emails.length) throw new Error("The selected emails are no longer in the vault.");
    const backup = { format: "email-vault-backup", version: 1, emails };
    const date = new Date().toISOString().slice(0, 10);
    downloadFile(new Blob([JSON.stringify(backup)], { type: "application/json" }),
      `email-vault-${ids ? "selection" : "backup"}-${date}.json`);
    const count = `${emails.length} ${emails.length === 1 ? "email" : "emails"}`;
    transferStatus.textContent = ids && emails.length < ids.size
      ? `Exported ${count}. Some selected emails are no longer in the vault.`
      : `Backup prepared with ${count}.`;
  } catch (error) {
    transferStatus.textContent = error.message;
  } finally {
    setTransferBusy(false);
  }
}

exportVault.addEventListener("click", () => exportBackup());
exportSelected?.addEventListener("click", () => exportBackup(new Set(selectedEmailIds)));

async function imageForExport(email) {
  const { screenshot } = email;
  const existing = /^data:image\/(png|jpe?g)(?:;[^,]*)?,/i.exec(screenshot);
  if (existing) {
    return { blob: await (await fetch(screenshot)).blob(), extension: existing[1].toLowerCase() === "png" ? "png" : "jpg" };
  }

  if (!/^data:image\/(?:svg\+xml|webp|gif)(?:;[^,]*)?,/i.test(screenshot)) {
    throw new Error("This capture has no supported image.");
  }
  const image = new Image();
  if (screenshot.startsWith("data:image/svg+xml")) {
    // Reuse the full preview's layout fixes. Chrome can rasterize an SVG with
    // foreignObject through an image data URL without tainting the canvas.
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(previewSvg(email))}`;
  } else {
    image.src = screenshot;
  }
  await image.decode();
  const { naturalWidth: width, naturalHeight: height } = image;
  if (!width || !height) throw new Error("This capture has invalid dimensions.");
  const scale = Math.min(1, 16384 / Math.max(width, height), Math.sqrt(32000000 / (width * height)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(width * scale));
  canvas.height = Math.max(1, Math.floor(height * scale));
  try {
    canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("Chrome could not create a PNG for this capture.");
    return { blob, extension: "png" };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// PNG and JPEG are already compressed. Write ZIP entries with the Store method.
async function makeImageZip(files) {
  const encoder = new TextEncoder();
  const checksumTable = Uint32Array.from({ length: 256 }, (_, index) => {
    let crc = index;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    return crc;
  });
  const entries = [];
  const directory = [];
  let offset = 0;
  let directorySize = 0;
  for (const { name, blob } of files) {
    const filename = encoder.encode(name);
    const local = new DataView(new ArrayBuffer(30));
    const central = new DataView(new ArrayBuffer(46));
    let checksum = 0xffffffff;
    for (const byte of new Uint8Array(await blob.arrayBuffer())) {
      checksum = (checksum >>> 8) ^ checksumTable[(checksum ^ byte) & 0xff];
    }
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // ZIP version needed
    local.setUint16(6, 0x0800, true); // UTF-8 filename
    local.setUint16(12, 0x21, true); // DOS date, January 1, 1980
    local.setUint32(14, checksum ^ 0xffffffff, true);
    local.setUint32(18, blob.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, filename.length, true);
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    new Uint8Array(central.buffer).set(new Uint8Array(local.buffer, 4, 24), 6);
    central.setUint32(42, offset, true);
    entries.push(local.buffer, filename, blob);
    directory.push(central.buffer, filename);
    offset += local.byteLength + filename.length + blob.size;
    directorySize += central.byteLength + filename.length;
  }
  if (files.length >= 0xffff || offset + directorySize + 22 >= 0xffffffff) {
    throw new Error("This ZIP is too large. Export a smaller selection.");
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...entries, ...directory, end.buffer], { type: "application/zip" });
}

exportImages?.addEventListener("click", async () => {
  const results = visibleEmails();
  const ids = selectedEmailIds.size ? new Set(selectedEmailIds)
    : results.length < allEmails.length ? new Set(results.map(({ id }) => id)) : null;
  setTransferBusy(true);
  try {
    const response = await chrome.runtime.sendMessage({ type: "LIST_EMAILS" });
    if (!response?.ok) throw new Error(response?.error || "Could not read the vault.");
    const emails = ids ? response.emails.filter(({ id }) => ids.has(id)) : response.emails;
    if (!emails.length) throw new Error("There are no saved emails to export.");
    const files = [];
    for (const [index, email] of emails.entries()) {
      if (index % 10 === 0) transferStatus.textContent = `Preparing images · ${index} of ${emails.length}`;
      try {
        const { blob, extension } = await imageForExport(email);
        const subject = (email.subject || "Email").replace(/[^\p{L}\p{N} _-]/gu, " ").trim().replace(/\s+/g, " ");
        const number = String(index + 1).padStart(String(emails.length).length, "0");
        files.push({ blob, name: `${number} - ${[...(subject || "Email")].slice(0, 75).join("")}.${extension}` });
      } catch (error) {
        console.warn("Email Vault image conversion failed.", error.name);
      }
    }
    if (!files.length) throw new Error("Chrome could not export any of these images. You can still export a JSON backup.");
    transferStatus.textContent = "Packaging images…";
    const zip = await makeImageZip(files);
    downloadFile(zip, `email-vault-images-${new Date().toISOString().slice(0, 10)}.zip`);
    const skipped = (ids?.size ?? emails.length) - files.length;
    transferStatus.textContent = `ZIP prepared with ${files.length} ${files.length === 1 ? "image" : "images"}.${skipped ? ` ${skipped} could not be included.` : ""}`;
  } catch (error) {
    transferStatus.textContent = error.message;
  } finally {
    setTransferBusy(false);
  }
});

importVault.addEventListener("click", () => vaultFile.click());
vaultFile.addEventListener("change", async () => {
  const [file] = vaultFile.files;
  vaultFile.value = "";
  if (!file) return;
  setTransferBusy(true);
  let added = 0;
  let skipped = 0;
  try {
    const records = validateBackup(JSON.parse(await file.text()));
    transferStatus.textContent = `Importing ${records.length} emails…`;
    for (const email of records) {
      const response = await chrome.runtime.sendMessage({ type: "SAVE_EMAIL", email, skipExisting: true });
      if (!response?.ok) throw new Error(response?.error || "Could not save an imported email.");
      if (response.duplicate) skipped++;
      else added++;
    }
    transferStatus.textContent = `${added} imported · ${skipped} already in this vault.`;
  } catch (error) {
    transferStatus.textContent = `Import stopped after ${added} saved. ${error.message}`;
  } finally {
    try { await load(); } catch (error) { transferStatus.textContent += ` ${error.message}`; }
    setTransferBusy(false);
  }
});

[search, sort, campaignFilter].forEach((control) => control.addEventListener("input", render));
const openGmailSearch = document.querySelector("#open-gmail-search");
const gmailSearchStatus = document.querySelector("#gmail-search-status");

openGmailSearch.addEventListener("click", async () => {
  openGmailSearch.disabled = true;
  gmailSearchStatus.hidden = false;
  gmailSearchStatus.textContent = "Opening Gmail search…";
  try {
    const tabs = await chrome.tabs.query({ currentWindow: true, url: "https://mail.google.com/mail/*" });
    tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    const tab = tabs[0] || await chrome.tabs.create({ url: "https://mail.google.com/" });
    if (tabs.length) await chrome.tabs.update(tab.id, { active: true });
    const attempts = tabs.length ? 1 : 10;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const response = await chrome.tabs.sendMessage(tab.id, { type: "OPEN_GMAIL_SEARCH_PANEL" });
        if (response?.ok) {
          gmailSearchStatus.hidden = true;
          return;
        }
      } catch {
        // A newly opened Gmail tab may still be loading its content script.
      }
      if (attempt + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, 800));
    }
    gmailSearchStatus.textContent = tabs.length
      ? "Gmail opened. Refresh the Gmail tab if the Email Vault panel is missing."
      : "Gmail opened. Once you’re signed in, open Email Vault · Search Gmail in the bottom-right corner.";
  } catch (error) {
    gmailSearchStatus.textContent = error.message || "Could not open Gmail search.";
  } finally {
    openGmailSearch.disabled = false;
  }
});

companyFilter.addEventListener("input", () => {
  campaignFilter.value = "";
  populateFilters();
  render();
});
lifecycleFilter.addEventListener("input", () => { populateFilters(); render(); });
document.querySelector("#clear-filters").addEventListener("click", () => {
  search.value = "";
  companyFilter.value = "";
  campaignFilter.value = "";
  lifecycleFilter.value = "";
  populateFilters();
  render();
});
document.querySelector(".dialog-close").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });

document.querySelector("#edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const index = allEmails.findIndex((email) => email.id === selectedId);
  if (index < 0) return;
  const updated = {
    ...allEmails[index],
    company: document.querySelector("#edit-company").value.trim(),
    campaignOverride: document.querySelector("#edit-campaign").value.trim() || null,
    lifecycleOverride: document.querySelector("#edit-lifecycle").value || null,
    tags: document.querySelector("#edit-tags").value.split(",").map((tag) => tag.trim()).filter(Boolean),
    notes: document.querySelector("#edit-notes").value.trim()
  };
  await chrome.runtime.sendMessage({ type: "UPDATE_EMAIL", email: updated });
  allEmails[index] = updated;
  populateFilters();
  render();
  dialog.close();
});

document.querySelector("#delete").addEventListener("click", async () => {
  if (!selectedId || !confirm("Delete this captured email from your library?")) return;
  await chrome.runtime.sendMessage({ type: "DELETE_EMAIL", id: selectedId });
  allEmails = allEmails.filter((email) => email.id !== selectedId);
  selectedEmailIds.delete(selectedId);
  campaignEvidence.delete(selectedId);
  selectedId = null;
  populateFilters();
  render();
  dialog.close();
});

window.addEventListener("unload", () => previewUrls.forEach((url) => URL.revokeObjectURL(url)));

const syncStatusNode = document.querySelector("#sync-status");
const syncButtons = {
  SYNC_SIGN_IN: document.querySelector("#sync-sign-in"),
  SYNC_ENABLE: document.querySelector("#sync-enable"),
  SYNC_NOW: document.querySelector("#sync-now"),
  SYNC_SIGN_OUT: document.querySelector("#sync-sign-out")
};
let syncBusy = false;
let lastCloudUpdate = null;

async function syncAction(type = "SYNC_STATUS") {
  if (syncBusy) return;
  const interactive = type !== "SYNC_STATUS";
  if (interactive) {
    syncBusy = true;
    Object.values(syncButtons).forEach((button) => { button.disabled = true; });
    syncStatusNode.textContent = "Working…";
  }
  try {
    const response = await chrome.runtime.sendMessage({ type });
    if (!response?.ok) throw new Error(response?.error || "Sync status is unavailable.");
    const status = response.status;
    document.querySelector("#sync-redirect").textContent = status.redirectUrl;
    syncButtons.SYNC_SIGN_IN.hidden = status.signedIn;
    syncButtons.SYNC_SIGN_OUT.hidden = !status.signedIn;
    syncButtons.SYNC_ENABLE.hidden = !status.signedIn || status.enabled;
    syncButtons.SYNC_NOW.hidden = !status.enabled;
    const account = status.email || "Google account";
    const message = !status.signedIn ? "Sync is signed out." :
      !status.enabled ? `Signed in as ${account}. Sync is off.` :
      status.lastSync ? `Sync on for ${account} · Last synced ${new Date(status.lastSync).toLocaleString()}.` :
      `Sync on for ${account} · Waiting for the first sync.`;
    syncStatusNode.textContent = status.error ? `${message} ${status.error}` : message;
    if (!dialog.open && (type === "SYNC_NOW" || lastCloudUpdate !== status.cloudUpdate)) {
      lastCloudUpdate = status.cloudUpdate;
      await load();
    }
  } catch (error) {
    syncStatusNode.textContent = error.message;
  } finally {
    if (interactive) {
      syncBusy = false;
      Object.values(syncButtons).forEach((button) => { button.disabled = false; });
    }
  }
}

Object.entries(syncButtons).forEach(([type, button]) => button.addEventListener("click", () => syncAction(type)));
document.addEventListener("visibilitychange", () => { if (!document.hidden) syncAction(); });
setInterval(() => { if (!document.hidden) syncAction(); }, 15000);
load().catch((error) => { transferStatus.textContent = error.message; });
syncAction();
