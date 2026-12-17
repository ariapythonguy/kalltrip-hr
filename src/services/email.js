const OTP_SENDER = "accounts@kalltrip.com";

export async function sendLoginOtpEmail(env, recipient, otp) {
  if (!env.EMAIL || typeof env.EMAIL.send !== "function") {
    throw new Error("Cloudflare Email binding EMAIL is not configured");
  }

  if (typeof recipient !== "string" || !recipient.trim()) {
    throw new Error("A valid recipient email address is required");
  }

  if (!/^\d{6}$/.test(String(otp))) {
    throw new Error("OTP must be a six-digit code");
  }

  const message = {
    from: OTP_SENDER,
    to: recipient.trim().toLowerCase(),
    subject: "Your Kall Trip HR login code",
    text: [
      "Your Kall Trip HR login code is:",
      "",
      String(otp),
      "",
      "This code expires in 5 minutes and can only be used once.",
      "If you did not request this code, you can ignore this email."
    ].join("\n"),
    html: `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#f5f7f6;font-family:Arial,sans-serif;color:#18352b">
    <div style="max-width:480px;margin:0 auto;padding:28px;background:#ffffff;border:1px solid #e2eae5;border-radius:12px">
      <h2 style="margin:0 0 16px;font-size:20px">Kall Trip HR</h2>
      <p style="margin:0 0 12px">Your login verification code is:</p>
      <p style="margin:0 0 18px;font-size:32px;font-weight:700;letter-spacing:8px">${String(otp)}</p>
      <p style="margin:0 0 8px">This code expires in <strong>5 minutes</strong> and can only be used once.</p>
      <p style="margin:0;color:#63736b;font-size:13px">If you did not request this code, you can ignore this email.</p>
    </div>
  </body>
</html>`
  };

  await env.EMAIL.send(message);
  return { sent: true };
}
