const captureButton = document.querySelector("#capture");
const libraryButton = document.querySelector("#library");
const status = document.querySelector("#status");

function show(message, type = "") {
  status.textContent = message;
  status.className = `status ${type}`;
}

captureButton.addEventListener("click", async () => {
  captureButton.disabled = true;
  captureButton.textContent = "Capturing full email…";
  show("This can take a few seconds for image-heavy emails.");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url?.startsWith("https://mail.google.com/")) throw new Error("Open an email in Gmail first.");
    const response = await chrome.tabs.sendMessage(tab.id, { type: "CAPTURE_EMAIL" });
    if (!response?.ok) throw new Error(response?.error || "Capture failed.");
    show(`Saved as ${response.record.company} · ${response.record.lifecycleType}`, "success");
    captureButton.textContent = "Saved";
  } catch (error) {
    show(error.message.includes("Receiving end") ? "Reload Gmail once, then try again." : error.message, "error");
    captureButton.textContent = "Try again";
    captureButton.disabled = false;
  }
});

libraryButton.addEventListener("click", () => chrome.runtime.sendMessage({ type: "OPEN_LIBRARY" }));
