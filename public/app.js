const emailForm = document.getElementById("email-form");
const otpForm = document.getElementById("otp-form");
const emailInput = document.getElementById("email");
const otpInput = document.getElementById("otp");
const notice = document.getElementById("notice");
const sendButton = document.getElementById("send-button");
const verifyButton = document.getElementById("verify-button");
const sentMessage = document.getElementById("sent-message");

let currentEmail = "";

document.getElementById("year").textContent = new Date().getFullYear();

function showNotice(message, success = false) {
  notice.textContent = message || "";
  notice.className = success ? "notice success" : "notice";
}

async function postJson(path, payload) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(payload)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data;
}

emailForm.addEventListener("submit", async event => {
  event.preventDefault();
  showNotice("");
  if (!emailInput.reportValidity()) return;

  currentEmail = emailInput.value.trim().toLowerCase();
  sendButton.disabled = true;
  sendButton.textContent = "Sending…";

  try {
    const result = await postJson("/api/auth/request-otp", { email: currentEmail });
    sentMessage.textContent = result.message || "If this is an active employee email, a code has been sent.";
    emailForm.classList.add("hidden");
    otpForm.classList.remove("hidden");
    otpInput.focus();
    showNotice("Check your inbox for the six-digit code.", true);
  } catch (error) {
    showNotice(error.message);
  } finally {
    sendButton.disabled = false;
    sendButton.textContent = "Send login code";
  }
});

otpForm.addEventListener("submit", async event => {
  event.preventDefault();
  showNotice("");
  if (!otpInput.reportValidity()) return;

  verifyButton.disabled = true;
  verifyButton.textContent = "Verifying…";

  try {
    await postJson("/api/auth/verify-otp", {
      email: currentEmail,
      otp: otpInput.value.trim()
    });
    showNotice("Login successful. Opening your portal…", true);
    window.location.assign("/dashboard.html");
  } catch (error) {
    showNotice(error.message);
  } finally {
    verifyButton.disabled = false;
    verifyButton.textContent = "Verify and sign in";
  }
});

document.getElementById("back-button").addEventListener("click", () => {
  otpForm.classList.add("hidden");
  emailForm.classList.remove("hidden");
  otpInput.value = "";
  showNotice("");
  emailInput.focus();
});
