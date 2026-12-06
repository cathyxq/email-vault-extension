const LIFECYCLE_TYPES = ["Welcome", "Onboarding", "Activation", "Feature adoption", "Upgrade / upsell", "Churn prevention", "Winback", "Promotion", "Event / webinar", "Newsletter / content", "Transactional", "Other"];
let allEmails = [];
let selectedId = null;
const previewUrls = new Map();

const grid = document.querySelector("#grid");
const empty = document.querySelector("#empty");
const search = document.querySelector("#search");
const companyFilter = document.querySelector("#company");
const typeFilter = document.querySelector("#type");
const sort = document.querySelector("#sort");
const dialog = document.querySelector("#detail");

const escapeHtml = (value = "") => value.replace(/[&<>'"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[char]));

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

async function previewUrl(email, thumbnail = false) {
  if (!email?.screenshot) throw new Error("This capture has no preview data.");
  if (!email.screenshot.startsWith("data:image/svg+xml")) return email.screenshot;
  const cacheKey = `${email.id}:${thumbnail ? "thumbnail" : "full"}`;
  if (previewUrls.has(cacheKey)) return previewUrls.get(cacheKey);
  const comma = email.screenshot.indexOf(",");
  if (comma < 0) throw new Error("The saved preview is malformed.");
  const metadata = email.screenshot.slice(5, comma);
  const payload = email.screenshot.slice(comma + 1);
  let contents;
  if (metadata.includes(";base64")) {
    const binary = atob(payload);
    contents = new TextDecoder().decode(Uint8Array.from(binary, (character) => character.charCodeAt(0)));
  } else {
    contents = decodeURIComponent(payload);
  }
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
  if (adjusted) contents = new XMLSerializer().serializeToString(svg);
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
  const currentType = typeFilter.value;
  const companies = [...new Set(allEmails.map((e) => e.company).filter(Boolean))].sort();
  const types = [...new Set(allEmails.map((e) => e.lifecycleType).filter(Boolean))].sort();
  companyFilter.innerHTML = `<option value="">All companies</option>${companies.map((v) => `<option>${escapeHtml(v)}</option>`).join("")}`;
  typeFilter.innerHTML = `<option value="">All lifecycle types</option>${types.map((v) => `<option>${escapeHtml(v)}</option>`).join("")}`;
  companyFilter.value = companies.includes(currentCompany) ? currentCompany : "";
  typeFilter.value = types.includes(currentType) ? currentType : "";
  document.querySelector("#company-count").textContent = companies.length;
  document.querySelector("#type-count").textContent = types.length;
  document.querySelector("#email-count").textContent = allEmails.length;
  renderNavigation(companies, types);
}

function renderNavigation(companies, types) {
  const companyButtons = companies.map((company) => {
    const count = allEmails.filter((email) => email.company === company).length;
    return `<button class="side-folder ${companyFilter.value === company ? "active" : ""}" data-value="${escapeHtml(company)}"><span>□</span><span>${escapeHtml(company)}</span><b>${count}</b></button>`;
  }).join("");
  document.querySelector("#sidebar-companies").innerHTML = companyButtons || "<span class='folder-empty'>Captured companies appear here.</span>";

  const chipValues = ["", ...types];
  document.querySelector("#type-chips").innerHTML = chipValues.map((type) => `<button class="filter-chip ${typeFilter.value === type ? "active" : ""}" data-value="${escapeHtml(type)}">${escapeHtml(type || "All")}</button>`).join("");

  document.querySelectorAll(".side-folder").forEach((folder) => folder.addEventListener("click", () => {
    companyFilter.value = companyFilter.value === folder.dataset.value ? "" : folder.dataset.value;
    populateFilters();
    render();
  }));
  document.querySelectorAll(".filter-chip").forEach((chip) => chip.addEventListener("click", () => {
    typeFilter.value = chip.dataset.value;
    populateFilters();
    render();
  }));
}

function visibleEmails() {
  const q = search.value.trim().toLowerCase();
  const rows = allEmails.filter((email) => {
    const haystack = [email.subject, email.company, email.senderName, email.senderEmail, email.lifecycleType, ...(email.tags || [])].join(" ").toLowerCase();
    return (!q || haystack.includes(q)) && (!companyFilter.value || email.company === companyFilter.value) && (!typeFilter.value || email.lifecycleType === typeFilter.value);
  });
  return rows.sort((a, b) => sort.value === "oldest" ? a.capturedAt.localeCompare(b.capturedAt) : sort.value === "company" ? a.company.localeCompare(b.company) : b.capturedAt.localeCompare(a.capturedAt));
}

function render() {
  const rows = visibleEmails();
  document.querySelector("#count").textContent = rows.length === allEmails.length ? `${allEmails.length} saved ${allEmails.length === 1 ? "email" : "emails"}` : `${rows.length} of ${allEmails.length} emails`;
  const filtersActive = Boolean(search.value.trim() || companyFilter.value || typeFilter.value);
  document.querySelector("#clear-filters").hidden = !filtersActive;
  empty.hidden = rows.length !== 0;
  empty.querySelector("h2").textContent = allEmails.length ? "No emails match these filters" : "No saved emails yet";
  empty.querySelector("p").textContent = allEmails.length ? "Try another company, lifecycle type, or search term." : "Open a message in Gmail and use Email Vault to capture it.";
  grid.innerHTML = rows.map((email) => `
    <article class="email-card" data-id="${email.id}" tabindex="0">
      <div class="thumbnail"><img data-preview-id="${email.id}" alt="${escapeHtml(email.subject)}"></div>
      <div class="card-content">
        <div class="card-meta"><span class="company-pill">${escapeHtml(email.company)}</span><span>${escapeHtml(email.lifecycleType)}</span></div>
        <h2>${escapeHtml(email.subject)}</h2>
        <p>${escapeHtml(email.senderName)} · ${new Date(email.capturedAt).toLocaleDateString()}</p>
        ${(email.tags || []).length ? `<div class="tags">${email.tags.map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}</div>` : ""}
      </div>
    </article>`).join("");
  grid.querySelectorAll(".email-card").forEach((card) => {
    const open = () => openDetail(card.dataset.id);
    card.addEventListener("click", open);
    card.addEventListener("keydown", (event) => { if (event.key === "Enter") open(); });
  });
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
  document.querySelector("#edit-type").innerHTML = LIFECYCLE_TYPES.map((type) => `<option ${type === email.lifecycleType ? "selected" : ""}>${type}</option>`).join("");
  document.querySelector("#edit-tags").value = (email.tags || []).join(", ");
  document.querySelector("#edit-notes").value = email.notes || "";
  document.querySelector("#source-link").href = email.sourceUrl;
  const clues = (email.inferenceClues || []).join(", ");
  document.querySelector("#inference").textContent = `Auto-classification confidence: ${email.confidence || "unknown"}${clues ? ` · Clues: ${clues}` : ""}`;
  dialog.showModal();
}

async function load() {
  const response = await chrome.runtime.sendMessage({ type: "LIST_EMAILS" });
  allEmails = response?.emails || [];
  populateFilters();
  render();
}

[search, sort].forEach((control) => control.addEventListener("input", render));
[companyFilter, typeFilter].forEach((control) => control.addEventListener("input", () => { populateFilters(); render(); }));
document.querySelector("#clear-filters").addEventListener("click", () => {
  search.value = "";
  companyFilter.value = "";
  typeFilter.value = "";
  populateFilters();
  render();
});
document.querySelector(".dialog-close").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });

document.querySelector("#edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const index = allEmails.findIndex((email) => email.id === selectedId);
  if (index < 0) return;
  allEmails[index] = {
    ...allEmails[index],
    company: document.querySelector("#edit-company").value.trim(),
    lifecycleType: document.querySelector("#edit-type").value,
    tags: document.querySelector("#edit-tags").value.split(",").map((tag) => tag.trim()).filter(Boolean),
    notes: document.querySelector("#edit-notes").value.trim()
  };
  await chrome.runtime.sendMessage({ type: "UPDATE_EMAIL", email: allEmails[index] });
  populateFilters();
  render();
  dialog.close();
});

document.querySelector("#delete").addEventListener("click", async () => {
  if (!selectedId || !confirm("Delete this captured email from your library?")) return;
  await chrome.runtime.sendMessage({ type: "DELETE_EMAIL", id: selectedId });
  allEmails = allEmails.filter((email) => email.id !== selectedId);
  selectedId = null;
  populateFilters();
  render();
  dialog.close();
});

window.addEventListener("unload", () => previewUrls.forEach((url) => URL.revokeObjectURL(url)));

load();
