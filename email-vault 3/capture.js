(() => {
  if (window.__emailVaultLoaded) return;
  window.__emailVaultLoaded = true;

  const TYPES = [
    ["Winback", ["win back", "winback", "come back", "we miss you", "still interested", "return today", "re-engage", "reengage"]],
    ["Welcome", ["welcome", "getting started", "thanks for joining", "new account", "verify your email"]],
    ["Onboarding", ["onboarding", "next step", "complete your profile", "set up", "setup guide", "start creating"]],
    ["Activation", ["activate", "first project", "try your first", "finish creating", "get started today"]],
    ["Feature adoption", ["new feature", "introducing", "now you can", "product update", "what's new", "try the feature"]],
    ["Upgrade / upsell", ["upgrade", "go pro", "premium", "unlock", "increase your limit", "annual plan"]],
    ["Churn prevention", ["before you go", "subscription ending", "payment failed", "renew", "keep your plan", "don't lose"]],
    ["Promotion", ["sale", "discount", "% off", "limited time", "offer", "promo", "black friday", "cyber monday"]],
    ["Event / webinar", ["webinar", "register now", "save your seat", "join us", "event", "workshop"]],
    ["Newsletter / content", ["newsletter", "weekly", "digest", "roundup", "read more", "blog", "tips"]],
    ["Transactional", ["receipt", "order confirmed", "password reset", "security code", "invoice", "shipped", "billing"]]
  ];

  const clean = (value = "") => value.replace(/\s+/g, " ").trim();
  const first = (...selectors) => selectors.map((s) => document.querySelector(s)).find(Boolean);

  function extractEmail(target) {
    const subjectEl = first("h2.hP", "h2[data-thread-perm-id]", "[role='main'] h2");
    const message = target || [...document.querySelectorAll(".adn.ads, [data-message-id]")].filter((el) => el.offsetParent !== null).at(-1);
    const body = message?.querySelector(".a3s.aiL, .a3s") || (target ? null : first(".a3s.aiL", ".a3s"));
    const senderEl = message?.querySelector(".gD[email]") || (target ? null : first(".gD[email]", "[email]"));
    const dateEl = message?.querySelector(".g3") || (target ? null : first(".g3"));
    if (!body || !subjectEl) throw new Error("Open an individual email in Gmail, then try again.");

    const senderEmail = senderEl?.getAttribute("email") || "";
    const senderName = clean(senderEl?.textContent) || senderEmail.split("@")[0] || "Unknown sender";
    const subject = clean(subjectEl.textContent) || "Untitled email";
    const date = clean(dateEl?.getAttribute("title") || dateEl?.textContent) || new Date().toLocaleDateString();
    const links = [...body.querySelectorAll("a[href]")].map((a) => a.href);
    const text = clean(body.innerText || body.textContent || "");
    return { subject, senderName, senderEmail, date, body, links, text, sourceUrl: location.href };
  }

  function inferCompany(senderName, senderEmail) {
    const domain = (senderEmail.split("@")[1] || "").toLowerCase().replace(/^email\.|^mail\.|^news\.|^hello\./, "");
    const generic = new Set(["gmail.com", "outlook.com", "yahoo.com", "icloud.com", "hotmail.com"]);
    if (domain && !generic.has(domain)) {
      const root = domain.split(".")[0].replace(/[-_]/g, " ");
      return root.replace(/\b\w/g, (c) => c.toUpperCase());
    }
    return senderName.replace(/\b(team|support|hello|marketing|notifications?)\b/gi, "").trim() || senderName;
  }

  function inferLifecycle(subject, text, links) {
    const utmText = links.map((href) => {
      try {
        const url = new URL(href);
        return ["utm_campaign", "utm_content", "utm_medium", "campaign"].map((key) => url.searchParams.get(key) || "").join(" ");
      } catch { return ""; }
    }).join(" ");
    const haystack = `${subject} ${text.slice(0, 12000)} ${utmText}`.toLowerCase();
    let best = { type: "Other", score: 0, clues: [] };
    for (const [type, terms] of TYPES) {
      const clues = terms.filter((term) => haystack.includes(term));
      const score = clues.reduce((total, term) => total + (subject.toLowerCase().includes(term) ? 3 : 1), 0);
      if (score > best.score) best = { type, score, clues };
    }
    return { lifecycleType: best.type, confidence: best.score >= 5 ? "high" : best.score >= 2 ? "medium" : "low", clues: best.clues.slice(0, 4) };
  }

  async function inlineImages(root) {
    const images = [...root.querySelectorAll("img")];
    await Promise.all(images.map(async (img) => {
      try {
        const response = await fetch(img.currentSrc || img.src, {
          credentials: "same-origin",
          signal: AbortSignal.timeout(8000)
        });
        if (!response.ok) throw new Error("Image unavailable.");
        const blob = await response.blob();
        const data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        img.src = data;
        img.removeAttribute("srcset");
      } catch {
        // A single cross-origin image would taint the entire canvas. Preserve its
        // dimensions and alt text, but replace the unsafe payload.
        img.src = "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=";
        img.removeAttribute("srcset");
      }
    }));

    // Email HTML can reference remote media through elements other than <img>.
    // Those references must not survive into the SVG foreignObject.
    root.querySelectorAll("source, video, audio, iframe, object, embed").forEach((node) => {
      node.removeAttribute("src");
      node.removeAttribute("poster");
      node.removeAttribute("data");
    });
    root.querySelectorAll("image, use").forEach((node) => {
      node.removeAttribute("href");
      node.removeAttributeNS("http://www.w3.org/1999/xlink", "href");
    });
  }

  function inlineStyles(source, clone) {
    const sourceNodes = [source, ...source.querySelectorAll("*")];
    const cloneNodes = [clone, ...clone.querySelectorAll("*")];
    sourceNodes.forEach((node, index) => {
      const target = cloneNodes[index];
      if (!target || !(node instanceof Element)) return;
      const style = getComputedStyle(node);
      // Deliberately use background-color instead of the background shorthand:
      // shorthand values can contain cross-origin background-image URLs.
      const props = ["color", "background-color", "font", "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "text-align", "text-decoration", "text-transform", "white-space", "border", "border-radius", "box-sizing", "display", "width", "max-width", "min-width", "height", "padding", "padding-top", "padding-right", "padding-bottom", "padding-left", "margin", "margin-top", "margin-right", "margin-bottom", "margin-left", "vertical-align", "object-fit", "opacity"];
      target.setAttribute("style", props.map((p) => `${p}:${style.getPropertyValue(p)}`).join(";"));
    });
  }

  async function renderScreenshot(email) {
    const padding = 32;
    const width = Math.ceil(Math.max(email.body.scrollWidth, email.body.getBoundingClientRect().width, 620) + 2 * padding);
    const bodyClone = email.body.cloneNode(true);
    inlineStyles(email.body, bodyClone);
    await inlineImages(bodyClone);
    // Remove any URL-bearing inline declarations present in the original email.
    bodyClone.querySelectorAll("[style]").forEach((node) => {
      for (const property of [...node.style]) {
        if (/url\s*\(/i.test(node.style.getPropertyValue(property))) node.style.removeProperty(property);
      }
    });

    const wrapper = document.createElement("section");
    wrapper.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;background:#fff;color:#202124;padding:${padding}px;box-sizing:border-box;font-family:Arial,sans-serif;z-index:-1`;
    const header = document.createElement("header");
    header.style.cssText = "border-bottom:1px solid #e7e7e5;padding:0 0 22px;margin:0 0 26px";
    header.innerHTML = `<h1 style="font:600 24px/1.3 Arial,sans-serif;margin:0 0 12px;color:#202124"></h1><div style="font:14px/1.5 Arial,sans-serif;color:#5f6368"></div>`;
    header.querySelector("h1").textContent = email.subject;
    header.querySelector("div").textContent = `${email.senderName}${email.senderEmail ? ` <${email.senderEmail}>` : ""} · ${email.date}`;
    bodyClone.style.maxHeight = "none";
    bodyClone.style.overflow = "visible";
    wrapper.append(header, bodyClone);
    document.documentElement.append(wrapper);
    const height = Math.min(Math.max(wrapper.scrollHeight, 400), 16000);
    wrapper.remove();
    // The offscreen measurement position must not be baked into the image.
    for (const property of ["position", "left", "top", "z-index"]) {
      wrapper.style.removeProperty(property);
    }
    const serialized = new XMLSerializer().serializeToString(wrapper);

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${serialized}</foreignObject></svg>`;
    // Store the self-contained SVG directly. Rasterizing a foreignObject onto
    // canvas can make Chrome mark the canvas as tainted even after its images
    // are embedded, especially inside Gmail. The SVG remains a full-length
    // visual capture and displays normally in the extension gallery without a
    // canvas export step.
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("Could not prepare this email capture."));
      reader.readAsDataURL(blob);
    });
  }

  async function capture(data = extractEmail(), bulkId) {
    const inference = inferLifecycle(data.subject, data.text, data.links);
    const screenshot = await renderScreenshot(data);
    const record = {
      id: bulkId || crypto.randomUUID(),
      subject: data.subject,
      senderName: data.senderName,
      senderEmail: data.senderEmail,
      emailDate: data.date,
      company: inferCompany(data.senderName, data.senderEmail),
      lifecycleType: inference.lifecycleType,
      confidence: inference.confidence,
      inferenceClues: inference.clues,
      tags: [],
      notes: "",
      sourceUrl: data.sourceUrl,
      capturedAt: new Date().toISOString(),
      screenshot
    };
    const response = await chrome.runtime.sendMessage({ type: "SAVE_EMAIL", email: record, skipExisting: Boolean(bulkId) });
    if (!response?.ok) throw new Error(response?.error || "Could not save email.");
    return bulkId ? { duplicate: response.duplicate } : record;
  }

  const main = () => document.querySelector('[role="main"]');
  const rows = () => [...(main()?.querySelectorAll("tr.zA") || [])].filter((row) => row.getClientRects().length);

  function senderQuery(value) {
    const sender = value.trim().toLowerCase().replace(/^@/, "");
    if (!/^(?:[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(sender)) {
      throw new Error("Enter an email address or domain, like example.com.");
    }
    return sender;
  }

  function matchesSender(address, sender) {
    address = address.trim().toLowerCase();
    if (sender.includes("@")) return address === sender;
    const domain = address.split("@")[1];
    return domain === sender || Boolean(domain?.endsWith("." + sender));
  }

  function rowDetails(row) {
    const subjectNode = row.querySelector(".bog");
    const subject = clean(subjectNode?.textContent) || "(no subject)";
    const addresses = [...row.querySelectorAll("[email]")].map((node) => node.getAttribute("email")).join(", ");
    const date = row.querySelector("td.xW [title]")?.getAttribute("title") || "";
    const thread = row.querySelector("[data-thread-id], [data-legacy-thread-id]");
    const id = thread?.getAttribute("data-thread-id") || thread?.getAttribute("data-legacy-thread-id");
    return { subject, addresses, key: id || JSON.stringify([subject, addresses, date]), subjectNode };
  }

  async function waitForGmail(check, message, timeout = 10000) {
    const deadline = Date.now() + timeout;
    do {
      const result = check();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 150));
    } while (Date.now() < deadline);
    throw new Error(message);
  }

  function currentResults() {
    const seen = new Map();
    return rows().map((row) => {
      const details = rowDetails(row);
      const occurrence = seen.get(details.key) || 0;
      seen.set(details.key, occurrence + 1);
      return { ...details, row, occurrence };
    });
  }

  function isSearchPage(searchHash) {
    try {
      const hash = decodeURIComponent(location.hash);
      const search = decodeURIComponent(searchHash);
      return hash === search || (hash.startsWith(search + "/") && /^p\d+$/.test(hash.slice(search.length + 1)));
    } catch {
      return false;
    }
  }

  async function captureThread(result, sender, searchHash, savedIds, shouldStop) {
    if (!isSearchPage(searchHash)) throw new Error("Gmail left the search results. Run the search again.");
    const live = currentResults().find((item) => item.key === result.key && item.occurrence === result.occurrence);
    if (!live) throw new Error("A Gmail result moved. Run the search again to refresh it.");
    const target = live.subjectNode || live.row;
    target.click();
    const stats = { saved: 0, skipped: 0, failed: 0 };
    let threadHash;
    try {
      threadHash = await waitForGmail(() => {
        const subject = main()?.querySelector("h2.hP, h2[data-thread-perm-id]");
        return !isSearchPage(searchHash) && subject &&
          (clean(subject.textContent) || "(no subject)") === result.subject && location.hash;
      }, "Gmail did not open the expected conversation.");

      const messages = await waitForGmail(() => {
        const found = [...(main()?.querySelectorAll(".adn") || [])];
        return found.length && found;
      }, "Gmail did not load the messages in this conversation.");
      for (const message of messages) {
        if (shouldStop()) break;
        if (location.hash !== threadHash) throw new Error("Gmail navigation changed during capture.");
        const header = [...message.querySelectorAll(".kv, .kx, .gE")].find((element) => element.getClientRects().length);
        if (!message.querySelector(".a3s")?.getClientRects().length) header?.click();
        try {
          const rendered = await waitForGmail(() => {
            const body = message.querySelector(".a3s");
            return body?.getClientRects().length && message.querySelector(".gD[email]");
          }, "A message did not expand.", 2500);
          if (!matchesSender(rendered.getAttribute("email"), sender)) continue;
          const data = extractEmail(message);
          const messageNode = message.matches("[data-legacy-message-id], [data-message-id]") ? message :
            message.querySelector("[data-legacy-message-id], [data-message-id]");
          const messageId = messageNode?.getAttribute("data-legacy-message-id") || messageNode?.getAttribute("data-message-id");
          const identity = messageId || JSON.stringify([threadHash, data.senderEmail, data.date, data.text.slice(0, 200)]);
          const id = "gmail:" + await stableCaptureId(identity);
          if (savedIds.has(id)) {
            stats.skipped++;
            continue;
          }
          const saved = await capture(data, id);
          savedIds.add(id);
          stats[saved.duplicate ? "skipped" : "saved"]++;
        } catch {
          stats.failed++;
        }
      }
      return stats;
    } finally {
      if (threadHash && location.hash === threadHash) {
        history.back();
        await waitForGmail(() => isSearchPage(searchHash) && currentResults().some((item) => item.key === result.key),
          "Could not return to the same Gmail results page.");
      }
    }
  }

  async function stableCaptureId(identity) {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity));
    return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function createImportPanel() {
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "closed" });
    const css = new CSSStyleSheet();
    css.replaceSync(`
      :host{position:fixed;right:22px;bottom:18px;z-index:50;color:#f4f4ef;font:14px/1.45 system-ui}
      details{width:min(380px,calc(100vw - 44px));background:#141514;border:1px solid #393c34;border-radius:12px;box-shadow:0 8px 36px #0007}
      details:not([open]){width:max-content} summary{cursor:pointer;padding:12px 16px;color:#c8f36a;font-weight:700}
      section{padding:0 16px 16px} p{margin:8px 0;color:#c2c5bc} form,.actions{display:flex;flex-wrap:wrap;gap:7px;margin:10px 0}
      input[type="text"],button{font:inherit;border:1px solid #505447;border-radius:7px;padding:7px 9px}
      input[type="text"]{flex:1;min-width:125px;background:#0b0c0b;color:#fff}
      button{background:#252820;color:#ebf5d6;cursor:pointer} button:disabled{opacity:.5;cursor:default}
      ul{max-height:200px;overflow:auto;list-style:none;padding:0;margin:8px 0} li{border-top:1px solid #363930;padding:7px 0}
      label{display:flex;align-items:flex-start;gap:7px} small{display:block;color:#aeb3a7;overflow-wrap:anywhere}
      [hidden]{display:none!important}
    `);
    shadow.adoptedStyleSheets = [css];
    shadow.innerHTML = `<details><summary>Email Vault · Search Gmail</summary><section>
      <p id="account"></p>
      <form><input type="text" required aria-label="Sender email or domain" placeholder="Sender email or domain"><button>Search</button></form>
      <p>Opening conversations may mark them as read. Captures are stored in this browser.</p>
      <p id="progress" role="status"></p><ul aria-label="Gmail conversations"></ul>
      <div class="actions" hidden><button id="selected">Capture selected</button><button id="all">Capture all results</button><button id="stop" hidden>Stop</button></div>
    </section></details>`;
    const get = (selector) => shadow.querySelector(selector);
    const form = get("form");
    const progress = get("#progress");
    const list = get("ul");
    const actions = get(".actions");
    const selected = get("#selected");
    const all = get("#all");
    const stop = get("#stop");
    let sender = "";
    let searchHash = "";
    let results = [];
    let running = false;
    let stopped = false;

    const account = document.querySelector('[aria-label*="Google Account"]')?.getAttribute("aria-label");
    get("#account").textContent = account?.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i)?.[0] ||
      `Current Gmail account · slot ${location.pathname.match(/\/u\/(\d+)/)?.[1] || "0"}`;

    function syncButtons() {
      selected.disabled = running || !list.querySelector("input:checked");
      all.disabled = running || !results.length;
      form.querySelector("button").disabled = running;
      stop.hidden = !running;
    }

    function renderResults() {
      results = currentResults();
      list.replaceChildren(...results.map((result, index) => {
        const item = document.createElement("li");
        const label = document.createElement("label");
        const box = document.createElement("input");
        const copy = document.createElement("span");
        const address = document.createElement("small");
        box.type = "checkbox";
        box.value = String(index);
        copy.textContent = result.subject;
        address.textContent = result.addresses;
        copy.append(address);
        label.append(box, copy);
        item.append(label);
        return item;
      }));
      actions.hidden = !results.length;
      syncButtons();
    }

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (running) return;
      try {
        sender = senderQuery(get("input[type=text]").value);
        // Validate the sender before constructing the URL; Gmail handles the search itself.
        searchHash = "#search/" + encodeURIComponent("from:" + sender);
        running = true;
        results = [];
        list.replaceChildren();
        actions.hidden = true;
        syncButtons();
        progress.textContent = "Searching Gmail…";
        location.hash = searchHash;
        await waitForGmail(() => {
          const query = document.querySelector('input[name="q"]')?.value.trim();
          const empty = /no (messages|conversations) (matched|found)/i.test(main()?.textContent || "");
          return isSearchPage(searchHash) && query === "from:" + sender && (rows().length || empty);
        }, "Gmail search hasn’t finished. Check the results, then select Search again.");
        renderResults();
        progress.textContent = results.length
          ? `${results.length} conversations on this page. Choose which to capture.`
          : "No conversations found.";
      } catch (error) {
        progress.textContent = error.message;
      } finally {
        running = false;
        syncButtons();
      }
    });

    async function importResults(allPages) {
      if (running || !results.length) return;
      let page = allPages ? results : [...list.querySelectorAll("input:checked")].map((box) => results[Number(box.value)]);
      if (!page.length) return;
      running = true;
      stopped = false;
      syncButtons();
      const savedIds = new Set();
      const visitedPages = new Set();
      const totals = { saved: 0, skipped: 0, failed: 0 };
      const summary = () => `${totals.saved} saved · ${totals.skipped} already saved · ${totals.failed} failed`;
      try {
        while (page.length && !stopped) {
          const pageKey = JSON.stringify(page.map((result) => result.key));
          if (visitedPages.has(pageKey)) throw new Error("Gmail repeated the results page.");
          visitedPages.add(pageKey);
          for (const result of page) {
            if (stopped) break;
            progress.textContent = `Capturing… ${summary()}`;
            const stats = await captureThread(result, sender, searchHash, savedIds, () => stopped);
            for (const key of Object.keys(totals)) totals[key] += stats[key];
          }
          if (!allPages || stopped) break;
          const next = [...document.querySelectorAll('[aria-label="Older"], [data-tooltip="Older"], [aria-label="Next page"]')]
            .find((button) => button.getClientRects().length && !button.closest('[aria-disabled="true"], [disabled]'));
          if (!next) break;
          next.click();
          page = await waitForGmail(() => {
            const visible = currentResults();
            return visible.length && JSON.stringify(visible.map((result) => result.key)) !== pageKey && visible;
          }, "Gmail did not advance to the next results page.");
        }
        progress.textContent = `${stopped ? "Stopped." : "Finished."} ${summary()}`;
      } catch (error) {
        progress.textContent = `${summary()}. ${error.message}`;
      } finally {
        running = false;
        if (isSearchPage(searchHash)) renderResults();
        else {
          results = [];
          actions.hidden = true;
        }
        syncButtons();
      }
    }

    list.addEventListener("change", syncButtons);
    selected.addEventListener("click", () => importResults(false));
    all.addEventListener("click", () => importResults(true));
    stop.addEventListener("click", () => { stopped = true; });
    document.body.append(host);
  }

  createImportPanel();

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type !== "CAPTURE_EMAIL") return;
    capture().then((record) => sendResponse({ ok: true, record })).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  });
})();
