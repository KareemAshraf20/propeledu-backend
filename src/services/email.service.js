import nodemailer from "nodemailer";

let transporter = null;

function configured() {
    return Boolean(
        process.env.SMTP_HOST &&
        process.env.SMTP_USER &&
        process.env.SMTP_PASS
    );
}

function mailer() {
    if (transporter) return transporter;

    transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 465),
        secure: String(process.env.SMTP_SECURE || "true").toLowerCase() === "true",
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS,
        },
    });

    return transporter;
}

function escapeHtml(value = "") {
    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#039;");
}

export async function sendReportEmail({ to, reportId, snapshot }) {
    if (!configured()) {
        return {
            sent: false,
            status: "not_configured",
            error: "SMTP is not configured",
        };
    }

    const baseUrl = String(
        process.env.REPORT_BASE_URL || "http://localhost:5173"
    ).replace(/\/$/, "");

    const reportUrl = `${baseUrl}/TeacherReport?id=${encodeURIComponent(reportId)}`;

    const indicator = snapshot?.training_indicator;
    const childName = snapshot?.child_name || "الطفل";
    const issuer = snapshot?.issuer || "PropelEdu";
    const score = snapshot?.total_score ?? 0;

    const html = `
    <div dir="rtl" style="font-family:Arial,sans-serif;line-height:1.8;max-width:700px;margin:auto">
      <h2>تقرير متابعة ${escapeHtml(childName)}</h2>

      <p>
        تم إصدار تقرير متابعة جديد بواسطة
        <strong>${escapeHtml(issuer)}</strong>.
      </p>

      <div style="padding:16px;border:1px solid #ddd;border-radius:12px;margin:20px 0">
        <p><strong>الطفل:</strong> ${escapeHtml(childName)}</p>
        <p><strong>إجمالي النقاط:</strong> ${escapeHtml(score)}</p>
        <p><strong>مؤشر التقدم:</strong> ${escapeHtml(indicator?.label || "لم يُحدد بعد")}</p>
        <p><strong>نسبة التقدم:</strong> ${escapeHtml(indicator?.percent ?? 0)}%</p>
      </div>

      <p>
        هذا المؤشر تدريبي آلي للمساعدة في المتابعة وليس تشخيصاً طبياً.
      </p>

      <p>
        <a href="${reportUrl}" style="display:inline-block;padding:12px 20px;background:#2563eb;color:white;text-decoration:none;border-radius:8px">
          فتح التقرير الكامل
        </a>
      </p>

      <p style="color:#666;font-size:13px">
        إذا لم يعمل الزر، سجل الدخول إلى PropelEdu ثم افتح التقرير من ملف الطفل.
      </p>
    </div>
  `;

    try {
        await mailer().sendMail({
            from: process.env.SMTP_FROM || process.env.SMTP_USER,
            to,
            subject: `تقرير متابعة ${childName} - PropelEdu`,
            html,
        });

        return {
            sent: true,
            status: "sent",
            error: null,
        };
    } catch (error) {
        return {
            sent: false,
            status: "failed",
            error: error?.message || "Email delivery failed",
        };
    }
}