import logging
import smtplib
from html import escape
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

from app.core.config import get_settings

logger = logging.getLogger(__name__)
settings = get_settings()

EMERGENCY_TEMPLATES = {
    "emergency": {
        "subject": "VisioGuard - Emergency alert from {user_name}",
        "heading": "Emergency alert",
        "body": "{user_name} has triggered an emergency alert in VisioGuard.",
        "button": "View location on map",
    },
    "hazard": {
        "subject": "VisioGuard - Risk alert near {user_name}",
        "heading": "Risk alert",
        "body": "A potential risk was reported near {user_name} in VisioGuard.",
        "button": "View location on map",
    },
}


async def _send_html_email(to_email: str, subject: str, body: str) -> bool:
    if not settings.SMTP_USER or not settings.SMTP_PASSWORD:
        logger.warning("SMTP not configured, skipping email")
        return False

    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = settings.SMTP_FROM
    msg["To"] = to_email
    msg.attach(MIMEText(body, "html"))

    try:
        with smtplib.SMTP(settings.SMTP_HOST, settings.SMTP_PORT) as server:
            server.starttls()
            server.login(settings.SMTP_USER, settings.SMTP_PASSWORD)
            server.sendmail(settings.SMTP_FROM, [to_email], msg.as_string())
        logger.info("Email sent to %s", to_email)
        return True
    except Exception as exc:
        logger.error("Failed to send email to %s: %s", to_email, exc)
        raise


async def send_emergency_email(
    to_email: str,
    user_name: str,
    alert_type: str,
    latitude: float | None,
    longitude: float | None,
    maps_url: str | None,
    message: str | None = None,
) -> bool:
    template = EMERGENCY_TEMPLATES.get(alert_type, EMERGENCY_TEMPLATES["emergency"])
    has_coordinates = latitude is not None and longitude is not None
    location = f"{latitude}, {longitude}" if has_coordinates else "Location unavailable"
    location_link = (
        f'<p><a href="{maps_url}" style="padding:10px 16px;background:#0055EE;color:#fff;text-decoration:none;border-radius:6px;">'
        f"{template['button']}</a></p>"
        if maps_url
        else "<p><strong>Location:</strong> unavailable</p>"
    )
    message_section = f"<p><strong>Message:</strong> {message}</p>" if message else ""

    subject = template["subject"].format(user_name=user_name)
    body = f"""
<html>
<body>
<h2 style="color:#E50914;">{template["heading"]}</h2>
<p><strong>{template["body"].format(user_name=user_name)}</strong></p>
<p><strong>Location:</strong> {location}</p>
{location_link}
{message_section}
<p style="color:#666;font-size:12px;">This is an automated alert from VisioGuard.</p>
</body>
</html>
"""

    return await _send_html_email(to_email, subject, body)


async def send_password_reset_email(
    *,
    to_email: str,
    code: str,
    expires_in_minutes: int,
) -> bool:
    subject = "VisioGuard - Your password reset code"
    safe_code = escape(code)
    body = f"""
<html>
<body>
<h2 style="color:#0055EE;">Password reset verification</h2>
<p>Use the verification code below to reset your VisioGuard password.</p>
<p style="font-size:28px;font-weight:700;letter-spacing:4px;">{safe_code}</p>
<p>This code expires in {expires_in_minutes} minutes and can only be used once.</p>
<p style="color:#666;font-size:12px;">If you did not request this, you can ignore this email.</p>
</body>
</html>
"""
    return await _send_html_email(to_email, subject, body)
