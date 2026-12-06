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

  function extractEmail() {
    const subjectEl = first("h2.hP", "h2[data-thread-perm-id]", "[role='main'] h2");
    const message = [...document.querySelectorAll(".adn.ads, [data-message-id]")].filter((el) => el.offsetParent !== null).at(-1);
    const body = message?.querySelector(".a3s.aiL, .a3s") || first(".a3s.aiL", ".a3s");
    const senderEl = message?.querySelector(".gD[email], [email]") || first(".gD[email]", "[email]");
    const dateEl = message?.querySelector(".g3, [title*='202']") || first(".g3");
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
        const response = await fetch(img.currentSrc || img.src, { credentials: "include" });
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
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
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

  async function capture() {
    const data = extractEmail();
    const inference = inferLifecycle(data.subject, data.text, data.links);
    const screenshot = await renderScreenshot(data);
    const record = {
      id: crypto.randomUUID(),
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
    const response = await chrome.runtime.sendMessage({ type: "SAVE_EMAIL", email: record });
    if (!response?.ok) throw new Error(response?.error || "Could not save email.");
    return record;
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type !== "CAPTURE_EMAIL") return;
    capture().then((record) => sendResponse({ ok: true, record })).catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  });
})();
